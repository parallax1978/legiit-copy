/**
 * The yearly price of the cold email of 2026-12-10 shipped twice with no ledger tag: the writer's fact list folded the
 * row that holds "$149" into the shorter "The website costs $399.", and a revision took the tag off the figure on a
 * note about something else. The writer of a piece that opens on the reader now keeps a row that adds a figure to a
 * row it repeats (the new draft and revise versions only; every other format reads its list as before), and the desk
 * puts a lost tag back beside a figure the revision kept.
 */
import { assert, assertEquals } from "@std/assert";
import { dealText, factsText, writerClaims } from "../draft/brief_text.ts";
import { reconcileRevision, restoreFigureTags } from "../draft/review.ts";
import { draftPrompt as draft29, type DraftArgs } from "../prompts/draft.v29.ts";
import { draftPrompt as draft30 } from "../prompts/draft.v30.ts";
import { revisePrompt as revise31 } from "../prompts/revise.v31.ts";
import { revisePrompt as revise32 } from "../prompts/revise.v32.ts";
import { FORMATS } from "../formats/index.ts";
import { planDraft } from "../draft/plan.ts";
import { parseOptions } from "../draft/options.ts";
import { analyzeDraft } from "../tells.ts";
import { MechanicalReport, type RevisionOutput } from "../schemas/review.ts";
import type { Block, Section } from "../schemas/draft.ts";
import type { ClaimRow } from "../steps/types.ts";
import * as F from "./copy_fixtures.ts";

const ids = (rows: ClaimRow[]) => rows.map((c) => c.id.slice(0, 8));
const tag = (id: string) => `[[L:${id}]]`;
const block = (sections: Section[], id: string) => sections.flatMap((s) => s.blocks).find((b) => b.id === id)!;
const revision = (sections: Section[], changed: string[]): RevisionOutput => ({
  sections,
  changes: changed.map((block_id) => ({ block_id, before: "", after: "", reason: "the note on bracket strings read as a link", source: "editorial" as const })),
  untouched_confirmed: [],
});

Deno.test("ledger tags: the writer of the cold email keeps the row that holds the yearly price", () => {
  // as before (every format, and the versions already published): the yearly price folds into "The website costs $399."
  assertEquals(ids(writerClaims(F.RUN1.claims, F.COLD)), ["723b3a74", "bd1ce9fc", "c08f5bd7", "aca4bb17"]);
  // read with its figures, a row that adds $149 to the $399 row is a fact of its own; the renewal row says no figure
  // the kept row does not, so it is still the same fact said again
  assertEquals(ids(writerClaims(F.RUN1.claims, F.COLD, { figures: true })), ["723b3a74", "bd1ce9fc", "c08f5bd7", "064bc829", "aca4bb17"]);
  // run 2's ledger already kept a row for each figure: the two readings agree
  assertEquals(writerClaims(F.RUN2.claims, F.COLD, { figures: true }), writerClaims(F.RUN2.claims, F.COLD));
  // the user's own row still takes the place of an engine row whose every figure it says
  const said = { ...F.RUN1.claims[1], id: "99999999-0000-4000-8000-000000000000", claim_text: "The website costs $399, hosting included.", user_decision: "rewrite" } as ClaimRow;
  assertEquals(ids(writerClaims([F.RUN1.claims[1], said], F.COLD, { figures: true })), ["99999999"]);
  // and a row that adds a figure to the user's row stays beside it
  assertEquals(ids(writerClaims([said, F.RUN1.claims[3]], F.COLD, { figures: true })), ["99999999", "064bc829"]);
});

Deno.test("ledger tags: the new draft and revise versions hand the cold email's writer the yearly price with its tag", () => {
  const ctx = F.runCtx(F.RUN1);
  const yearly = tag(F.R1.yearly);
  const options = parseOptions(ctx.generation.options);
  assert(factsText(F.RUN1.claims, F.COLD, [], { figures: true }).includes(yearly));
  assert(!factsText(F.RUN1.claims, F.COLD).includes(yearly));
  assert(dealText(null, F.RUN1.brief, F.RUN1.claims, F.COLD, options, { figures: true }).includes(yearly));
  assert(!dealText(null, F.RUN1.brief, F.RUN1.claims, F.COLD, options).includes(yearly));

  const plan = planDraft(F.COLD);
  const args: DraftArgs = { call: plan.calls[0], callIndex: 1, callTotal: plan.calls.length, awareness: "problem_aware", segment: null, sophistication: "3", thesis: "the thesis", argumentText: "", drafted: [], leads: null, leadTypes: ["promise", "secret", "proclamation"], examplesText: "", retryNote: null };
  const v30 = draft30.user(ctx, args);
  assert(!draft29.user(ctx, args).includes(yearly));
  assertEquals(v30.split(yearly).length - 1, 2, "the yearly price is in the facts and in the deal");

  const draft = F.draftOf(F.RUN1_VERSIONS[3]);
  const mechanical = MechanicalReport.parse(analyzeDraft(F.RUN1_VERSIONS[3], F.COLD, {}));
  const rv = { draft, editorial: F.RUN1_EDITORIAL_2, factual: [], mechanical, coldRead: null, cycle: 2, purpose: null, instructions: null, retryNote: null } as unknown as Parameters<typeof revise32.user>[1];
  // the copy chief's note quotes the tag once; the new version's facts and deal name the row as well
  assertEquals(revise31.user(ctx, rv).split(yearly).length - 1, 1);
  assertEquals(revise32.user(ctx, rv).split(yearly).length - 1, 3);

  // every other format reads its list as before
  for (const spec of Object.values(FORMATS)) {
    if (spec.id === F.COLD.id) continue;
    const other = F.runCtx(F.RUN1, { format: spec });
    const otherPlan = planDraft(spec);
    const otherArgs = { ...args, call: otherPlan.calls[0], callTotal: otherPlan.calls.length };
    assertEquals(draft30.user(other, otherArgs), draft29.user(other, otherArgs), `draft: ${spec.id}`);
    assertEquals(revise32.user(other, rv), revise31.user(other, rv), `revise: ${spec.id}`);
  }
});

Deno.test("ledger tags: a revision that took the yearly price's tag off gets it back (revise attempt 2 of run 1)", () => {
  const v3 = F.RUN1_VERSIONS[2];
  const v4 = F.RUN1_VERSIONS[3];
  const yearly = tag(F.R1.yearly);
  assert(block(v3, "problem_or_case-1").text.includes(`$149 a year ${yearly}`));
  assert(!block(v4, "problem_or_case-1").text.includes(yearly));
  const quotes = [block(v3, "problem_or_case-1").text, block(v3, "followup-1").text];
  const rec = reconcileRevision(v3, revision(v4, ["problem_or_case-1", "followup-1"]), quotes, [], undefined, { spec: F.COLD, claims: F.RUN1.claims, exemptTerms: [] });
  assertEquals(rec.tagsKept, [{ block: "problem_or_case-1", tags: [F.R1.yearly] }, { block: "followup-1", tags: [F.R1.yearly] }]);
  // the block that only lost the tag is the block as it was; the follow-up keeps its cut and gets its tag back
  assertEquals(block(rec.sections, "problem_or_case-1"), block(v3, "problem_or_case-1"));
  assertEquals(block(rec.sections, "followup-1").text, `The $399 ${tag(F.R1.price)} already covers your hosting, and the $149 a year ${yearly} starts after that.`);
  assertEquals(rec.changed, ["followup-1"]);
  // without the ledger the desk restores nothing
  assertEquals(reconcileRevision(v3, revision(v4, ["problem_or_case-1", "followup-1"]), quotes, [], undefined, { spec: F.COLD }).tagsKept, []);
});

Deno.test("ledger tags: the tag comes back only to a figure its row states and the user kept", () => {
  const b = (text: string): Block => ({ id: "body-1", type: "paragraph", text, items: null, meta: null });
  const was = b(`Then for $149 a year ${tag(F.R1.yearly)} I keep it hosted.`);
  // the figure stays: the tag goes back after the same words
  assertEquals(restoreFigureTags(was, b("Then for $149 a year I keep it hosted and make your small updates."), F.RUN1.claims).block.text, `Then for $149 a year ${tag(F.R1.yearly)} I keep it hosted and make your small updates.`);
  // the words around it changed: the tag goes right after the figure
  assertEquals(restoreFigureTags(was, b("Hosting is $149 each year after that."), F.RUN1.claims).block.text, `Hosting is $149 ${tag(F.R1.yearly)} each year after that.`);
  // and never inside a word
  assertEquals(restoreFigureTags(was, b("Hosting is $149/year after that."), F.RUN1.claims).block.text, `Hosting is $149/year ${tag(F.R1.yearly)} after that.`);
  assertEquals(restoreFigureTags(was, b("Hosting stays on (for $149)."), F.RUN1.claims).block.text, `Hosting stays on (for $149 ${tag(F.R1.yearly)}).`);
  // the figure is gone or changed: nothing to tag
  assertEquals(restoreFigureTags(was, b("Then I keep it hosted."), F.RUN1.claims).tags, []);
  assertEquals(restoreFigureTags(was, b("Then for $1,149 a year I keep it hosted."), F.RUN1.claims).tags, []);
  // the figure carries another row's tag: it is tagged
  assertEquals(restoreFigureTags(was, b(`Then for $149 a year ${tag(F.R1.renewal)} I keep it hosted.`), F.RUN1.claims).tags, []);
  // the row does not state the figure, or the user dropped it, or it is not on file: no tag comes back
  const price = b(`It costs $149 ${tag(F.R1.price)} a year.`);
  assertEquals(restoreFigureTags(price, b("It costs $149 a year."), F.RUN1.claims).tags, []);
  const dropped = F.RUN1.claims.map((c) => (c.id === F.R1.yearly ? { ...c, user_decision: "drop" } : c)) as ClaimRow[];
  assertEquals(restoreFigureTags(was, b("Then for $149 a year I keep it hosted."), dropped).tags, []);
  assertEquals(restoreFigureTags(was, b("Then for $149 a year I keep it hosted."), []).tags, []);
  // a tag that followed a name, not a figure, is the writer's to place
  const name = b(`I'm Chris ${tag(F.R1.speaker)}.`);
  assertEquals(restoreFigureTags(name, b("I'm Chris."), F.RUN1.claims).tags, []);
  // a list keeps its items: the tag goes back in the item that still says the figure
  const list = (items: string[]): Block => ({ id: "bullets-1", type: "bullets", text: "", items, meta: null });
  const r = restoreFigureTags(list([`Built in 24 hours ${tag(F.R1.day)}`, "Hosted"]), list(["Built in 24 hours, start to finish", "Hosted"]), F.RUN1.claims);
  assertEquals(r.block.items, [`Built in 24 hours ${tag(F.R1.day)}, start to finish`, "Hosted"]);
  assertEquals(r.block.text, "");
});
