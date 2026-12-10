/**
 * The intake step's reruns against a fake model: a wrong-shape answer is rerun with its problems named, once always
 * and a second time when the time budget has room, for each of the two calls; the truncation retry is as it was.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { InvalidOutputError, TruncatedError } from "../llm.ts";
import v24, { CALL_1_TASK } from "../prompts/intake.v24.ts";
import { IntakeOutput } from "../schemas/brief.ts";
import { PERSIST_RESERVE_MS } from "../steps/budget.ts";
import { makeIntakeStep, roomForSecondShapeRetry, SECOND_SHAPE_RETRY_MIN_MS } from "../steps/intake.ts";
import { fakeCall, fakeCtx, INTAKE, type Recorded } from "./brief_fixtures.ts";

const noSources = () => Promise.resolve([]);
const shape = (issue: string) => new InvalidOutputError([issue], "{}");
const isBrief = (rec: Recorded) => rec.purpose.startsWith("intake.brief");
const isLedger = (rec: Recorded) => rec.purpose.startsWith("intake.ledger");
/** A context whose invocation has this much of its budget left for model calls. */
const ctxWithRoom = (ms: number) => fakeCtx({ timeBudgetMs: 300_000, startedAt: Date.now() - (300_000 - PERSIST_RESERVE_MS - ms) });

Deno.test("intake reruns: an answer that fits is one call each, on version 24's messages", async () => {
  const model = fakeCall(() => INTAKE);
  const ctx = fakeCtx();
  const res = await makeIntakeStep({ call: model.call, loadSources: noSources })(ctx);
  assertEquals(model.calls.map((c) => [c.purpose, c.effort]), [["intake.brief_config_questions", "medium"], ["intake.ledger", "low"]]);
  assertEquals(model.calls[0].system, v24.system);
  assertStringIncludes(model.calls[0].user, `Call 1 of 2 for the offer labeled "DailyGreens"${CALL_1_TASK}`);
  assert(!model.calls[0].user.includes("return claims"));
  assertStringIncludes(model.calls[1].user, 'Call 2 of 2 for the offer labeled "DailyGreens"');
  assertEquals(res.output, IntakeOutput.parse(INTAKE));
  assert(!ctx.messages.join("\n").includes("wrong shape"));
});

Deno.test("intake reruns: the brief call is rerun a second time for its shape, each rerun naming the answer before it", async () => {
  const model = fakeCall((_rec, n) => {
    if (n === 1) throw shape("brief.price.amount: expected number, received string");
    if (n === 2) throw shape("config: expected object, received undefined");
    return INTAKE;
  });
  const ctx = fakeCtx();
  const res = await makeIntakeStep({ call: model.call, loadSources: noSources })(ctx);
  assertEquals(model.calls.map((c) => [c.purpose, c.effort]), [
    ["intake.brief_config_questions", "medium"],
    ["intake.brief_config_questions.retry_shape", "medium"],
    ["intake.brief_config_questions.retry_shape_2", "medium"],
    ["intake.ledger", "low"],
  ]);
  const [first, second, third] = model.calls.map((c) => c.user);
  assert(!first.includes("<retry>"));
  // the first rerun names the first answer's problem, the second rerun the first rerun's
  assertStringIncludes(second, "<retry>");
  assertStringIncludes(second, "brief.price.amount: expected number, received string");
  assert(!second.includes("config: expected object"));
  assertStringIncludes(third, "config: expected object, received undefined");
  assert(!third.includes("brief.price.amount: expected number"));
  // both name the keys this call's answer holds, and both carry this version's task line
  for (const user of [second, third]) {
    assertStringIncludes(user, "exactly three top-level keys: brief, config and questions");
    assertStringIncludes(user, CALL_1_TASK);
  }
  assertEquals(res.output, IntakeOutput.parse(INTAKE));
  // the progress line says what is happening each time
  assertEquals(ctx.messages.filter((m) => m.includes("wrong shape")), ["The brief came back in the wrong shape; writing it again", "The brief came back in the wrong shape a second time; writing it once more"]);
});

Deno.test("intake reruns: a third wrong-shape brief fails the build, with no ledger call spent", async () => {
  const model = fakeCall((rec) => {
    if (isBrief(rec)) throw shape("brief: expected object, received undefined");
    return INTAKE;
  });
  await assertRejects(() => makeIntakeStep({ call: model.call, loadSources: noSources })(fakeCtx()), InvalidOutputError);
  assertEquals(model.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry_shape", "intake.brief_config_questions.retry_shape_2"]);
});

Deno.test("intake reruns: the ledger call is rerun a second time for its shape too", async () => {
  let ledgerCalls = 0;
  const model = fakeCall((rec) => {
    if (isLedger(rec) && ++ledgerCalls <= 2) throw shape(`claims.${ledgerCalls}.claim_type: Invalid option`);
    return INTAKE;
  });
  const ctx = fakeCtx();
  const res = await makeIntakeStep({ call: model.call, loadSources: noSources })(ctx);
  assertEquals(model.calls.map((c) => [c.purpose, c.effort]), [
    ["intake.brief_config_questions", "medium"],
    ["intake.ledger", "low"],
    ["intake.ledger.retry_shape", "low"],
    ["intake.ledger.retry_shape_2", "low"],
  ]);
  assertStringIncludes(model.calls[2].user, "claims.1.claim_type: Invalid option");
  assertStringIncludes(model.calls[3].user, "claims.2.claim_type: Invalid option");
  assert(!model.calls[3].user.includes("claims.1.claim_type"));
  for (const c of model.calls.slice(2)) assertStringIncludes(c.user, "exactly one top-level key: claims");
  assertEquals(IntakeOutput.parse(res.output).claims.length, 1);
  assertEquals(ctx.messages.filter((m) => m.includes("wrong shape")), ["The ledger came back in the wrong shape; writing it again", "The ledger came back in the wrong shape a second time; writing it once more"]);

  const never = fakeCall((rec) => {
    if (isLedger(rec)) throw shape("claims: expected array, received undefined");
    return INTAKE;
  });
  await assertRejects(() => makeIntakeStep({ call: never.call, loadSources: noSources })(fakeCtx()), InvalidOutputError);
  assertEquals(never.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.ledger", "intake.ledger.retry_shape", "intake.ledger.retry_shape_2"]);
});

Deno.test("intake reruns: the second rerun starts only when the budget has room for it and for what follows", async () => {
  // the table: the brief's second rerun must leave the ledger its call; the ledger's needs only its own
  const at = (left: number) => ({ timeBudgetMs: 300_000, startedAt: 0, now: 300_000 - PERSIST_RESERVE_MS - left });
  for (const [phase, left, want] of [
    ["brief", SECOND_SHAPE_RETRY_MIN_MS.brief, true],
    ["brief", SECOND_SHAPE_RETRY_MIN_MS.brief - 1, false],
    ["brief", SECOND_SHAPE_RETRY_MIN_MS.ledger, false],
    ["ledger", SECOND_SHAPE_RETRY_MIN_MS.ledger, true],
    ["ledger", SECOND_SHAPE_RETRY_MIN_MS.ledger - 1, false],
    ["ledger", 0, false],
    ["brief", -60_000, false],
  ] as const) {
    const c = at(left);
    assertEquals(roomForSecondShapeRetry(c, phase, c.now), want, `${phase} with ${left}ms left`);
  }
  assert(SECOND_SHAPE_RETRY_MIN_MS.brief > SECOND_SHAPE_RETRY_MIN_MS.ledger);

  // the brief: one rerun, then the failure, when too little is left for a third brief call and the ledger after it
  const brief = fakeCall((rec) => {
    if (isBrief(rec)) throw shape("brief: expected object, received undefined");
    return INTAKE;
  });
  const tight = ctxWithRoom(SECOND_SHAPE_RETRY_MIN_MS.brief - 20_000);
  await assertRejects(() => makeIntakeStep({ call: brief.call, loadSources: noSources })(tight), InvalidOutputError);
  assertEquals(brief.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry_shape"]);
  assertEquals(tight.messages.filter((m) => m.includes("wrong shape")), ["The brief came back in the wrong shape; writing it again"]);

  // the ledger: the same budget still has room for its second rerun, a smaller one does not
  const ledger = () =>
    fakeCall((rec) => {
      if (isLedger(rec)) throw shape("claims: expected array, received undefined");
      return INTAKE;
    });
  const roomy = ledger();
  await assertRejects(() => makeIntakeStep({ call: roomy.call, loadSources: noSources })(ctxWithRoom(SECOND_SHAPE_RETRY_MIN_MS.brief - 20_000)), InvalidOutputError);
  assertEquals(roomy.calls.filter(isLedger).map((c) => c.purpose), ["intake.ledger", "intake.ledger.retry_shape", "intake.ledger.retry_shape_2"]);
  const spent = ledger();
  await assertRejects(() => makeIntakeStep({ call: spent.call, loadSources: noSources })(ctxWithRoom(SECOND_SHAPE_RETRY_MIN_MS.ledger - 20_000)), InvalidOutputError);
  assertEquals(spent.calls.filter(isLedger).map((c) => c.purpose), ["intake.ledger", "intake.ledger.retry_shape"]);
});

Deno.test("intake reruns: the truncation retry is as it was, and is not chained with the shape reruns", async () => {
  // a truncated first answer: one retry with less (thinking for the brief, rows for the ledger)
  const cut = fakeCall((rec) => {
    if (rec.purpose === "intake.brief_config_questions" || rec.purpose === "intake.ledger") throw new TruncatedError("{partial");
    return INTAKE;
  });
  const ctx = fakeCtx();
  await makeIntakeStep({ call: cut.call, loadSources: noSources })(ctx);
  assertEquals(cut.calls.map((c) => [c.purpose, c.effort]), [
    ["intake.brief_config_questions", "medium"],
    ["intake.brief_config_questions.retry", "low"],
    ["intake.ledger", "low"],
    ["intake.ledger.retry_compact", "low"],
  ]);
  assert(!cut.calls[1].user.includes("<retry>"));
  assertStringIncludes(cut.calls[3].user, "Cap the ledger at 50 rows");
  assertStringIncludes(ctx.messages.join("\n"), "ran past the output budget");

  // a rerun for shape that is then truncated fails: the two kinds of retry do not stack
  const mixed = fakeCall((rec, n) => {
    if (n === 1) throw shape("brief: expected object, received undefined");
    if (isBrief(rec)) throw new TruncatedError("{partial");
    return INTAKE;
  });
  await assertRejects(() => makeIntakeStep({ call: mixed.call, loadSources: noSources })(fakeCtx()), TruncatedError);
  assertEquals(mixed.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry_shape"]);

  // and a wrong-shape answer to the truncation retry fails too
  const other = fakeCall((rec, n) => {
    if (n === 1) throw new TruncatedError("{partial");
    if (isBrief(rec)) throw shape("brief: expected object, received undefined");
    return INTAKE;
  });
  await assertRejects(() => makeIntakeStep({ call: other.call, loadSources: noSources })(fakeCtx()), InvalidOutputError);
  assertEquals(other.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry"]);
});
