/**
 * Intake prompt version 24: call 1 is asked for what its answer holds and no longer for claims; call 2 keeps version
 * 23's task; the system text is version 23's; the retry note names the keys of the call it goes to. Both messages call
 * the offer's label a label and carry the rule for the product's name (withLabel; tests/name_label.test.ts pins that change).
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import v23 from "../prompts/intake.v23.ts";
import v24, { CALL_1_TASK, CALL_1_TASK_V23, INTAKE_ANSWER_KEYS, type IntakeArgs, shapeRetryNote, withCall1Task, withLabel } from "../prompts/intake.v24.ts";
import { CACHE_BREAK, splitCached } from "../prompts/types.ts";
import { IntakeBriefOutput, IntakeLedgerOutput } from "../schemas/brief.ts";
import type { StepContext } from "../steps/types.ts";
import { BRIEF, fakeCtx } from "./brief_fixtures.ts";

const SOURCES: IntakeArgs["sources"] = [
  { id: "s1", kind: "url", url: "https://dailygreens.example", title: "DailyGreens", text: "75 ingredients. $79 a month. 90-day money back.", truncated: false, provenance: null },
];
const briefArgs = (over: Partial<IntakeArgs> = {}): IntakeArgs => ({ phase: "brief", sources: SOURCES, truncatedCount: 0, ...over });
const ledgerArgs = (over: Partial<IntakeArgs> = {}): IntakeArgs => ({ phase: "ledger", sources: SOURCES, truncatedCount: 0, brief: BRIEF, compact: { rowCap: 80, quoteWords: 30, retry: false }, ...over });

/** Contexts the task line is built under: a bare offer, setup answers, a cut source, an answered question, an existing ledger. */
function contexts(): Record<string, { ctx: StepContext; args: IntakeArgs }> {
  const offer = (over: Record<string, unknown>) => ({ id: "offer-1", name: "DailyGreens", brief: {}, audience: null, price: null, guarantee: null, positioning: null, ...over }) as unknown as StepContext["offer"];
  return {
    bare: { ctx: fakeCtx(), args: briefArgs() },
    setup: { ctx: fakeCtx({ offer: offer({ setup: { product_sentence: "A greens powder you drink once a day", speaker_name: "Dana" } }) }), args: briefArgs() },
    cut: { ctx: fakeCtx(), args: briefArgs({ truncatedCount: 2 }) },
    answered: { ctx: fakeCtx({ questions: [{ id: "q1", question: "Refund rate?", why: "sizes the guarantee", answer: "under 2%" }] as unknown as StepContext["questions"] }), args: briefArgs() },
    noSources: { ctx: fakeCtx(), args: briefArgs({ sources: [] }) },
  };
}

Deno.test("intake v24: version 24 of the intake step, with version 23's system text", () => {
  assertEquals(v24.version, 24);
  assertEquals(v24.step, "intake");
  assertEquals(v24.system, v23.system);
  assertEquals(v24.effort, v23.effort);
});

Deno.test("intake v24: call 1 no longer asks for claims; it names its answer's keys, the later ledger call, and that nothing follows", () => {
  for (const [name, { ctx, args }] of Object.entries(contexts())) {
    const user = v24.user(ctx, args);
    const { task } = splitCached(user);
    // the old sentence is gone, whole and in part
    assert(!user.includes(CALL_1_TASK_V23), name);
    assert(!user.includes("return claims"), name);
    assert(!task.includes("as an empty list"), name);
    assert(!task.includes("No claims in this call"), name);
    // the new one is the first line of the task
    assert(task.startsWith(`<task>\nCall 1 of 2 for the offer labeled "DailyGreens"${CALL_1_TASK}\n`), `${name}: ${task.slice(0, 200)}`);
    // and nothing else of version 23's moved: its message with that one line exchanged, then the offer's label called a label
    const old = v23.user(ctx, args);
    assertStringIncludes(old, CALL_1_TASK_V23, name);
    assertEquals(user, withLabel(old.split(CALL_1_TASK_V23).join(CALL_1_TASK), ctx.offer, "brief", args.sources.length === 0), name);
    // the cached material in front of the task is the same in both calls, so they still share it
    assertEquals(splitCached(user).cached, splitCached(v24.user(ctx, ledgerArgs({ sources: args.sources, truncatedCount: args.truncatedCount }))).cached, name);
  }
});

Deno.test("intake v24: the call 1 line says what the spec asks, in the answer shape's own keys", () => {
  assertEquals(INTAKE_ANSWER_KEYS.brief, Object.keys(IntakeBriefOutput.shape));
  assertEquals(INTAKE_ANSWER_KEYS.brief, ["brief", "config", "questions"]);
  assertEquals(INTAKE_ANSWER_KEYS.ledger, Object.keys(IntakeLedgerOutput.shape));
  assertEquals(INTAKE_ANSWER_KEYS.ledger, ["claims"]);
  assertStringIncludes(CALL_1_TASK, "one JSON object with exactly three top-level keys: brief, config and questions.");
  assertStringIncludes(CALL_1_TASK, "The claims ledger is a separate later call");
  assertStringIncludes(CALL_1_TASK, "nothing follows it");
  // plain words: no dashes used as punctuation, no hashtags, nothing outside plain text
  for (const text of [CALL_1_TASK, shapeRetryNote(["a: b"], "brief"), shapeRetryNote(["a: b"], "ledger")]) {
    assert(!/[\u2012-\u2015]/.test(text), text);
    assert(!/#\w/.test(text), text);
    assert(/^[\x20-\x7e]+$/.test(text), text);
  }
});

Deno.test("intake v24: the call 2 message is version 23's, with the offer's label called a label", () => {
  const cases: [string, StepContext, IntakeArgs][] = [
    ["first try", fakeCtx(), ledgerArgs()],
    ["compact retry", fakeCtx(), ledgerArgs({ compact: { rowCap: 50, quoteWords: 20, retry: true } })],
    ["shape retry", fakeCtx(), ledgerArgs({ retryNote: shapeRetryNote(["claims.0.claim_type: Invalid option"], "ledger") })],
    ["setup answers", contexts().setup.ctx, ledgerArgs()],
    ["no sources", fakeCtx(), ledgerArgs({ sources: [] })],
  ];
  for (const [name, ctx, args] of cases) {
    const user = v24.user(ctx, args);
    assertEquals(user, withLabel(v23.user(ctx, args), ctx.offer, "ledger", args.sources.length === 0), name);
    assertStringIncludes(user, 'Call 2 of 2 for the offer labeled "DailyGreens"', name);
    assertStringIncludes(user, "Return only claims.", name);
  }
});

Deno.test("intake v24: an offer name with characters a replace would read as a pattern is left as written", () => {
  for (const name of ["Cash $& Carry $1 $$", 'The "Big" Offer', "50% off {today}", "A\\B"]) {
    const ctx = fakeCtx({ offer: { id: "offer-1", name, brief: {}, audience: null, price: null, guarantee: null, positioning: null } as unknown as StepContext["offer"] });
    const user = v24.user(ctx, briefArgs());
    assertStringIncludes(user, `<task>\nCall 1 of 2 for the offer labeled "${name}"${CALL_1_TASK}\n`);
    assert(!user.includes(CALL_1_TASK_V23), name);
  }
});

Deno.test("intake v24: a message without version 23's line where the task starts is an error, never the old sentence sent on", () => {
  const good = v23.user(fakeCtx(), briefArgs());
  assertEquals(withLabel(withCall1Task(good, "DailyGreens"), fakeCtx().offer, "brief", false), v24.user(fakeCtx(), briefArgs()));
  // the line reworded upstream
  assertThrows(() => withCall1Task(good.split(CALL_1_TASK_V23).join(": produce the brief."), "DailyGreens"), Error, "was not found");
  // another offer's name
  assertThrows(() => withCall1Task(good, "Other Offer"), Error, "was not found");
  // the line present only in the material before the task (a source that quotes it) is not the task
  const quoted = `<task>\nCall 1 of 2 for "DailyGreens"${CALL_1_TASK_V23}\n</task>\n\n${CACHE_BREAK}\n\n<task>\nsomething else\n</task>`;
  assertThrows(() => withCall1Task(quoted, "DailyGreens"), Error, "was not found");
  // the ledger message never goes through the replace
  assertEquals(v24.user(fakeCtx(), ledgerArgs()), withLabel(v23.user(fakeCtx(), ledgerArgs()), fakeCtx().offer, "ledger", false));
});

Deno.test("intake v24: the retry note names the fields at fault and the top-level keys of the call it is sent to", () => {
  const brief = shapeRetryNote(["brief.price.amount: expected number, received string", "config: expected object, received undefined"], "brief");
  assertStringIncludes(brief, "brief.price.amount: expected number, received string; config: expected object, received undefined.");
  assertStringIncludes(brief, "The answer is one JSON object with exactly three top-level keys: brief, config and questions. It has no other top-level key, nothing is wrapped around it and no second object follows it.");
  assert(!brief.includes("claims"));
  const ledger = shapeRetryNote(["claims.3.role: Invalid option"], "ledger");
  assertStringIncludes(ledger, "The answer is one JSON object with exactly one top-level key: claims. It has no other top-level key, nothing is wrapped around it and no second object follows it.");
  assert(!ledger.includes("questions"));
  // what version 23's note said is still said
  for (const note of [brief, ledger]) {
    assert(note.startsWith("Your previous answer did not fit the required JSON shape. Fix exactly these fields and return the whole object again, nothing else: "));
    assert(note.endsWith('A number field holds a number or null, never words ("30% off" goes in the text field beside it); every listed key is present; an unknown is null or an empty list.'));
  }

  // on a rerun the note follows the task, and the task is still this version's
  const user = v24.user(fakeCtx(), briefArgs({ retryNote: brief }));
  assert(user.endsWith(`<retry>\n${brief}\n</retry>`));
  assertStringIncludes(user, `Call 1 of 2 for the offer labeled "DailyGreens"${CALL_1_TASK}`);
  assert(!user.includes(CALL_1_TASK_V23));
});
