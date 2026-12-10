/**
 * Step 4, draft. Section by section in the standard's order (offer block and close first, body, three leads,
 * headline last), each call within the decided argument, the approved offer and the claims ledger.
 * Pre-draft interrogation happens in code: no argument, no proof on the winner or unknown awareness → pause.
 *
 * Resumable: the step saves a DraftPartial after every call group (ctx.savePartial). Before starting a group it
 * checks the invocation's wall-clock budget (ctx.timeBudgetMs from ctx.startedAt, DRAFT_CALL_ESTIMATE_MS per call)
 * and, when the next group would not fit, returns the partial with `continueLater` so the runner re-enqueues the
 * step; the next invocation restores the partial (same format, same plan fingerprint) and skips the groups done.
 * At least one group runs per invocation so progress is guaranteed. A wall-clock kill loses at most one group.
 */
import { z } from "zod";
import type { StepContext, StepFn, StepResult } from "./types.ts";
import { DraftOutput, LeadVariant, Section, SectionDraft } from "../schemas/draft.ts";
import type { LeadType } from "../schemas/common.ts";
import { ArgumentOutput } from "../schemas/argument.ts";
import { retrieve, formatExamplesForPrompt } from "../retrieval.ts";
import { draftPrompt, type DraftArgs } from "../prompts/draft.v30.ts";
import { videoDraftPrompt } from "../prompts/video_draft.v1.ts";
import { videoBriefOf } from "../video/brief.ts";
import { describePlan, planDraft, type DraftCall } from "../draft/plan.ts";
import { SEQUENCE_ROLES, sectionBaseId } from "../formats/index.ts";
import { deskGate, evaluateGates, type GateClaim, parseGate, plainGate, senderFirstLines, signoffExtraLines, strangerQuoteLines } from "../tells.ts";
import { exemptTermsFor, readsDeskRules } from "../draft/reader_facts.ts";
import type { FormatSpec } from "../formats/spec.ts";
import { parseOptions } from "../draft/options.ts";
import { interrogate, knownClaimIds, targetAwareness, unknownLedgerRefs, usableClaims } from "../draft/ledger.ts";
import { LEAD_IDS, openingLeadTypes } from "../draft/leads.ts";
import { assembleDraft, orderSections, provisionalLeadSection, toDraftEffect, type LeadVariantT } from "../draft/assemble.ts";
import { callStep, describeArgument, stepOutput } from "../draft/step_util.ts";
import { type DraftPartial, emptyPartial, restoreState, resumePartial, withGroup } from "../draft/partial.ts";

/** Several sections in one call (small sections grouped). */
export const SectionGroupDraft = z.object({ sections: z.array(Section), ledger_refs_used: z.array(z.string()), needs_source: z.array(z.string()) });
/** Three leads in one call. */
export const LeadsDraft = z.object({ leads: z.array(LeadVariant), ledger_refs_used: z.array(z.string()), needs_source: z.array(z.string()) });
/** A whole short piece in one call: every part but the opening, and the three openings. */
export const WholeDraft = z.object({ sections: z.array(Section), leads: z.array(LeadVariant), ledger_refs_used: z.array(z.string()), needs_source: z.array(z.string()) });

/**
 * A gate's failure in the writer's words, where the gate's name alone would not say what to do. With `piece`, a
 * format that opens on the reader or quotes no stranger (docs/04 Section 9) reads each failure as a plain sentence,
 * with the sentences the sender gate or the stranger gate counted and what to do with them.
 */
export function explainGate(failure: string, piece?: { sections: Section[]; spec: FormatSpec; claims?: GateClaim[]; exemptTerms?: string[] }): string {
  if (failure.includes("product_first_share")) return `${failure}: the product is named too early. The discovery comes first (why the usual way keeps failing him, as what you found, two to four sentences, a scene when there is one), so the product arrives as the answer to the question he is now asking; in a piece this long its name waits for the middle.`;
  if (!piece || !readsDeskRules(piece.spec)) return failure;
  const metric = parseGate(failure.replace(/\s*\(actual [^)]*\)\s*$/, ""))?.metric;
  const quoted = (lines: string[]) => (lines.length ? ` In your draft: ${Array.from(new Set(lines)).map((l) => `"${l}"`).join(" ")}.` : "");
  if (metric === "sender_first") {
    return `${deskGate(failure)}${quoted(senderFirstLines(piece.sections, piece.spec, piece.exemptTerms))} Cut each one, or say it as what this reader gets, done for his own business; the sender's trade with "like yours" added is still the sender's trade. Line one states the fact that puts him on the list, and the first name in the sign-off is all the piece says of the sender.`;
  }
  if (metric === "stranger_quotes") {
    return `${deskGate(failure)}${quoted(strangerQuoteLines(piece.sections, piece.spec, piece.claims ?? []))} Say what his market does as your own plain sentence, with no quotation marks, no source, no tag and no number the facts do not hold.`;
  }
  if (metric === "signoff_extra") {
    return `${deskGate(failure)}${quoted(signoffExtraLines(piece.sections, piece.spec, piece.exemptTerms))} Sign with the sender's first name alone; his company stands beside it only when the user's instructions for this piece ask for it.`;
  }
  return deskGate(failure);
}

/** Wall-clock estimate for one model call; the budget check uses it for the next group. */
export const DRAFT_CALL_ESTIMATE_MS = 75_000;

/** Block ids are "<section_id>-<n>"; the desk numbers them, not the model. */
export function normalizeSection(section: Section, sectionId: string, meta: Record<string, string> | null = null): Section {
  return {
    section_id: sectionId,
    title: section.title,
    blocks: section.blocks.map((b, i) => ({ ...b, id: `${sectionId}-${i + 1}`, items: b.type === "bullets" || b.type === "numbered" ? b.items ?? [] : b.items ?? null, meta: meta ? { ...(b.meta ?? {}), ...meta } : b.meta ?? null })),
  };
}

/**
 * Map returned sections onto the requested units, in the requested order. Exact ids first; then base ids when the
 * model dropped the `#n` item suffix and the call holds each base once; else by position. Null when the count is wrong.
 */
export function matchSections(returned: Section[], call: DraftCall): Section[] | null {
  const wanted = call.units.map((u) => u.id);
  if (returned.length !== wanted.length) return null;
  const byId = new Map(returned.map((s) => [s.section_id, s]));
  let ordered: Section[];
  if (wanted.every((id) => byId.has(id))) ordered = wanted.map((id) => byId.get(id)!);
  else {
    const bases = call.units.map((u) => u.baseId);
    const byBase = new Map(returned.map((s) => [sectionBaseId(s.section_id), s]));
    const uniqueBases = new Set(bases).size === bases.length && byBase.size === returned.length && bases.every((b) => byBase.has(b));
    ordered = uniqueBases ? bases.map((b) => byBase.get(b)!) : returned; // ids differ but the count matches: assign by position
  }
  return ordered.map((s, i) => {
    const u = call.units[i];
    const meta = u.item ? { item: String(u.item.index), ...(u.item.role ? { role: u.item.role } : {}) } : null;
    return normalizeSection(s, u.id, meta);
  });
}

export function validateSections(sections: Section[], call: DraftCall, known: Set<string>): string[] {
  const problems: string[] = [];
  const unknown = unknownLedgerRefs(sections, known);
  if (unknown.length) problems.push(`these ledger ids do not exist in the ledger or were dropped by the user: ${unknown.join(", ")}. Cite only ids shown in the CLAIMS LEDGER, or write [[NEEDS SOURCE]].`);
  for (const [i, s] of sections.entries()) {
    const u = call.units[i];
    if (s.blocks.length === 0 && !u.spec.optional) problems.push(`section "${u.id}" came back empty; it is required.`);
    const allowed = u.spec.block_types;
    if (allowed?.length) {
      const bad = s.blocks.filter((b) => !allowed.includes(b.type)).map((b) => `${b.id}:${b.type}`);
      if (bad.length) problems.push(`section "${u.id}" uses block types it does not allow (${bad.join(", ")}); allowed: ${allowed.join(", ")}.`);
    }
  }
  return problems;
}

export function normalizeLeads(leads: z.infer<typeof LeadVariant>[], types: LeadType[]): LeadVariantT[] {
  return leads.slice(0, 3).map((l, i) => ({
    id: LEAD_IDS[i],
    lead_type: types.includes(l.lead_type) ? l.lead_type : types[i],
    reader_hypothesis: l.reader_hypothesis,
    blocks: normalizeSection({ section_id: LEAD_IDS[i], title: null, blocks: l.blocks }, LEAD_IDS[i]).blocks,
  }));
}

export function validateLeads(leads: LeadVariantT[], types: LeadType[], known: Set<string>): string[] {
  const problems: string[] = [];
  if (leads.length !== 3) problems.push(`three leads are required; ${leads.length} came back.`);
  const seen = new Set(leads.map((l) => l.lead_type));
  if (seen.size !== leads.length) problems.push(`the leads must be of different types; assigned: ${types.join(", ")}.`);
  for (const l of leads) if (l.blocks.length === 0) problems.push(`lead ${l.id} has no blocks.`);
  const unknown = unknownLedgerRefs(leads.map((l) => ({ section_id: l.id, title: null, blocks: l.blocks })), known);
  if (unknown.length) problems.push(`these ledger ids do not exist in the ledger or were dropped by the user: ${unknown.join(", ")}. Cite only ids shown in the CLAIMS LEDGER, or write [[NEEDS SOURCE]].`);
  return problems;
}

/** The model caller, injectable so the step's control flow can be tested without the API. */
export interface DraftDeps {
  call: typeof callStep;
  now?: () => number;
}

export async function runDraft(ctx: StepContext, deps: DraftDeps): Promise<StepResult> {
  const now = deps.now ?? Date.now;
  const spec = ctx.format;
  const options = parseOptions(ctx.generation.options);
  const target = targetAwareness(ctx.dossier, options);
  const argOut = stepOutput(ctx, "argument", ArgumentOutput);
  // rows the user dropped never reach the writer; a citation of one is rejected like an invented id
  const known = knownClaimIds(usableClaims(ctx.claims));

  // an organic video is written by the video writer from its angle; the sales interrogation does not apply (docs/04 Section 14)
  const video = videoBriefOf(ctx.offer);
  const writer = video ? videoDraftPrompt : draftPrompt;

  // (1) pre-draft interrogation, in code
  const q = video ? { ok: true as const, thesis: ctx.winningAngle?.thesis ?? argOut?.thesis ?? video.topic } : interrogate({
    winner: ctx.winningAngle ? { candidate: ctx.winningAngle.candidate, thesis: ctx.winningAngle.thesis } : null,
    thesisFallback: argOut?.thesis ?? null,
    awareness: target.awareness,
    segment: target.segment,
    usableClaimIds: known,
  });
  if (!q.ok) {
    await ctx.progress(`Drafting blocked: ${q.reason}`);
    return { output: { paused: true, reason: q.reason }, summary: `Drafting blocked: ${q.reason}`, pause: { reason: q.reason } };
  }

  // email sequences take their item roles from the sequence type; other multi-item formats from the spec
  const seqType = options.sequence_type && options.sequence_type in SEQUENCE_ROLES ? (options.sequence_type as keyof typeof SEQUENCE_ROLES) : null;
  const roles = spec.id === "email_sequence" ? SEQUENCE_ROLES[seqType ?? "welcome"] : undefined;
  const plan = planDraft(spec, { itemCount: options.item_count, roles });

  // (2) resume: a partial from the previous attempt counts only for this format and this exact plan
  const resumed = resumePartial(ctx.partial, spec, plan);
  let partial: DraftPartial = resumed ?? emptyPartial(spec, plan);
  const state = restoreState(partial);
  const drafted: Section[] = state.drafted;
  const needsSource: string[] = state.needsSource;
  let leads: LeadVariantT[] | null = state.leads;
  let model: string | undefined = state.model;
  let callsThisInvocation = 0;
  let groupsThisInvocation = 0;
  if (resumed) await ctx.progress(`Resuming ${spec.name}: ${partial.completed.length}/${plan.calls.length} call groups already drafted`);
  else if (ctx.partial) console.warn("draft: saved partial ignored (different format or plan); starting over");
  else await ctx.progress(`Drafting ${spec.name} in ${plan.calls.length} call${plan.calls.length === 1 ? "" : "s"}: ${describePlan(plan).join("; ")}`);

  let examplesText = "";
  try {
    const r = await retrieve(ctx.db, { format: spec.id, queryText: `${q.thesis}\n${ctx.brief?.one_line ?? ctx.offer.name}` });
    examplesText = formatExamplesForPrompt(r.examples, r.critiques);
  } catch (e) {
    console.warn("retrieval skipped:", e instanceof Error ? e.message : e);
  }

  // three ways in: the manner's and two companions' (Section 12), or the awareness table's when the reader's state decides
  const leadTypes = plan.leadSectionId ? openingLeadTypes(spec, options, target.awareness) : null;
  const argumentText = describeArgument(ctx.winningAngle, ctx.angles);
  const sophistication = ctx.dossier?.sophistication.stage ?? "unknown";

  const baseArgs = (call: DraftCall, i: number): DraftArgs => ({
    call,
    callIndex: i + 1,
    callTotal: plan.calls.length,
    awareness: target.awareness,
    segment: target.segment,
    sophistication,
    thesis: q.thesis,
    argumentText,
    drafted: orderSections(spec, drafted),
    leads: call.kind === "headline" ? leads : null,
    leadTypes: call.kind === "leads" || call.kind === "whole" ? leadTypes : null,
    examplesText,
    retryNote: null,
  });

  /** One sections call with one retry on a code-side rejection (wrong shape, unknown ledger id, empty required section, disallowed block type). */
  const runSections = async (call: DraftCall, i: number, extraNote: string | null): Promise<{ sections: Section[]; needs: string[]; calls: number }> => {
    const args = baseArgs(call, i);
    const single = call.units.length === 1;
    let attempt = 0;
    let note: string | null = extraNote;
    for (;;) {
      const res = single
        ? await deps.call(ctx, "draft", writer, { ...args, retryNote: note }, SectionDraft, `draft ${call.units[0].id}${attempt ? " (retry)" : ""}`)
        : await deps.call(ctx, "draft", writer, { ...args, retryNote: note }, SectionGroupDraft, `draft ${call.units.map((u) => u.id).join("+")}${attempt ? " (retry)" : ""}`);
      callsThisInvocation++;
      model = res.model;
      const returned = "section" in res.output ? [res.output.section] : res.output.sections;
      const matched = matchSections(returned, call);
      const problems = matched ? validateSections(matched, call, known) : [`return exactly ${call.units.length} section(s) with section_id ${call.units.map((u) => `"${u.id}"`).join(", ")}.`];
      if (matched && problems.length === 0) return { sections: matched, needs: res.output.needs_source, calls: attempt + 1 };
      if (attempt++ >= 1) throw new Error(`draft call for ${call.units.map((u) => u.id).join(", ")} rejected twice: ${problems.join(" ")}`);
      note = [extraNote, ...problems].filter(Boolean).join("\n");
    }
  };

  const runLeads = async (call: DraftCall, i: number): Promise<{ leads: LeadVariantT[]; needs: string[]; calls: number }> => {
    const args = baseArgs(call, i);
    let attempt = 0;
    let note: string | null = null;
    for (;;) {
      const res = await deps.call(ctx, "draft", writer, { ...args, retryNote: note }, LeadsDraft, `draft leads${attempt ? " (retry)" : ""}`, { effortRungsDown: 1 });
      callsThisInvocation++;
      model = res.model;
      const normalized = normalizeLeads(res.output.leads, leadTypes!);
      const problems = validateLeads(normalized, leadTypes!, known);
      if (problems.length === 0) return { leads: normalized, needs: res.output.needs_source, calls: attempt + 1 };
      if (attempt++ >= 1) throw new Error(`leads rejected twice: ${problems.join(" ")}`);
      note = problems.join("\n");
    }
  };

  /** The whole piece in one call: the parts matched like a sections call, the openings like a leads call; one retry on a code-side rejection. */
  const runWhole = async (call: DraftCall, i: number, extraNote: string | null): Promise<{ sections: Section[]; leads: LeadVariantT[]; needs: string[]; calls: number }> => {
    const args = baseArgs(call, i);
    let attempt = 0;
    let note: string | null = extraNote;
    for (;;) {
      const res = await deps.call(ctx, "draft", writer, { ...args, retryNote: note }, WholeDraft, `draft whole piece${attempt ? " (retry)" : ""}`, { effortRungsDown: 1 });
      callsThisInvocation++;
      model = res.model;
      const matched = matchSections(res.output.sections, call);
      const problems = matched ? validateSections(matched, call, known) : [`return exactly ${call.units.length} section(s) with section_id ${call.units.map((u) => `"${u.id}"`).join(", ")}, and the opening in the leads.`];
      const normalized = normalizeLeads(res.output.leads, leadTypes!);
      problems.push(...validateLeads(normalized, leadTypes!, known));
      if (matched && problems.length === 0) return { sections: matched, leads: normalized, needs: res.output.needs_source, calls: attempt + 1 };
      if (attempt++ >= 1) throw new Error(`whole-piece draft call rejected twice: ${problems.join(" ")}`);
      note = [extraNote, ...problems].filter(Boolean).join("\n");
    }
  };

  const remaining = plan.calls.map((c, i) => [c, i] as const).filter(([, i]) => !state.done.has(i));
  for (const [call, i] of remaining) {
    // (4) budget: the next group must fit in what is left of this invocation; the first group of an invocation always runs
    const elapsed = now() - ctx.startedAt;
    if (groupsThisInvocation > 0 && elapsed + DRAFT_CALL_ESTIMATE_MS > ctx.timeBudgetMs) {
      const done = partial.completed.length;
      const reason = `${done}/${plan.calls.length} call groups done`;
      await ctx.progress(`Drafting continues in the next invocation (${reason}; ${Math.round(elapsed / 1000)}s used of ${Math.round(ctx.timeBudgetMs / 1000)}s)`);
      return { output: partial, model, summary: "drafting continues", continueLater: { reason } };
    }

    const label = call.kind === "leads" ? "three leads" : call.kind === "whole" ? "the whole piece, with three openings" : call.units.map((u) => u.title).join(", ");
    await ctx.progress(`Drafting ${label} (${i + 1}/${plan.calls.length})`);

    if (call.kind === "whole") {
      const r = await runWhole(call, i, null);
      drafted.push(...r.sections);
      leads = r.leads;
      needsSource.push(...r.needs);
      partial = withGroup(partial, { index: i, kind: call.kind, unit_ids: [call.lead!.id, ...call.units.map((u) => u.id)], sections: r.sections, leads: r.leads, needs_source: r.needs, model: model ?? null, calls_made: r.calls });
    } else if (call.kind === "leads") {
      const r = await runLeads(call, i);
      leads = r.leads;
      needsSource.push(...r.needs);
      partial = withGroup(partial, { index: i, kind: call.kind, unit_ids: call.units.map((u) => u.id), sections: [], leads: r.leads, needs_source: r.needs, model: model ?? null, calls_made: r.calls });
    } else {
      const r = await runSections(call, i, null);
      drafted.push(...r.sections);
      needsSource.push(...r.needs);
      partial = withGroup(partial, { index: i, kind: call.kind, unit_ids: call.units.map((u) => u.id), sections: r.sections, leads: null, needs_source: r.needs, model: model ?? null, calls_made: r.calls });
    }
    groupsThisInvocation++;
    // (3) persist after every group so a wall-clock kill loses at most one
    await ctx.savePartial(partial);
  }

  // single-call formats (ads, SMS, RSA, short emails, whole short pieces): run the format's hard gates now and give the writer one shot at them
  const only = plan.calls.length === 1 ? plan.calls[0] : null;
  if (only && (only.kind === "sections" || only.kind === "whole") && groupsThisInvocation > 0) {
    const leadSpec = only.kind === "whole" ? spec.sections.find((s) => s.id === only.lead!.id) : undefined;
    const withOpening = (sections: Section[], ls: LeadVariantT[] | null) => orderSections(spec, only.kind === "whole" && ls ? [...sections, provisionalLeadSection(only.lead!.id, leadSpec?.name ?? null, ls)] : sections);
    let failures: string[] = [];
    const claims = ctx.claims ?? [];
    const checked = withOpening(drafted, leads);
    // the offer's own words with the reader's and the sender's names among them: the sender gate and the sign-off gate
    // read them as the mechanical step does
    const exemptTerms = exemptTermsFor(ctx);
    try {
      // the ledger rows say whose words a quotation's tag holds (the gate for a piece that quotes no stranger)
      failures = evaluateGates(checked, spec, { productName: video ? null : ctx.brief?.product_name ?? ctx.offer?.name ?? null, claims, exemptTerms }).failures;
    } catch (e) {
      console.warn("hard gates skipped:", e instanceof Error ? e.message : e);
    }
    if (failures.length) {
      // the user reads this line: each limit as a plain sentence, never a gate's id
      await ctx.progress(`The draft missed a fixed limit of this format and is being written once more. ${failures.map((f) => plainGate(f)).join(" ")}`);
      const explained = failures.map((f) => explainGate(f, { sections: checked, spec, claims, exemptTerms }));
      const note = readsDeskRules(spec)
        ? `The format's machine-checked limits failed on your draft. ${explained.join(" ")} Fix exactly these and return the whole draft again.`
        : `The format's machine-checked hard gates failed on your draft: ${explained.join("; ")}. Fix exactly these and return the whole draft again.`;
      if (only.kind === "whole") {
        const r = await runWhole(only, 0, note);
        drafted.splice(0, drafted.length, ...r.sections);
        leads = r.leads;
        needsSource.splice(0, needsSource.length, ...r.needs);
      } else {
        const r = await runSections(only, 0, note);
        drafted.splice(0, drafted.length, ...r.sections);
        needsSource.splice(0, needsSource.length, ...r.needs);
      }
    }
  }

  // (5) assemble: the lead section holds the first variant until the cold read picks
  if (leads && plan.leadSectionId) {
    const leadSpec = spec.sections.find((s) => s.id === plan.leadSectionId);
    drafted.push(provisionalLeadSection(plan.leadSectionId, leadSpec?.name ?? null, leads));
  }
  const draft = assembleDraft({ spec, sections: drafted, leads, chosenLeadId: null, needsSource });
  DraftOutput.parse(draft);

  const totalCalls = partial.calls_made + (callsThisInvocation - remaining.reduce((n, [, i]) => n + (partial.completed.find((g) => g.index === i)?.calls_made ?? 0), 0));
  const summary = `Drafted ${draft.word_count} words in ${Math.max(totalCalls, partial.calls_made)} call${totalCalls === 1 ? "" : "s"}${resumed ? ` (${resumed.completed.length} group${resumed.completed.length === 1 ? "" : "s"} resumed)` : ""}${plan.shape.kind !== "none" ? ` (${plan.itemCount} ${spec.multi_item?.item_name ?? "item"}${plan.itemCount === 1 ? "" : "s"})` : ""}${leads ? `, three leads (${leads.map((l) => l.lead_type).join(", ")}) awaiting the cold read` : ""}; ${draft.ledger_refs_used.length} ledger rows cited; ${draft.needs_source.length} NEEDS SOURCE`;
  await ctx.progress(summary);
  return { output: draft, model, summary, effects: { newDraft: toDraftEffect(draft, "system", "draft") } };
}

export const draftStep: StepFn = (ctx) => runDraft(ctx, { call: callStep });
