/**
 * The prompt versions the cold email fix adds (docs/04 Section 9, the owner's rule of 2026-12-10): each step imports
 * the new version, a published row's system text is the module's own (draft and factual keep their predecessor's,
 * the copy chief, the reviser and the tell edit gain one rule), and every other format reads its predecessor's
 * message character for character.
 */
import { assert, assertEquals } from "@std/assert";
import { draftPrompt as draft29, type DraftArgs } from "../prompts/draft.v29.ts";
import { draftPrompt as draft30 } from "../prompts/draft.v30.ts";
import { editorialPrompt as editorial29 } from "../prompts/editorial.v29.ts";
import { editorialPrompt as editorial30, READER_FIRST_REVIEW } from "../prompts/editorial.v30.ts";
import { factualPrompt as factual16 } from "../prompts/factual.v16.ts";
import { factualPrompt as factual17 } from "../prompts/factual.v17.ts";
import { revisePrompt as revise31 } from "../prompts/revise.v31.ts";
import { READER_FIRST_REVISION, revisePrompt as revise32 } from "../prompts/revise.v32.ts";
import { tellEditPrompt as tellEdit18 } from "../prompts/tell_edit.v18.ts";
import { READER_FIRST_EDIT, tellEditPrompt as tellEdit19 } from "../prompts/tell_edit.v19.ts";
import { coldReadPrompt } from "../prompts/cold_read.v7.ts";
import { FORMATS } from "../formats/index.ts";
import { planDraft } from "../draft/plan.ts";
import { readsDeskRules } from "../draft/reader_facts.ts";
import { analyzeDraft } from "../tells.ts";
import { editableUnits } from "../draft/tell_edit.ts";
import { MechanicalReport } from "../schemas/review.ts";
import * as F from "./copy_fixtures.ts";

const STEPS = new URL("../steps/", import.meta.url);
const promptImports = async (step: string) => Array.from((await Deno.readTextFile(new URL(`${step}.ts`, STEPS))).matchAll(/from "\.\.\/prompts\/([a-z_]+\.v\d+)\.ts"/g), (m) => m[1]);

Deno.test("versions: each step imports the new version, and the cold read stays at 7", async () => {
  assert((await promptImports("draft")).includes("draft.v30"));
  assert((await promptImports("editorial")).includes("editorial.v30"));
  assert((await promptImports("factual")).includes("factual.v17"));
  assert((await promptImports("revise")).includes("revise.v32"));
  assert((await promptImports("tell_edit")).includes("tell_edit.v19"));
  assert((await promptImports("cold_read")).includes("cold_read.v7"));
  for (const [step, old] of [["draft", "draft.v29"], ["editorial", "editorial.v29"], ["factual", "factual.v16"], ["revise", "revise.v31"], ["tell_edit", "tell_edit.v18"]]) assert(!(await promptImports(step)).includes(old), `${step} still imports ${old}`);
  assertEquals([draft30.version, editorial30.version, factual17.version, revise32.version, tellEdit19.version, coldReadPrompt.version], [30, 30, 17, 32, 19, 7]);
  assertEquals([draft30.step, editorial30.step, factual17.step, revise32.step, tellEdit19.step], ["draft", "editorial", "factual", "revise", "tell_edit"]);
});

Deno.test("versions: the system text a published row holds, module by module", () => {
  // draft and factual change only their user messages, which are built in code and act on deploy
  assertEquals(draft30.system, draft29.system);
  assertEquals(factual17.system, factual16.system);
  // the copy chief, the reviser and the tell edit gain one rule each, so their rows are published with the new text
  assertEquals(editorial30.system, `${editorial29.system}\n\n${READER_FIRST_REVIEW}`);
  assertEquals(revise32.system, `${revise31.system}\n\n${READER_FIRST_REVISION}`);
  assertEquals(tellEdit19.system, `${tellEdit18.system}\n\n${READER_FIRST_EDIT}`);
  for (const rule of [READER_FIRST_REVIEW, READER_FIRST_REVISION, READER_FIRST_EDIT]) {
    assert(!/[–—#]|\p{Extended_Pictographic}/u.test(rule), "plain words: no dash, hashtag or emoji");
    assert(!/\b(?:claude|opus|sonnet|haiku|gpt|gemini)\b/i.test(rule), "no model names");
    assert(rule.includes("IN THIS PIECE LINE ONE IS ABOUT THE READER"), "the rule names the block the request carries");
  }
});

Deno.test("versions: every other format reads its predecessor's message, character for character", () => {
  const draft = F.draftOf(F.RUN1_FINAL);
  const mechanical = MechanicalReport.parse(analyzeDraft(F.RUN1_FINAL, F.COLD, {}));
  let compared = 0;
  for (const spec of Object.values(FORMATS)) {
    if (readsDeskRules(spec)) continue;
    const ctx = F.runCtx(F.RUN2, { format: spec });
    const plan = planDraft(spec);
    const args: DraftArgs = { call: plan.calls[0], callIndex: 1, callTotal: plan.calls.length, awareness: "problem_aware", segment: null, sophistication: "3", thesis: "the thesis", argumentText: "", drafted: [], leads: null, leadTypes: ["promise", "secret", "proclamation"], examplesText: "", retryNote: null };
    assertEquals(draft30.user(ctx, args), draft29.user(ctx, args), `draft: ${spec.id}`);
    assertEquals(factual17.user(ctx, { draft, retryNote: null }), factual16.user(ctx, { draft, retryNote: null }), `factual: ${spec.id}`);
    const ed = { draft, thesis: "the thesis", argumentText: "", coldRead: null, mechanical, controlText: "", awareness: "problem_aware", segment: null, chosenLeadType: null, purpose: null, instructions: null, retryNote: null } as Parameters<typeof editorial30.user>[1];
    assertEquals(editorial30.user(ctx, ed), editorial29.user(ctx, ed), `editorial: ${spec.id}`);
    const rv = { draft, editorial: F.RUN2_EDITORIAL_1, factual: [], mechanical, coldRead: null, cycle: 1, purpose: null, instructions: null, retryNote: null } as unknown as Parameters<typeof revise32.user>[1];
    assertEquals(revise32.user(ctx, rv), revise31.user(ctx, rv), `revise: ${spec.id}`);
    const te = { draft, units: editableUnits(draft, spec), findings: [], exemptTerms: ["superstar"], groupIndex: 0, groupTotal: 1, retryNote: null, cadence: null, acceptedWording: [] } as Parameters<typeof tellEdit19.user>[1];
    assertEquals(tellEdit19.user(ctx, te), tellEdit18.user(ctx, te), `tell edit: ${spec.id}`);
    compared++;
  }
  assertEquals(compared, Object.keys(FORMATS).length - 1, "every format but the cold email");
  // the cold email's messages are the ones that change
  const cold = F.runCtx(F.RUN2);
  assert(factual17.user(cold, { draft, retryNote: null }) !== factual16.user(cold, { draft, retryNote: null }));
});
