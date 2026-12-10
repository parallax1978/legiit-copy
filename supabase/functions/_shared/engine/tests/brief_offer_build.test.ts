/**
 * The writes that move an offer in and out of 'extracting', against a database kept in memory, and whole brief
 * builds run offline (the model client's transport is replaced in process, see brief_fixtures.ts): the claim a run
 * makes before it builds, the mark a dead build leaves and how it is cleared, the reason a failed build records, and
 * the writes a build makes while it runs so that a waiting run can tell it is alive.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { afterFailedSource, briefBeingBuilt, briefGate, type BriefGateFacts, BUILD_HEARTBEAT_MS, DEAD_BUILD_REASON, NO_SOURCE_HINT, plainBuildReason, REBUILD_HINT, recordedBuildError, SOURCE_READ_WAIT_MS, STALE_EXTRACTING_MS } from "../../brief_build.ts";
import { claimOfferForBuild, clearMarkIfUnchanged, leaveExtracting, releaseDeadBuild, runIntake, touchBuildMark } from "../../http.ts";
import { InvalidOutputError } from "../llm.ts";
import { CALL_1_TASK } from "../prompts/intake.v24.ts";
import { IntakeOutput } from "../schemas/brief.ts";
import { BRIEF, CLAIM, consoleErrors, FakeDb, HEAD, INTAKE, offline, type Reply, type Row, type Sent, sent, userText } from "./brief_fixtures.ts";

const OFFER_ID = "11111111-1111-4111-8111-111111111111";
const T0 = Date.parse("2026-12-10T12:00:00.000Z");
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const j = JSON.stringify;

const offerRow = (over: Row = {}): Row => ({ id: OFFER_ID, workspace_id: "ws-1", name: "DailyGreens", status: "draft", brief: {}, audience: null, price: null, guarantee: null, positioning: null, setup: {}, created_at: iso(T0 - 60 * MIN), updated_at: iso(T0 - 60 * MIN), ...over });
/** A database at time T0 holding one offer. */
function withOffer(over: Row = {}): FakeDb {
  const db = new FakeDb();
  db.clock = () => T0;
  return db.seed("offers", offerRow(over));
}
const offerOf = (db: FakeDb) => db.rows("offers")[0] as Row & { status: string; updated_at: string; brief: { unknowns?: unknown[]; product_name?: string } };

// ---------- the claim ----------

Deno.test("offer build: an offer is claimed for a build by one asker, while it is still as the asker saw it", async () => {
  // [the offer's status, how long ago it was written, the status the asker saw, claimed?, why]
  for (const [status, age, saw, want, why] of [
    ["draft", 60 * MIN, "draft", true, "at rest"],
    ["needs_review", 60 * MIN, "needs_review", true, "at rest, with questions open"],
    ["ready", 60 * MIN, "ready", true, "at rest"],
    ["draft", 0, "draft", true, "at rest, written a moment ago"],
    ["archived", 60 * MIN, "archived", false, "archived offers are not built"],
    ["extracting", 0, "extracting", false, "a build that just started"],
    ["extracting", MIN, "extracting", false, "a build that wrote a minute ago"],
    ["extracting", STALE_EXTRACTING_MS - 1000, "extracting", false, "inside the window a running build keeps"],
    ["extracting", STALE_EXTRACTING_MS + 1000, "extracting", true, "nothing wrote it for longer than a running build leaves it"],
    // the offer changed since the asker looked: never taken, whatever it is now
    ["ready", 0, "draft", false, "a build finished since the asker looked"],
    ["needs_review", 0, "draft", false, "a build finished with questions since the asker looked"],
    ["draft", 0, "extracting", false, "the mark the asker saw is gone"],
    ["extracting", 0, "draft", false, "someone else started a build since the asker looked"],
    ["extracting", 60 * MIN, "draft", false, "marked since the asker looked, even long ago by this clock"],
    ["archived", 60 * MIN, "draft", false, "archived since the asker looked"],
    ["draft", 60 * MIN, "", false, "no status seen"],
    ["draft", 60 * MIN, "something else", false, "a status nothing is claimed from"],
  ] as const) {
    const db = withOffer({ status, updated_at: iso(T0 - age) });
    assertEquals(await claimOfferForBuild(db.client, OFFER_ID, saw, T0), want, `${status}, ${age}ms, seen as ${saw}: ${why}`);
    assertEquals(offerOf(db).status, want ? "extracting" : status, why);
    // a claimed offer was written now: nobody else reads its mark as stale
    assertEquals(offerOf(db).updated_at, want ? iso(T0) : iso(T0 - age), why);
  }
  // an offer that is gone
  assertEquals(await claimOfferForBuild(new FakeDb().client, OFFER_ID, "draft", T0), false);

  // several ask at once (duplicate deliveries of one step, or several runs on one offer): one gets it
  for (const start of [{ status: "draft" }, { status: "ready" }, { status: "extracting", updated_at: iso(T0 - STALE_EXTRACTING_MS - MIN) }]) {
    const db = withOffer(start);
    const got = await Promise.all(Array.from({ length: 6 }, () => claimOfferForBuild(db.client, OFFER_ID, start.status, T0)));
    assertEquals(got.filter(Boolean).length, 1, j(start));
    assertEquals(offerOf(db).status, "extracting");
    // and nobody after them, while the claim is fresh: neither one who saw the offer before nor one who sees the mark
    assertEquals(await claimOfferForBuild(db.client, OFFER_ID, start.status, T0 + MIN), false);
    assertEquals(await claimOfferForBuild(db.client, OFFER_ID, "extracting", T0 + MIN), false);
  }

  // a write that fails is an error the caller sees, never a claim
  const broken = withOffer();
  broken.failWith = (op, table) => (op === "update" && table === "offers" ? "connection lost" : null);
  await assertRejects(() => claimOfferForBuild(broken.client, OFFER_ID, "draft", T0), Error, "offer claim failed: connection lost");
  assertEquals(offerOf(broken).status, "draft");
});

// ---------- the mark a dead build leaves ----------

Deno.test("offer build: an offer a dead build left marked is freed with the reason; a running build is never touched", async () => {
  const brief = { product_name: "DailyGreens", unknowns: ["refund rate", `Extraction error: an older reason. ${REBUILD_HINT}`] };
  const dead = withOffer({ status: "extracting", brief, updated_at: iso(T0 - STALE_EXTRACTING_MS - 1000) });
  assertEquals(await releaseDeadBuild(dead.client, OFFER_ID, T0), true);
  assertEquals(offerOf(dead).status, "draft");
  // the brief is kept, the reason replaces what an earlier build left, and the offer page can read it
  assertEquals(offerOf(dead).brief, { product_name: "DailyGreens", unknowns: ["refund rate", `Extraction error: ${DEAD_BUILD_REASON}. ${REBUILD_HINT}`] });
  assertEquals(plainBuildReason(recordedBuildError(offerOf(dead).brief)), DEAD_BUILD_REASON);
  // freed once: asking again changes nothing, and the offer can be claimed for a new build
  assertEquals(await releaseDeadBuild(dead.client, OFFER_ID, T0), false);
  assertEquals(await claimOfferForBuild(dead.client, OFFER_ID, "draft", T0), true);

  for (const [status, age, why] of [
    ["extracting", 0, "a build that just started"],
    ["extracting", MIN, "a build that wrote a minute ago"],
    ["extracting", STALE_EXTRACTING_MS - 1000, "inside the window"],
    ["draft", 60 * MIN, "not marked"],
    ["ready", 60 * MIN, "a finished build"],
    ["needs_review", 60 * MIN, "a finished build"],
    ["archived", 60 * MIN, "archived"],
  ] as const) {
    const db = withOffer({ status, brief, updated_at: iso(T0 - age) });
    const before = j(offerOf(db));
    assertEquals(await releaseDeadBuild(db.client, OFFER_ID, T0), false, why);
    assertEquals(j(offerOf(db)), before, why);
  }

  // never an exception: a database that fails leaves the offer as it was and says so
  const broken = withOffer({ status: "extracting", updated_at: iso(T0 - 10 * MIN) });
  broken.failWith = (op) => (op === "update" ? "connection lost" : null);
  const { lines, result } = await consoleErrors(() => releaseDeadBuild(broken.client, OFFER_ID, T0));
  assertEquals(result, false);
  assertEquals(lines.length, 1);
  assertEquals(await releaseDeadBuild(new FakeDb().client, OFFER_ID, T0), false);
});

// ---------- the mark a failed read takes off ----------

Deno.test("offer build: a failed read takes a dead mark off only while the offer is as the read last saw it", async () => {
  /**
   * What ingest-source does around a read that fails with no build asked for and nothing else being read: look at
   * the offer, write its mark when a submission may still be at work, read (here: whatever `during` does to the
   * offer meanwhile), then settle the status. Returns what the read decided.
   */
  async function failedRead(db: FakeDb, during: (db: FakeDb) => Promise<unknown> | void): Promise<string> {
    const before = offerOf(db);
    const startedAt = db.clock();
    const mark = { status: before.status, updatedAt: before.updated_at };
    let seenAt = mark.status === "extracting" ? mark.updatedAt : null;
    if (briefBeingBuilt(mark, 1, startedAt)) seenAt = await touchBuildMark(db.client, OFFER_ID);
    await during(db);
    const next = afterFailedSource({ runExtraction: false, otherDone: 0, otherBusy: 0, hasProductSentence: false, buildRunning: briefBeingBuilt(mark, 0, startedAt) });
    if (next === "reset") await clearMarkIfUnchanged(db.client, OFFER_ID, seenAt);
    return next;
  }
  /** A database whose clock moves a second with every statement, as writes to one row never share a time. */
  function ticking(over: Row): FakeDb {
    const db = withOffer(over);
    let now = T0;
    db.clock = () => (now += 1000);
    return db;
  }
  const dead = { status: "extracting", updated_at: iso(T0 - STALE_EXTRACTING_MS - MIN) };
  const longDead = { status: "extracting", updated_at: iso(T0 - SOURCE_READ_WAIT_MS - MIN) };

  // nothing touched the offer during the read: the mark something left behind when it died comes off
  for (const start of [dead, longDead]) {
    const db = ticking(start);
    assertEquals(await failedRead(db, () => {}), "reset");
    assertEquals(offerOf(db).status, "draft", j(start));
  }

  // a build started during the read, however it took the offer: its mark stays
  const during: [string, Row, (db: FakeDb) => Promise<unknown>][] = [
    ["a build asked for on the offer's page marks it again", dead, (db) => Promise.resolve(db.client.from("offers").update({ status: "extracting" }).eq("id", OFFER_ID))],
    ["a run claims the mark nobody wrote for ten minutes", longDead, async (db) => assertEquals(await claimOfferForBuild(db.client, OFFER_ID, "extracting", db.clock()), true)],
    ["a build already running writes its minute mark", dead, (db) => Promise.resolve(db.client.from("offers").update({ status: "extracting" }).eq("id", OFFER_ID).eq("status", "extracting"))],
    ["another read writes the mark", longDead, (db) => touchBuildMark(db.client, OFFER_ID)],
  ];
  for (const [name, start, act] of during) {
    const db = ticking(start);
    assertEquals(await failedRead(db, act), "reset", name);
    assertEquals(offerOf(db).status, "extracting", name);
  }

  // the offer was not marked when the read began: a mark that appears during the read is never this read's to take off
  for (const status of ["draft", "ready", "needs_review"]) {
    const db = ticking({ status });
    assertEquals(await failedRead(db, async (d) => assertEquals(await claimOfferForBuild(d.client, OFFER_ID, status, d.clock()), true)), "reset", status);
    assertEquals(offerOf(db).status, "extracting", status);
  }
  // and an offer at rest is not written at all
  const rest = ticking({ status: "ready" });
  await failedRead(rest, () => {});
  assertEquals(rest.writes, []);
  assertEquals(offerOf(rest).status, "ready");

  // the two writes by themselves
  const fresh = withOffer({ status: "extracting", updated_at: iso(T0 - MIN) });
  fresh.clock = () => T0 + 5000;
  assertEquals(await touchBuildMark(fresh.client, OFFER_ID), iso(T0 + 5000));
  assertEquals(offerOf(fresh).updated_at, iso(T0 + 5000));
  assertEquals(await clearMarkIfUnchanged(fresh.client, OFFER_ID, iso(T0 - MIN)), false, "the time before the last write");
  assertEquals(await clearMarkIfUnchanged(fresh.client, OFFER_ID, null), false);
  assertEquals(offerOf(fresh).status, "extracting");
  assertEquals(await clearMarkIfUnchanged(fresh.client, OFFER_ID, iso(T0 + 5000)), true);
  assertEquals(offerOf(fresh).status, "draft");
  assertEquals(await clearMarkIfUnchanged(fresh.client, OFFER_ID, iso(T0 + 5000)), false, "taken off once");
  for (const status of ["draft", "ready", "needs_review", "archived"]) {
    const db = withOffer({ status });
    assertEquals(await touchBuildMark(db.client, OFFER_ID), null, status);
    assertEquals(await clearMarkIfUnchanged(db.client, OFFER_ID, offerOf(db).updated_at), false, status);
    assertEquals(offerOf(db).status, status);
  }
  assertEquals(await touchBuildMark(new FakeDb().client, OFFER_ID), null);

  // never an exception: a database that fails leaves the offer as it was and says so
  const broken = withOffer({ status: "extracting", updated_at: iso(T0 - 20 * MIN) });
  broken.failWith = (op) => (op === "update" ? "connection lost" : null);
  const touched = await consoleErrors(() => touchBuildMark(broken.client, OFFER_ID));
  assertEquals([touched.result, touched.lines.length], [null, 1]);
  const cleared = await consoleErrors(() => clearMarkIfUnchanged(broken.client, OFFER_ID, iso(T0 - 20 * MIN)));
  assertEquals([cleared.result, cleared.lines.length], [false, 1]);
  assertEquals(offerOf(broken).status, "extracting");
});

// ---------- the reason a failed build records ----------

Deno.test("offer build: a failed build leaves the offer off 'extracting' with its reason and what to do next", async () => {
  // nothing came back: the brief stays as it was, the reason replaces an older one, the offer is a draft again
  const prior = { product_name: "DailyGreens", unknowns: ["refund rate", `Extraction error: older. ${REBUILD_HINT}`] };
  const none = withOffer({ status: "extracting", brief: prior });
  await leaveExtracting(none.client, OFFER_ID, null, new Error("Request timed out."));
  assertEquals(offerOf(none).status, "draft");
  assertEquals(offerOf(none).brief, { product_name: "DailyGreens", unknowns: ["refund rate", `Extraction error: Request timed out. ${REBUILD_HINT}`] });
  assertEquals(plainBuildReason(recordedBuildError(offerOf(none).brief)), "it took too long");

  // nothing to build from: the hint says what would help
  const empty = withOffer({ status: "extracting", brief: null });
  await leaveExtracting(empty.client, OFFER_ID, null, new Error("the source could not be read and no other source has been read"), NO_SOURCE_HINT);
  assertEquals(offerOf(empty).status, "draft");
  assertEquals(offerOf(empty).brief, { unknowns: [`Extraction error: the source could not be read and no other source has been read. ${NO_SOURCE_HINT}`] });
  assertEquals(plainBuildReason(recordedBuildError(offerOf(empty).brief)), "none of its sources could be read");

  // a brief came back and the writes after it failed: the brief is kept for review with the reason on it
  const partial = withOffer({ status: "extracting", brief: prior });
  await leaveExtracting(partial.client, OFFER_ID, IntakeOutput.parse(INTAKE), new Error("offer_config upsert failed: connection lost"));
  assertEquals(offerOf(partial).status, "needs_review");
  assertEquals(offerOf(partial).brief.product_name, "DailyGreens");
  assertEquals(offerOf(partial).brief.unknowns, ["refund rate", "Extraction error: offer_config upsert failed: connection lost"]);

  // never an exception, whatever the database does
  const broken = withOffer({ status: "extracting" });
  broken.failWith = () => "connection lost";
  await leaveExtracting(broken.client, OFFER_ID, null, new Error("x"));
});

// ---------- whole builds, offline ----------

/** The offer with one source that was read, as a run finds it before the first build. */
function unbuilt(): FakeDb {
  const db = new FakeDb();
  db.seed("offers", offerRow());
  db.seed("offer_sources", { id: "source-1", offer_id: OFFER_ID, kind: "text", url: null, title: "Typed description", extracted_text: "DailyGreens is a once-a-day greens powder. $79 a month, cancel any time. 90-day money back.", extraction_status: "done", created_at: iso(Date.now() - 60 * MIN) });
  return db;
}
/** What a run reads about the offer before a step that needs the brief, taken from the rows as they stand now. */
const gateFacts = (db: FakeDb, buildsStarted: number): BriefGateFacts => ({
  offer: { status: offerOf(db).status, updatedAt: offerOf(db).updated_at, video: false },
  busySources: 0,
  doneSources: db.rows("offer_sources").filter((r) => r.extraction_status === "done").length,
  newestSourceAt: String(db.rows("offer_sources")[0].created_at),
  hasConfig: db.rows("offer_config").length > 0,
  buildsStarted,
  now: Date.now(),
});
const isLedger = (s: Sent) => userText(s).includes("Call 2 of 2");

/** Records the timers a build sets to write its offer, so a test can fire one and see that each is cleared. */
function watchBeats() {
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const beats: { id: unknown; tick: () => void; cleared: boolean }[] = [];
  globalThis.setInterval = ((fn: () => void, delay?: number) => {
    const id = realSet(fn, delay);
    if (delay === BUILD_HEARTBEAT_MS) beats.push({ id, tick: fn, cleared: false });
    return id;
  }) as typeof setInterval;
  globalThis.clearInterval = ((id?: unknown) => {
    for (const b of beats) if (b.id === id) b.cleared = true;
    realClear(id as Parameters<typeof clearInterval>[0]);
  }) as typeof clearInterval;
  return {
    beats,
    restore: () => {
      globalThis.setInterval = realSet;
      globalThis.clearInterval = realClear;
    },
  };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
// the model client is built once and kept for every test, so the per-test timer and resource checks are left off;
// the build's own timer is checked by hand in each test below
const opts = { sanitizeOps: false, sanitizeResources: false };

Deno.test("offer build: a build whose first answer has the wrong shape still finishes, and leaves what a waiting run looks for", opts, async () => {
  const db = unbuilt();
  db.seed("prompt_versions", { id: "published-23", step: "intake", version: 23, template: "THE PUBLISHED SYSTEM TEXT", model: null, effort: null, max_tokens: null, active: true });
  const watch = watchBeats();
  let briefCalls = 0;
  let markedDuringBuild: string | null = null;
  const reply = (s: Sent): Reply => {
    if (isLedger(s)) return { texts: [j({ claims: [CLAIM] })] };
    briefCalls += 1;
    if (briefCalls === 1) {
      // a minute into the build: the offer is still marked, and the build's timer writes it
      markedDuringBuild = offerOf(db).status;
      watch.beats[0]?.tick();
      return { texts: [j({ brief: BRIEF, claims: [] })] };
    }
    return { texts: [j(HEAD)] };
  };
  try {
    const { result } = await consoleErrors(() => offline(reply, () => runIntake(db.client, OFFER_ID)));
    assertEquals(result.status, "ready");
    assertEquals(result.claims, 1);
    assertEquals(result.questions.length, 1);
  } finally {
    watch.restore();
  }

  // what the build wrote: the brief, the ledger row, the question, and the config row a waiting run keys on
  assertEquals(offerOf(db).status, "ready");
  assertEquals(offerOf(db).brief.product_name, "DailyGreens");
  assertEquals(db.rows("offer_claims").map((c) => c.claim_text), ["75 ingredients per serving"]);
  assertEquals(db.rows("offer_questions").length, 1);
  assertEquals(db.rows("offer_config").map((c) => [c.offer_id, c.vertical]), [[OFFER_ID, "supplements"]]);
  assertEquals(briefGate(gateFacts(db, 1)), "run");

  // the calls: the first answer on its row with what it held, then the rerun and the ledger
  const calls = db.rows("llm_calls");
  assertEquals(calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry_shape", "intake.ledger"]);
  assertStringIncludes(String(calls[0].error), " | answer shape: 1 top-level JSON value: object {brief, claims}");
  assertEquals([calls[1].error, calls[2].error], [null, null]);
  // the published row's system text with this code's message: the new task line is sent before version 24 is published
  assertEquals(sent[0].body.system.map((b) => b.text).join(""), "THE PUBLISHED SYSTEM TEXT");
  assertStringIncludes(userText(sent[0]), `Call 1 of 2 for the offer labeled "DailyGreens"${CALL_1_TASK}`);
  assert(!userText(sent[0]).includes("return claims"));
  assertEquals(calls.map((c) => c.prompt_version_id), ["published-23", "published-23", "published-23"]);

  // the build's timer: set once, cleared when the build ended, and its write only ever lands on a marked offer
  assertEquals(markedDuringBuild, "extracting");
  assertEquals(watch.beats.length, 1);
  assert(watch.beats[0].cleared, "the timer is cleared when the build ends");
  assertEquals(db.writes.filter((w) => w === "update offers").length, 4, "the mark, one timer write, the brief, the status");
  const before = j(offerOf(db));
  watch.beats[0].tick(); // a write that was already on its way when the build finished
  await settle();
  assertEquals(j(offerOf(db)), before, "a late timer write never marks a finished offer again");
});

Deno.test("offer build: a build that never gets a usable answer fails with its reason on the offer, and the run's count stops it", opts, async () => {
  const db = unbuilt();
  const watch = watchBeats();
  let error: InvalidOutputError;
  let lines: string[];
  try {
    ({ lines, result: error } = await consoleErrors(() => offline(() => ({ texts: [j({ brief: BRIEF })] }), () => assertRejects(() => runIntake(db.client, OFFER_ID), InvalidOutputError))));
  } finally {
    watch.restore();
  }
  assert(error.issues.some((i) => i.startsWith("config: ")));

  // three tries at the brief (the answer, and two reruns with its problems named), no ledger call
  assertEquals(db.rows("llm_calls").map((c) => c.purpose), ["intake.brief_config_questions", "intake.brief_config_questions.retry_shape", "intake.brief_config_questions.retry_shape_2"]);
  for (const c of db.rows("llm_calls")) assertStringIncludes(String(c.error), " | answer shape: 1 top-level JSON value: object {brief}");
  assertEquals(lines.filter((l) => l.startsWith("llm wrong-shape answer")).length, 3);
  for (const s of sent.slice(1)) assertStringIncludes(userText(s), "<retry>");

  // the offer is off 'extracting' with the reason and the way forward; nothing else was written
  assertEquals(offerOf(db).status, "draft");
  const unknowns = offerOf(db).brief.unknowns as string[];
  assertEquals(unknowns.length, 1);
  assert(unknowns[0].startsWith("Extraction error: structured output failed validation: "), unknowns[0]);
  assert(unknowns[0].endsWith(` ${REBUILD_HINT}`), unknowns[0]);
  assert(!unknowns[0].includes("answer shape"), "the shape stays in the log");
  assertEquals([db.rows("offer_config").length, db.rows("offer_claims").length, db.rows("offer_questions").length], [0, 0, 0]);
  assert(watch.beats.length === 1 && watch.beats[0].cleared, "the timer is cleared when the build fails");

  // what a waiting run does next: builds once more, then stops with the cause in plain words
  assertEquals([briefGate(gateFacts(db, 0)), briefGate(gateFacts(db, 1)), briefGate(gateFacts(db, 2))], ["build", "build", "fail"]);
  assertEquals(plainBuildReason(recordedBuildError(offerOf(db).brief)), "the answer came back in the wrong shape");
});
