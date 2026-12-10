/**
 * Step 9, revise. Changes only referenced blocks and honors DO NOT TOUCH; applies factual rewrites; fixes Tier 0/1
 * tells. The model's revision is reconciled in code: unreferenced edits are reverted, the section set must be
 * unchanged, DO NOT TOUCH quotes must survive verbatim (a violation fails the step), ledger ids must exist.
 */
import type { StepFn } from "./types.ts";
import { ColdRead, EditorialVerdict, FactualOutput, MechanicalReport, RevisionOutput } from "../schemas/review.ts";
import { revisePrompt as salesRevisePrompt, type ReviseArgs } from "../prompts/revise.v32.ts";
import { videoRevisePrompt } from "../prompts/video_revise.v1.ts";
import { videoBriefOf } from "../video/brief.ts";
import { knownClaimIds, normalizeQuote, sectionsText, unknownLedgerRefs, usableClaims } from "../draft/ledger.ts";
import { offerTerms, pendingFactualFlags, type PieceGuards, reconcileRevision, revisionQuotes, unprotectFaults } from "../draft/review.ts";
import { exemptTermsFor } from "../draft/reader_facts.ts";
import { senderFirstLines, signoffExtraLines, strangerQuoteLines } from "../tells.ts";
import { assembleDraft, toDraftEffect } from "../draft/assemble.ts";
import { leadSectionId } from "../draft/plan.ts";
import { callStep, latestDraftOutput, stepOutput } from "../draft/step_util.ts";
import { parseOptions } from "../draft/options.ts";
import { promiseStems } from "../draft/tell_edit.ts";
import { Candidate } from "../schemas/argument.ts";

/** The desk's note on the ledger tags it put back beside a figure the revision kept. */
const tagsBack = (kept: { block: string; tags: string[] }[]) => `${kept.reduce((n, k) => n + k.tags.length, 0)} ledger tag(s) put back beside the figure they follow, in block ${kept.map((k) => k.block).join(", ")}`;

export const reviseStep: StepFn = async (ctx) => {
  const spec = ctx.format;
  const draft = latestDraftOutput(ctx);
  // what a revision is held to in a piece that opens on the reader or quotes no stranger (docs/04 Section 9): the
  // reader's own state as the user gave it is a fact, a sentence about the sender and a stranger's line are faults
  const guards: PieceGuards = { spec, claims: ctx.claims ?? [], exemptTerms: exemptTermsFor(ctx) };
  const stored = stepOutput(ctx, "editorial", EditorialVerdict);
  // a verdict stored before the guards may still protect one of those faults: it is never a DO NOT TOUCH line here
  const editorial = stored ? unprotectFaults(stored, guards).verdict : null;
  const factual = stepOutput(ctx, "factual", FactualOutput);
  const mechanical = stepOutput(ctx, "mechanical", MechanicalReport);
  const coldRead = stepOutput(ctx, "cold_read", ColdRead);

  // the argument's promise: no factual fix rewrites a line that carries it, and no revision leaves the piece without it
  const angle = Candidate.safeParse(ctx.winningAngle?.candidate);
  const promise = promiseStems(angle.success ? angle.data.promise : null);
  const factualPending = pendingFactualFlags(factual, ctx.claims, promise);
  const tier01 = mechanical?.flags.filter((f) => f.tier <= 1) ?? [];
  const reread = coldRead?.reread.filter((r) => r.line.trim()) ?? [];
  const hasWork = (editorial !== null && editorial.verdict !== "APPROVE") || factualPending.length > 0 || (mechanical?.hard_fail ?? false) || tier01.length > 0 || reread.length > 0;
  const doNotTouch = editorial?.do_not_touch ?? [];

  if (!hasWork) {
    const summary = "Nothing to revise: the verdict is APPROVE, no factual flag is pending, no Tier 0/1 tell remains and the cold reader read every sentence once";
    await ctx.progress(summary);
    return { output: RevisionOutput.parse({ sections: draft.sections, changes: [], untouched_confirmed: doNotTouch }), summary };
  }

  const cycle = ctx.revisionCycles + 1;
  // the sentences the sender gate and the stranger gate count, and a sign-off longer than the first name, are named to
  // the reviser, so their blocks may change
  const gateLines = [...senderFirstLines(draft.sections, spec, guards.exemptTerms), ...strangerQuoteLines(draft.sections, spec, guards.claims), ...signoffExtraLines(draft.sections, spec, guards.exemptTerms)];
  const quotes = [...revisionQuotes({ editorial, factual: factualPending, mechanical, coldRead }), ...gateLines];
  const known = knownClaimIds(usableClaims(ctx.claims)); // a dropped row may not be cited by the revision either
  await ctx.progress(`Revision ${cycle}: ${editorial?.one_thing ? "the one thing, " : ""}${factualPending.length} factual rewrite(s), ${tier01.length} Tier 0/1 tell(s), ${reread.length} sentence(s) read twice, ${doNotTouch.length} DO NOT TOUCH line(s)`);

  const options = parseOptions(ctx.generation.options);
  // the lead offer's figures, minus any the user dropped from the ledger: a revision moves them, never loses them
  const terms = offerTerms(ctx.brief, (ctx.claims ?? []).filter((c) => c.user_decision === "drop").map((c) => c.claim_text));
  const revisePrompt = videoBriefOf(ctx.offer) ? videoRevisePrompt : salesRevisePrompt;
  const args: ReviseArgs = { draft, editorial, factual: factualPending, mechanical, coldRead, cycle, purpose: options.purpose ?? null, instructions: options.instructions ?? null, retryNote: null };
  const run = async (retryNote: string | null) => {
    const res = await callStep(ctx, "revise", revisePrompt, { ...args, retryNote }, RevisionOutput, `revise ${cycle}${retryNote ? " (retry)" : ""}`);
    const rec = reconcileRevision(draft.sections, res.output, quotes, doNotTouch, promise, { productName: videoBriefOf(ctx.offer) ? null : ctx.brief?.product_name ?? ctx.offer?.name ?? null, offerTerms: terms, ...guards });
    const unknown = unknownLedgerRefs(rec.sections, known);
    return { res, rec, unknown };
  };

  let r = await run(null);
  if (!r.rec.doNotTouch.ok || r.unknown.length || r.rec.sentencesLost.length || r.rec.productKept.length || r.rec.offerKept.length || r.rec.readerFirstKept.length || r.rec.pieceFaults.length || r.rec.signoffKept.length) {
    // one retry with the desk's findings; a second miss keeps the reverted blocks (fix lost) and the pipeline goes on
    const note = [
      ...r.rec.doNotTouch.violated.map((q) => `This DO NOT TOUCH line changed or disappeared; return it exactly: "${q}"`),
      ...(r.unknown.length ? [`These ledger ids do not exist or were dropped by the user: ${r.unknown.join(", ")}. Use only ids shown in the ledger; cut the claim otherwise.`] : []),
      ...r.rec.sentencesLost.map((x) => `In block ${x.block} you changed or cut sentences no note quotes, so the desk reverted the whole block and your fix with it. Change only the quoted sentence and return these exactly as they were: ${x.lost.map((q) => `"${q}"`).join(" ")}`),
      ...r.rec.productKept.map((b) => `Block ${b} introduces the product by name (rule 38); your revision left the piece with no line that names it, so the desk kept the block as written. Keep the introduction and change only what the note quotes.`),
      ...r.rec.offerKept.map((k) => `The lead offer's term "${k.term}" was stated only in block ${k.blocks.join(", ")} and your revision left no line stating it, so the desk kept that block as written and your fix with it. Every asset states the lead offer: a note that cuts a term from a line moves it. Say "${k.term}" in the block the note names, or in the offer block, and then change the quoted line.`),
      ...(r.rec.readerFirstKept.length
        ? [`Line one states the fact that puts the reader on the list, as the user gave it. Your revision replaced that fact, dropped it or put the sender before it, so the desk kept the opening as written (block ${r.rec.readerFirstKept.join(", ")}) and your fix with it. Return the sentence that states the reader as it was, keep it first, and change only what a note quotes in the rest of the block.`]
        : []),
      ...r.rec.pieceFaults.map((x) => `In block ${x.block} your revision wrote ${x.lines.map((l) => `"${l}"`).join(" ")}. This piece carries no sentence about the sender before the sign-off and no line that quotes or cites a stranger, so the desk dropped the change and your fix with it. Say the point as what this reader gets, done for his own business (the sender's trade with "like yours" added is still the sender's trade), in your own plain sentence with no source and no quotation marks.`),
      ...r.rec.signoffKept.map((x) => `In block ${x.block} your revision signed the email "${x.text}". The sign-off is the sender's first name alone, with his company beside it only when the user's instructions ask for it, so the desk kept the sign-off as it was. Sign with the first name and change nothing else there.`),
    ].join("\n");
    r = await run(note);
  }
  if (!r.rec.doNotTouch.ok) {
    throw new Error(`revise step violated DO NOT TOUCH: ${r.rec.doNotTouch.violated.map((q) => `"${q}"`).join("; ")}`);
  }
  if (r.unknown.length) throw new Error(`revision cites ledger ids that do not exist or were dropped by the user: ${r.unknown.join(", ")}`);

  const { res, rec } = r;
  const changedSet = new Set([...rec.changed, ...rec.added, ...rec.removed]);
  if (changedSet.size === 0) {
    const summary = `Revision ${cycle} changed nothing${rec.reverted.length ? ` (${rec.reverted.length} unreferenced edit(s) reverted)` : ""}${rec.tagsKept.length ? ` (${tagsBack(rec.tagsKept)})` : ""}; no new draft version written`;
    await ctx.progress(summary);
    return { output: RevisionOutput.parse({ sections: rec.sections, changes: [], untouched_confirmed: doNotTouch }), model: res.model, summary };
  }

  // keep the chosen lead variant in step with its revised section
  const leadId = leadSectionId(spec);
  let leads = draft.leads;
  if (leads && draft.chosen_lead_id && leadId && rec.sections.some((s) => s.section_id === leadId)) {
    const revisedLead = rec.sections.find((s) => s.section_id === leadId)!;
    leads = leads.map((l) => (l.id === draft.chosen_lead_id ? { ...l, blocks: revisedLead.blocks } : l));
  }
  const after = normalizeQuote(sectionsText(rec.sections));
  const carried = draft.needs_source.filter((n) => after.includes(normalizeQuote(n)));
  const revised = assembleDraft({ spec, sections: rec.sections, leads, chosenLeadId: draft.chosen_lead_id, needsSource: carried, keepOrder: true });

  const output = RevisionOutput.parse({
    sections: revised.sections,
    changes: res.output.changes.filter((c) => changedSet.has(c.block_id)),
    untouched_confirmed: doNotTouch.filter((q) => !rec.doNotTouch.unverifiable.includes(q)),
  });
  const summary = `Revision ${cycle}: ${rec.changed.length} block(s) changed, ${rec.added.length} added, ${rec.removed.length} removed${rec.reverted.length ? `, ${rec.reverted.length} edit(s) reverted` : ""}${rec.admissions.length ? ` (${rec.admissions.length} for a weakening admission)` : ""}${rec.promiseKept.length ? ` (${rec.promiseKept.length} kept the promise)` : ""}${rec.offerKept.length ? ` (${rec.offerKept.length} kept an offer term: ${rec.offerKept.map((k) => k.term).join(", ")})` : ""}${rec.readerFirstKept.length ? ` (the opening kept its line about the reader)` : ""}${rec.pieceFaults.length ? ` (${rec.pieceFaults.length} for a sentence about the sender or a quoted stranger)` : ""}${rec.signoffKept.length ? ` (the sign-off kept the sender's first name)` : ""}${rec.tagsKept.length ? ` (${tagsBack(rec.tagsKept)})` : ""}; ${output.untouched_confirmed.length} DO NOT TOUCH line(s) verified${rec.doNotTouch.unverifiable.length ? ` (${rec.doNotTouch.unverifiable.length} quote(s) never appeared in the draft)` : ""}`;
  await ctx.progress(summary);
  return { output, model: res.model, summary, effects: { newDraft: toDraftEffect(revised, "revise", `revise ${cycle}`) } };
};
