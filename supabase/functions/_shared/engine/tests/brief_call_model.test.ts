/**
 * The intake calls through the real model client with its transport replaced in process. Nothing leaves the test:
 * the stub in brief_fixtures.ts answers every request itself, the key is a placeholder, and the test run has no network
 * permission.
 * What is checked here is what the fake-model tests cannot see: the message as it is sent, the reading of an answer
 * that arrives in pieces, and what a wrong-shape answer leaves in the call log and on the console.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { z } from "zod";
import type { Db } from "../../supabase.ts";
import { callModel, InvalidOutputError, LOGGED_ERROR_MAX_CHARS, RefusalError, TruncatedError } from "../llm.ts";
import v24, { CALL_1_TASK } from "../prompts/intake.v24.ts";
import { IntakeBriefOutput, IntakeOutput } from "../schemas/brief.ts";
import { makeIntakeStep } from "../steps/intake.ts";
import { BRIEF, CLAIM, consoleErrors, FakeDb, fakeCtx, HEAD, INTAKE, offline, type Reply, type Sent, sent, userText } from "./brief_fixtures.ts";

/** A database that keeps the llm_calls rows it is given. */
function callLog(): { db: Db; rows: Record<string, unknown>[] } {
  const db = new FakeDb();
  return { db: db.client, rows: db.rows("llm_calls") };
}

/** The JSON Schema a prompt-described call shows the model: the last line of its format instruction. */
const shownSchema = (s: Sent) => JSON.parse(userText(s).split("\n").at(-1)!) as { required: string[]; properties: Record<string, unknown> };
const j = JSON.stringify;
// the model client is built once and kept for every test, so the per-test timer and resource checks are left off
const opts = { sanitizeOps: false, sanitizeResources: false };
const call = (db: Db, purpose: string) => ({ model: "placeholder-model", effort: "low" as const, system: "system text", user: "user text", log: { db, purpose } });

// ---------- reading the answer ----------

Deno.test("call model, offline: a brief that arrives in pieces is read as one answer", opts, async () => {
  const want = IntakeBriefOutput.parse(HEAD);
  for (const [name, texts] of [
    ["one object", [j(HEAD)]],
    ["the object, then a stray claims object after it", [`${j(HEAD)}\n${j({ claims: [] })}`]],
    ["the object, then a stray claims object in a second block", [j(HEAD), j({ claims: [] })]],
    ["one object per key", [`${j({ brief: BRIEF })}\n${j({ config: HEAD.config })}\n${j({ questions: HEAD.questions })}`]],
    ["two objects in two blocks", [j({ brief: BRIEF }), j({ config: HEAD.config, questions: HEAD.questions })]],
    ["under one key", [j({ answer: HEAD })]],
    ["in a list of one", [j([HEAD])]],
    ["in a list, with a stray second item", [j([HEAD, { claims: [] }])]],
    ["in a list, split over its items", [j([{ brief: BRIEF, config: HEAD.config }, { questions: HEAD.questions }])]],
    ["words around it", [`Here is the brief.\n${j(HEAD)}\nThat is the whole answer.`]],
  ] as const) {
    const log = callLog();
    const res = await offline(() => ({ texts: [...texts] }), () => callModel({ ...call(log.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }));
    assertEquals(res.output, want, name);
    assertEquals(sent.length, 1, name);
    assertEquals(log.rows.length, 1, name);
    assertEquals(log.rows[0].error, null, name);
    assertEquals(log.rows[0].purpose, "intake.brief_config_questions");
    assertEquals(log.rows[0].request_id, "req_test_1");
  }
  // this schema is too large for the native format: the call describes the shape in the message instead
  assertEquals(sent[0].body.output_config.format, undefined);
  assertStringIncludes(userText(sent[0]), "OUTPUT FORMAT: respond with exactly one JSON object and nothing else");
  assertEquals(shownSchema(sent[0]).required, ["brief", "config", "questions"]);
});

Deno.test("call model, offline: a wrong-shape answer is thrown, logged with what it held, and printed once", opts, async () => {
  const log = callLog();
  const texts = [j({ brief: BRIEF }), j({ claims: [] })];
  const { lines, result: error } = await consoleErrors(() =>
    offline(() => ({ texts }), () => assertRejects(() => callModel({ ...call(log.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), InvalidOutputError))
  );
  // the error a step reruns on: the problems of the best reading (the two objects together), and the shape beside them
  assert(error.issues.some((i) => i.startsWith("config: ")), error.issues.join(" | "));
  assert(error.issues.some((i) => i.startsWith("questions: ")), error.issues.join(" | "));
  assert(!error.issues.some((i) => i.startsWith("brief")), "the brief was there and read");
  assertEquals(error.shape, "2 top-level JSON values: 1) object {brief}; 2) object {claims}");
  assert(!error.message.includes("answer shape"), "the shape is for the log, not for the message a run can show");
  assertEquals(error.text, texts.join("\n"));

  // the call's row: the issues, then the shape, inside the limit
  assertEquals(log.rows.length, 1);
  const logged = String(log.rows[0].error);
  assert(logged.startsWith("structured output failed validation: "), logged);
  assert(logged.endsWith(" | answer shape: 2 top-level JSON values: 1) object {brief}; 2) object {claims}"), logged);
  assert(logged.length <= LOGGED_ERROR_MAX_CHARS);
  assertEquals(log.rows[0].stop_reason, "end_turn");

  // one console line: which call, the shape, the start of the text
  const printed = lines.filter((l) => l.startsWith("llm wrong-shape answer"));
  assertEquals(printed.length, 1);
  assertStringIncludes(printed[0], "purpose=intake.brief_config_questions");
  assertStringIncludes(printed[0], "shape=[2 top-level JSON values: 1) object {brief}; 2) object {claims}]");
  assertStringIncludes(printed[0], '{"brief":{"product_name":"DailyGreens"');
  assert(!printed[0].includes("\n"));

  // a long answer is printed as its two ends, and the row stays inside the limit whatever the answer held
  const long = callLog();
  const huge = j({ ...Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`unexpected_key_number_${i}_${"x".repeat(60)}`, "y".repeat(400)])) });
  const second = await consoleErrors(() => offline(() => ({ texts: [huge] }), () => assertRejects(() => callModel({ ...call(long.db, "intake.ledger"), schema: IntakeBriefOutput }), InvalidOutputError)));
  const line = second.lines.find((l) => l.startsWith("llm wrong-shape answer"))!;
  assertStringIncludes(line, `chars=${huge.length}`);
  assertStringIncludes(line, " [...] ");
  assert(line.length < 1700, `the printed line is ${line.length} characters`);
  assert(String(long.rows[0].error).length <= LOGGED_ERROR_MAX_CHARS);
  assertStringIncludes(String(long.rows[0].error), " | answer shape: 1 top-level JSON value: object {");

  // no JSON at all
  const none = callLog();
  const third = await consoleErrors(() => offline(() => ({ texts: ["I could not find a product in these sources."] }), () => assertRejects(() => callModel({ ...call(none.db, "intake.ledger"), schema: IntakeBriefOutput }), InvalidOutputError)));
  assertEquals(third.result.issues, ["(root): the answer held no JSON object"]);
  assertEquals(third.result.shape, "no JSON value found");
  assertStringIncludes(String(none.rows[0].error), " | answer shape: no JSON value found");
});

Deno.test("call model, offline: the diagnostics never fail the call", opts, async () => {
  // a console that throws: the wrong-shape error still reaches the caller, and the row is still written
  const log = callLog();
  const realError = console.error;
  console.error = () => {
    throw new Error("the console is gone");
  };
  try {
    const e = await offline(() => ({ texts: [j({ brief: BRIEF })] }), () => assertRejects(() => callModel({ ...call(log.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), InvalidOutputError));
    assertEquals(e.shape, "1 top-level JSON value: object {brief}");
  } finally {
    console.error = realError;
  }
  assertEquals(log.rows.length, 1);
  assertStringIncludes(String(log.rows[0].error), "answer shape: 1 top-level JSON value: object {brief}");

  // a log that cannot be written: a good answer is still returned, a wrong-shape one still thrown as itself
  const broken = { from: () => ({ insert: () => Promise.reject(new Error("the log is down")) }) } as unknown as Db;
  const { result } = await consoleErrors(() => offline(() => ({ texts: [j({ brief: BRIEF }), j({ config: HEAD.config, questions: HEAD.questions })] }), () => callModel({ ...call(broken, "intake.brief_config_questions"), schema: IntakeBriefOutput })));
  assertEquals(result.output, IntakeBriefOutput.parse(HEAD));
  await consoleErrors(() => offline(() => ({ texts: ["{}"] }), () => assertRejects(() => callModel({ ...call(broken, "intake.brief_config_questions"), schema: IntakeBriefOutput }), InvalidOutputError)));
});

Deno.test("call model, offline: a cut-off answer and a refusal are reported as before", opts, async () => {
  // cut off at the length limit: no reading is tried, nothing is logged as an error, no wrong-shape line
  const cut = callLog();
  const partial = '{"brief":{"product_name":"DailyGreens","one_line":"A once-a-day';
  const first = await consoleErrors(() => offline(() => ({ texts: [partial], stop: "max_tokens" }), () => assertRejects(() => callModel({ ...call(cut.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), TruncatedError)));
  assertEquals(first.result.partialText, partial);
  assertEquals(cut.rows[0].error, null);
  assertEquals(cut.rows[0].stop_reason, "max_tokens");
  assertEquals(first.lines.filter((l) => l.startsWith("llm wrong-shape answer")), []);
  // a cut-off answer that happens to hold a whole object is still cut off
  await consoleErrors(() => offline(() => ({ texts: [`${j(HEAD)}\n{"claims":[`], stop: "max_tokens" }), () => assertRejects(() => callModel({ ...call(cut.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), TruncatedError)));

  const refused = callLog();
  const second = await consoleErrors(() =>
    offline(() => ({ texts: [], stop: "refusal", stopDetails: { category: "policy", explanation: "declined" } }), () => assertRejects(() => callModel({ ...call(refused.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), RefusalError))
  );
  assertEquals(second.result.category, "policy");
  assertEquals(refused.rows[0].error, null);
  assertEquals(refused.rows[0].stop_reason, "refusal");
  assertEquals(second.lines.filter((l) => l.startsWith("llm wrong-shape answer")), []);
});

Deno.test("call model, offline: a small schema still asks for the native format, and its answer is read the same way", opts, async () => {
  const Small = z.object({ verdict: z.string(), score: z.number() });
  const log = callLog();
  const ok = await offline(() => ({ texts: [j({ verdict: "keep", score: 3 })] }), () => callModel({ ...call(log.db, "small.call"), schema: Small }));
  assertEquals(ok.output, { verdict: "keep", score: 3 });
  assert(sent[0].body.output_config.format, "the native format is requested");
  assert(!userText(sent[0]).includes("OUTPUT FORMAT"), "and the shape is not described in the message as well");
  assertEquals(sent[0].body.output_config.effort, "low");
  assertEquals(log.rows[0].error, null);

  const { result: e } = await consoleErrors(() => offline(() => ({ texts: [j({ verdict: "keep", score: "three" })] }), () => assertRejects(() => callModel({ ...call(log.db, "small.call"), schema: Small }), InvalidOutputError)));
  assertEquals(e.issues.length, 1);
  assert(e.issues[0].startsWith("score: "));
  assertEquals(e.shape, "1 top-level JSON value: object {verdict, score}");

  // a call with no schema returns its text untouched, whatever the text holds
  const plain = await offline(() => ({ texts: ['{"a":1} {"b":2}'] }), () => callModel(call(log.db, "plain.call")));
  assertEquals(plain.output, '{"a":1} {"b":2}');
});

// ---------- the intake step, end to end ----------

Deno.test("call model, offline: the intake step asks for three keys, reruns a wrong shape twice and reads the answers it gets", opts, async () => {
  const log = callLog();
  const ctx = fakeCtx({ db: log.db });
  const isLedger = (s: Sent) => userText(s).includes("Call 2 of 2");
  let briefCalls = 0;
  const reply = (s: Sent): Reply => {
    if (isLedger(s)) return { texts: [j({ ledger: { claims: [CLAIM] } })] }; // the ledger under a key of its own
    briefCalls += 1;
    if (briefCalls === 1) return { texts: [j({ brief: BRIEF, claims: [] })] }; // the old habit: claims, and the rest left out
    if (briefCalls === 2) return { texts: [j([{ brief: BRIEF, config: HEAD.config }])] }; // a list of one, still short a key
    return { texts: [j({ brief: BRIEF, config: HEAD.config }), j({ questions: HEAD.questions })] }; // split over two objects
  };
  const { lines, result } = await consoleErrors(() => offline(reply, () => makeIntakeStep({ loadSources: () => Promise.resolve([]) })(ctx)));

  assertEquals(result.output, IntakeOutput.parse(INTAKE));
  assertEquals(sent.length, 4);
  assertEquals(log.rows.map((r) => r.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry_shape", "intake.brief_config_questions.retry_shape_2", "intake.ledger"]);
  assertEquals(log.rows.map((r) => r.step), ["intake", "intake", "intake", "intake"]);

  // the message as sent: version 24's system text, the new task line, and a shape with no key for the ledger
  const [first, second, third, ledger] = sent;
  for (const s of sent) assertEquals(s.body.system.map((b) => b.text).join(""), v24.system);
  assertStringIncludes(userText(first), `Call 1 of 2 for the offer labeled "DailyGreens"${CALL_1_TASK}`);
  assert(!userText(first).includes("return claims"));
  assert(!userText(first).includes("<retry>"));
  assertEquals(Object.keys(shownSchema(first).properties), ["brief", "config", "questions"]);
  assertEquals(shownSchema(first).required, ["brief", "config", "questions"]);
  assertEquals(Object.keys(shownSchema(ledger).properties), ["claims"]);
  for (const s of sent) assertEquals(s.body.output_config.format, undefined);

  // each rerun names what the answer before it got wrong, and the keys the answer holds
  const faults = (s: Sent) => (userText(s).match(/<retry>\n[^]*?nothing else: ([^]*?)\. The answer is one JSON object with exactly three top-level keys: brief, config and questions\. /)?.[1] ?? "").split("; ");
  assertEquals(faults(second).map((f) => f.split(": ")[0]), ["config", "questions"]);
  // the list of one around the second answer is not what is reported: the key missing inside it is
  assertEquals(faults(third).map((f) => f.split(": ")[0]), ["questions"]);
  for (const s of [second, third]) assertStringIncludes(userText(s), "nothing is wrapped around it and no second object follows it");

  // the two wrong answers are on their rows with what they held; the two read answers have clean rows
  assertStringIncludes(String(log.rows[0].error), " | answer shape: 1 top-level JSON value: object {brief, claims}");
  assertStringIncludes(String(log.rows[1].error), " | answer shape: 1 top-level JSON value: list of 1, first item object {brief, config}");
  assertEquals(log.rows[2].error, null);
  assertEquals(log.rows[3].error, null);
  assertEquals(lines.filter((l) => l.startsWith("llm wrong-shape answer")).length, 2);
  assertEquals(ctx.messages.filter((m) => m.includes("wrong shape")), ["The brief came back in the wrong shape; writing it again", "The brief came back in the wrong shape a second time; writing it once more"]);
});

Deno.test("call model, offline: a ledger written as one object per source is written again, never cut down to its last item", opts, async () => {
  const log = callLog();
  const ctx = fakeCtx({ db: log.db });
  const row = (text: string) => ({ ...CLAIM, claim_text: text });
  const perSource = [{ claims: [row("a1"), row("a2")] }, { claims: [row("b1")] }];
  let ledgerCalls = 0;
  const reply = (s: Sent): Reply => {
    if (!userText(s).includes("Call 2 of 2")) return { texts: [j(HEAD)] };
    ledgerCalls += 1;
    // first a list with one object for each source, with a line of words before it; then the one object asked for
    return ledgerCalls === 1 ? { texts: [`Here is the ledger:\n${j(perSource)}`] } : { texts: [j({ claims: perSource.flatMap((p) => p.claims) })] };
  };
  const { lines, result } = await consoleErrors(() => offline(reply, () => makeIntakeStep({ loadSources: () => Promise.resolve([]) })(ctx)));

  // every row of both sources: the last item of the list would have been one row
  assertEquals(IntakeOutput.parse(result.output).claims.map((c) => c.claim_text), ["a1", "a2", "b1"]);
  assertEquals(log.rows.map((r) => r.purpose), ["intake.brief_config_questions", "intake.ledger", "intake.ledger.retry_shape"]);
  const fault = "(root): expected one object, received a list of 2 objects that repeat the key claims";
  assertEquals(String(log.rows[1].error), `structured output failed validation: ${fault} | answer shape: 1 top-level JSON value: list of 2, first item object {claims}`);
  assertEquals(log.rows[2].error, null);
  // the rerun is told what was wrong with the list, and the line printed for the first answer says what it held
  assertStringIncludes(userText(sent[2]), `nothing else: ${fault}. The answer is one JSON object with exactly one top-level key: claims.`);
  assertEquals(lines.filter((l) => l.startsWith("llm wrong-shape answer")).length, 1);
  assertEquals(ctx.messages.filter((m) => m.includes("wrong shape")), ["The ledger came back in the wrong shape; writing it again"]);
});

Deno.test("call model, offline: an answer that is not valid JSON is logged as that, with the place where reading stopped", opts, async () => {
  // quotes inside a string that were not escaped, deep in a long answer: neither end of the text shows the mistake
  const filler = "x".repeat(1500);
  const text = `{"brief":{"one_line":"${filler}","terms":"he said "cancel any time" and left"},"config":{"note":"${filler}"},"questions":[]}`;
  const at = text.indexOf("cancel any time");
  const log = callLog();
  const { lines, result: e } = await consoleErrors(() => offline(() => ({ texts: [text] }), () => assertRejects(() => callModel({ ...call(log.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), InvalidOutputError)));
  assertEquals(e.issues, [`(root): the answer is not valid JSON: it could not be read past character ${at} of ${text.length}`]);
  assertEquals(e.shape, `no JSON value could be read: ${text.length} characters, the first { or [ at character 0, reading stopped at character ${at}`);
  assertEquals(String(log.rows[0].error), `structured output failed validation: ${e.issues[0]} | answer shape: ${e.shape}`);
  // the row holds positions only; the console line shows the text around the place, and stays one bounded line
  assert(!String(log.rows[0].error).includes("cancel any time"));
  const line = lines.find((l) => l.startsWith("llm wrong-shape answer"))!;
  assertStringIncludes(line, "near=[");
  assertStringIncludes(line.slice(line.indexOf("near=["), line.indexOf(" text=")), 'he said "cancel any time" and left');
  assert(!line.includes("\n"));
  assert(line.length < 1700, `the printed line is ${line.length} characters`);

  // a short answer is printed whole, so nothing is shown twice
  const short = await consoleErrors(() => offline(() => ({ texts: ['{"brief":{},}'] }), () => assertRejects(() => callModel({ ...call(log.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), InvalidOutputError)));
  assertEquals(short.result.issues, ["(root): the answer is not valid JSON: it could not be read past character 12 of 13"]);
  const shortLine = short.lines.find((l) => l.startsWith("llm wrong-shape answer"))!;
  assert(!shortLine.includes("near=["), shortLine);
  assertStringIncludes(shortLine, 'text={"brief":{},}');
});

Deno.test("call model, offline: a log row the database refuses is printed, and a key cut through an emoji does not make it refuse one", opts, async () => {
  // the client answers a refused row with an error and does not throw: the call still returns, and the refusal is said
  const refusing = { from: () => ({ insert: () => Promise.resolve({ data: null, error: { message: "unsupported Unicode escape sequence" } }) }) } as unknown as Db;
  const { lines, result } = await consoleErrors(() => offline(() => ({ texts: [j(HEAD)] }), () => callModel({ ...call(refusing, "intake.brief_config_questions"), schema: IntakeBriefOutput })));
  assertEquals(result.output, IntakeBriefOutput.parse(HEAD));
  assertEquals(lines, ["llm_calls insert failed unsupported Unicode escape sequence"]);

  // a key name is cut at forty characters for the row; a cut through an emoji leaves no half of it behind
  const key = `${"k".repeat(39)}\u{1F600}`;
  const log = callLog();
  const { result: e } = await consoleErrors(() => offline(() => ({ texts: [j({ [key]: 1 })] }), () => assertRejects(() => callModel({ ...call(log.db, "intake.brief_config_questions"), schema: IntakeBriefOutput }), InvalidOutputError)));
  assertEquals(e.shape, `1 top-level JSON value: object {${"k".repeat(39)}\ufffd}`);
  const logged = String(log.rows[0].error);
  assert(logged.endsWith(` | answer shape: ${e.shape}`), logged.slice(-120));
  // a string with half a surrogate pair cannot be encoded: this throws on one
  encodeURIComponent(logged);
});
