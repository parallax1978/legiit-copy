/**
 * The brief build decisions as tables: whether an offer's brief is being built, what a run does before a step that
 * reads the brief (run-step), what ingest-source does after a source that could not be read, how a run's builds are
 * counted from its step rows, and the words a failed build is reported in. Pure functions, no database.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  afterFailedSource,
  BRIEF_BUILD_STEP,
  BUILD_HEARTBEAT_MS,
  briefBeingBuilt,
  briefBuildFailedMessage,
  briefGate,
  type BriefGateDecision,
  type BriefGateFacts,
  buildingBriefMessage,
  buildMarkers,
  DEAD_BUILD_REASON,
  EXTRACTION_ERROR_PREFIX,
  extractionErrorEntry,
  type FailedSourceNext,
  MAX_BRIEF_BUILDS_PER_RUN,
  NO_SOURCE_HINT,
  plainBuildReason,
  REBUILD_HINT,
  recordedBuildError,
  SOURCE_READ_WAIT_MS,
  SOURCE_SETTLE_MS,
  STALE_EXTRACTING_MS,
  WAITING_FOR_BRIEF_MESSAGE,
  WAITING_FOR_SOURCES_MESSAGE,
  withExtractionError,
} from "../../brief_build.ts";

const NOW = Date.parse("2026-12-10T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const MIN = 60_000;

Deno.test("brief build: an offer is being built while it is marked extracting and was written lately", () => {
  for (const [status, age, busy, want, why] of [
    ["extracting", 0, 0, true, "just marked"],
    ["extracting", STALE_EXTRACTING_MS, 0, true, "at the edge of the window"],
    ["extracting", STALE_EXTRACTING_MS + 1, 0, false, "nobody wrote it for longer than a running build would leave it"],
    ["extracting", STALE_EXTRACTING_MS + 1, 1, true, "sources still wait their turn: the longer window applies"],
    ["extracting", SOURCE_READ_WAIT_MS, 3, true, "at the edge of the longer window"],
    ["extracting", SOURCE_READ_WAIT_MS + 1, 3, false, "the longer window ends too: a stuck source never holds a run forever"],
    ["extracting", -30_000, 0, true, "a clock a little ahead of ours"],
    ["draft", 0, 0, false, "not marked"],
    ["draft", 0, 2, false, "sources being read without the mark are not a build"],
    ["needs_review", 0, 0, false, "a finished build"],
    ["ready", 0, 0, false, "a finished build"],
    ["archived", 0, 0, false, "archived"],
  ] as const) {
    assertEquals(briefBeingBuilt({ status, updatedAt: ago(age) }, busy, NOW), want, `${status}, ${age}ms old, ${busy} busy: ${why}`);
  }
  // a missing or unreadable write time never counts as a running build, so nothing waits on it
  assertEquals(briefBeingBuilt({ status: "extracting", updatedAt: null }, 5, NOW), false);
  assertEquals(briefBeingBuilt({ status: "extracting", updatedAt: "not a date" }, 5, NOW), false);
  // a running build writes the offer several times inside the window, so one late write does not make it look dead
  assert(BUILD_HEARTBEAT_MS * 3 <= STALE_EXTRACTING_MS);
  assert(SOURCE_READ_WAIT_MS > STALE_EXTRACTING_MS);
});

/** An offer whose build never finished: one source read, added long ago, no config row, nothing started by this run. */
const facts = (over: Partial<BriefGateFacts> = {}, offer: Partial<NonNullable<BriefGateFacts["offer"]>> = {}): BriefGateFacts => ({
  offer: { status: "draft", updatedAt: ago(60 * MIN), video: false, ...offer },
  busySources: 0,
  doneSources: 1,
  newestSourceAt: ago(60 * MIN),
  hasConfig: false,
  buildsStarted: 0,
  now: NOW,
  ...over,
});

Deno.test("brief build: what a run does before a step that reads the brief, row by row", () => {
  const rows: [string, BriefGateFacts, BriefGateDecision][] = [
    // the offer row is gone: the step itself reports it
    ["offer gone", facts({ offer: null }), "run"],
    ["offer gone, whatever else is true", facts({ offer: null, doneSources: 4, buildsStarted: 9 }), "run"],

    // a build is running: wait, whatever the rest says
    ["being built", facts({}, { status: "extracting", updatedAt: ago(30_000) }), "wait"],
    ["being built, with a config row from an earlier build (a rebuild)", facts({ hasConfig: true }, { status: "extracting", updatedAt: ago(30_000) }), "wait"],
    ["being built, sources still to read", facts({ busySources: 2, doneSources: 0 }, { status: "extracting", updatedAt: ago(8 * MIN) }), "wait"],
    ["being built, this run's builds already used", facts({ buildsStarted: MAX_BRIEF_BUILDS_PER_RUN }, { status: "extracting", updatedAt: ago(30_000) }), "wait"],
    ["being built, no source read yet", facts({ doneSources: 0, newestSourceAt: null }, { status: "extracting", updatedAt: ago(30_000) }), "wait"],
    ["being built, a video topic", facts({}, { status: "extracting", updatedAt: ago(30_000), video: true }), "wait"],

    // nothing to build, or not ours to build
    ["archived", facts({}, { status: "archived" }), "run"],
    ["a video topic has no brief", facts({}, { video: true }), "run"],
    ["a video topic, even with sources read and no config", facts({ doneSources: 3 }, { video: true, status: "ready" }), "run"],
    ["a build finished before", facts({ hasConfig: true }), "run"],
    ["a build finished before, status ready", facts({ hasConfig: true }, { status: "ready" }), "run"],
    ["a build finished before, a source added a moment ago", facts({ hasConfig: true, newestSourceAt: ago(5_000) }), "run"],
    ["a build finished before, the mark left behind by a dead rebuild", facts({ hasConfig: true }, { status: "extracting", updatedAt: ago(30 * MIN) }), "run"],

    // a submission that may still be reading its sources starts the build itself
    ["a source added a moment ago", facts({ newestSourceAt: ago(5_000) }), "settle"],
    ["a source added a moment ago and still being read", facts({ newestSourceAt: ago(5_000), busySources: 1, doneSources: 0 }), "settle"],
    ["a source added at the edge of the settle window", facts({ newestSourceAt: ago(SOURCE_SETTLE_MS) }), "settle"],
    ["a source added a moment ago, this run's builds already used", facts({ newestSourceAt: ago(5_000), buildsStarted: MAX_BRIEF_BUILDS_PER_RUN }), "settle"],
    // while a source is still waiting its turn the submission is still reading, for up to ten minutes
    ["a source still being read, the newest added five minutes ago", facts({ newestSourceAt: ago(5 * MIN), busySources: 1 }), "settle"],
    ["a source still being read, none read yet", facts({ newestSourceAt: ago(5 * MIN), busySources: 2, doneSources: 0 }), "settle"],
    ["a source still being read, at the edge of the longer window", facts({ newestSourceAt: ago(SOURCE_READ_WAIT_MS), busySources: 1 }), "settle"],
    ["a source that never finished reading no longer holds the run", facts({ newestSourceAt: ago(SOURCE_READ_WAIT_MS + 1), busySources: 1 }), "build"],
    ["a source that never finished reading, and none was read", facts({ newestSourceAt: ago(SOURCE_READ_WAIT_MS + 1), busySources: 1, doneSources: 0 }), "run"],
    ["every source read, the newest added five minutes ago", facts({ newestSourceAt: ago(5 * MIN) }), "build"],
    // the database's clock a little ahead of this worker's is still "just added"; a time far ahead holds nothing
    ["a source dated half a minute ahead", facts({ newestSourceAt: ago(-30_000) }), "settle"],
    ["a source dated at the edge of the allowance ahead", facts({ newestSourceAt: ago(-SOURCE_SETTLE_MS) }), "settle"],
    ["a source dated an hour ahead", facts({ newestSourceAt: ago(-60 * MIN) }), "build"],
    ["a source dated an hour ahead and still being read", facts({ newestSourceAt: ago(-60 * MIN), busySources: 1 }), "build"],
    ["a source dated an hour ahead, none read", facts({ newestSourceAt: ago(-60 * MIN), busySources: 1, doneSources: 0 }), "run"],

    // an offer with nothing read runs exactly as before
    ["no sources at all (a brief typed by hand)", facts({ doneSources: 0, newestSourceAt: null }), "run"],
    ["only failed sources", facts({ doneSources: 0 }), "run"],
    ["only sources still waiting, with no build marked", facts({ doneSources: 0, busySources: 2 }), "run"],
    ["no sources, whatever this run started", facts({ doneSources: 0, newestSourceAt: null, buildsStarted: 5 }), "run"],

    // sources were read and no build ever finished: this run starts it, twice at most
    ["never built", facts(), "build"],
    ["never built, just past the settle window", facts({ newestSourceAt: ago(SOURCE_SETTLE_MS + 1) }), "build"],
    ["never built, status needs_review without a config row", facts({}, { status: "needs_review" }), "build"],
    ["never built, status ready without a config row", facts({}, { status: "ready" }), "build"],
    ["never built, other sources still waiting to be read", facts({ busySources: 1 }), "build"],
    ["never built, the source's time is unreadable", facts({ newestSourceAt: "not a date" }), "build"],
    ["never built, the source's time is missing", facts({ newestSourceAt: null }), "build"],
    ["the mark left behind by a dead build", facts({}, { status: "extracting", updatedAt: ago(STALE_EXTRACTING_MS + 1) }), "build"],
    ["the mark left behind with sources that never finished reading", facts({ busySources: 1 }, { status: "extracting", updatedAt: ago(SOURCE_READ_WAIT_MS + 1) }), "build"],
    ["the mark with an unreadable write time", facts({}, { status: "extracting", updatedAt: null }), "build"],
    ["one build started and failed", facts({ buildsStarted: 1 }), "build"],
    ["one build started, its mark gone stale", facts({ buildsStarted: 1 }, { status: "extracting", updatedAt: ago(5 * MIN) }), "build"],

    // the bound: after the second build the run stops
    ["two builds started and the brief is still not there", facts({ buildsStarted: MAX_BRIEF_BUILDS_PER_RUN }), "fail"],
    ["two builds started, the second died with its mark left", facts({ buildsStarted: 2 }, { status: "extracting", updatedAt: ago(5 * MIN) }), "fail"],
    ["more than the allowance, however it came about", facts({ buildsStarted: 7 }), "fail"],
  ];
  for (const [name, f, want] of rows) assertEquals(briefGate(f), want, name);
  assertEquals(MAX_BRIEF_BUILDS_PER_RUN, 2);
});

Deno.test("brief build: a run's waits end by themselves, and the builds it starts are bounded", () => {
  // a run that looks every 20 seconds at an offer whose every build dies: it starts two builds, then stops
  const WAIT = 20_000;
  let now = NOW;
  let offer = { status: "draft", updatedAt: new Date(now - 60 * MIN).toISOString(), video: false };
  let started = 0;
  const seen: BriefGateDecision[] = [];
  for (let look = 0; look < 500; look++) {
    const d = briefGate({ offer, busySources: 0, doneSources: 1, newestSourceAt: new Date(NOW - 60 * MIN).toISOString(), hasConfig: false, buildsStarted: started, now });
    if (seen[seen.length - 1] !== d) seen.push(d);
    if (d === "fail" || d === "run") break;
    if (d === "build") {
      started++;
      // the build marks the offer and its worker dies at once: nothing writes the offer again
      offer = { ...offer, status: "extracting", updatedAt: new Date(now).toISOString() };
    }
    now += WAIT;
  }
  assertEquals(seen, ["build", "wait", "build", "wait", "fail"]);
  assertEquals(started, MAX_BRIEF_BUILDS_PER_RUN);
  // each dead build is waited on for the stale window and no longer
  assert(now - NOW <= 2 * (STALE_EXTRACTING_MS + 2 * WAIT), `the run stopped after ${(now - NOW) / 1000}s`);

  // a source that stays "processing" forever with the offer marked: the wait ends at the longer window
  let t = NOW;
  const stuck = { status: "extracting", updatedAt: new Date(NOW).toISOString(), video: false };
  let last: BriefGateDecision = "wait";
  while (t - NOW < 60 * MIN) {
    last = briefGate({ offer: stuck, busySources: 1, doneSources: 0, newestSourceAt: new Date(NOW).toISOString(), hasConfig: false, buildsStarted: 0, now: t });
    if (last !== "wait") break;
    t += WAIT;
  }
  assertEquals(last, "run");
  assert(t - NOW > SOURCE_READ_WAIT_MS && t - NOW <= SOURCE_READ_WAIT_MS + WAIT);

  // sources just added and never marked: the settle wait ends when the newest one ages, then the run builds
  let s = NOW;
  let after: BriefGateDecision = "settle";
  while (s - NOW < 60 * MIN) {
    after = briefGate({ offer: { status: "draft", updatedAt: new Date(NOW).toISOString(), video: false }, busySources: 0, doneSources: 1, newestSourceAt: new Date(NOW).toISOString(), hasConfig: false, buildsStarted: 0, now: s });
    if (after !== "settle") break;
    s += WAIT;
  }
  assertEquals(after, "build");
  assert(s - NOW > SOURCE_SETTLE_MS && s - NOW <= SOURCE_SETTLE_MS + WAIT);

  // a source that stays unread and an offer nobody marked: the wait ends at the longer window, then the run builds
  // from what was read
  let u = NOW;
  let unread: BriefGateDecision = "settle";
  while (u - NOW < 60 * MIN) {
    unread = briefGate({ offer: { status: "draft", updatedAt: new Date(NOW).toISOString(), video: false }, busySources: 1, doneSources: 1, newestSourceAt: new Date(NOW).toISOString(), hasConfig: false, buildsStarted: 0, now: u });
    if (unread !== "settle") break;
    u += WAIT;
  }
  assertEquals(unread, "build");
  assert(u - NOW > SOURCE_READ_WAIT_MS && u - NOW <= SOURCE_READ_WAIT_MS + WAIT);

  // whatever time a source row carries, the settle wait is over within the allowance plus the longest window
  for (const ahead of [0, 1_000, 30_000, SOURCE_SETTLE_MS, SOURCE_SETTLE_MS + 1, 60 * MIN, 365 * 24 * 60 * MIN]) {
    for (const busySources of [0, 1]) {
      let w = NOW;
      let d: BriefGateDecision = "settle";
      while (w - NOW < 60 * MIN) {
        d = briefGate({ offer: { status: "draft", updatedAt: new Date(NOW).toISOString(), video: false }, busySources, doneSources: 1, newestSourceAt: new Date(NOW + ahead).toISOString(), hasConfig: false, buildsStarted: 0, now: w });
        if (d !== "settle") break;
        w += WAIT;
      }
      assertEquals(d, "build", `a source dated ${ahead}ms ahead, ${busySources} still being read`);
      assert(w - NOW <= SOURCE_SETTLE_MS + SOURCE_READ_WAIT_MS + WAIT, `a source dated ${ahead}ms ahead held the run ${(w - NOW) / 1000}s`);
    }
  }
});

Deno.test("brief build: a run's builds are counted from its step rows, per start of the run", () => {
  const row = (step: string, attempt: number, minutesAgo: number, error: string | null = null) => ({ step, attempt, error, created_at: ago(minutesAgo * MIN) });

  // no rows: nothing started, the first build takes attempt 1
  assertEquals(buildMarkers([], null), { started: 0, nextAttempt: 1, lastError: null });
  // rows of the pipeline's own steps are not builds
  assertEquals(buildMarkers([row("argument", 1, 9), row("research", 3, 8, "boom")], null), { started: 0, nextAttempt: 1, lastError: null });

  // a first start: every build row counts
  const first = [row("research", 1, 30), row(BRIEF_BUILD_STEP, 1, 20, "structured output failed validation: brief: expected object"), row(BRIEF_BUILD_STEP, 2, 10, null)];
  assertEquals(buildMarkers(first, null), { started: 2, nextAttempt: 3, lastError: "structured output failed validation: brief: expected object" });
  // the newest recorded error wins, blank ones are passed over
  assertEquals(buildMarkers([row(BRIEF_BUILD_STEP, 1, 20, "first"), row(BRIEF_BUILD_STEP, 2, 10, "second"), row(BRIEF_BUILD_STEP, 3, 5, "  ")], null).lastError, "second");

  // Retry stamps requeued_at: builds before it no longer count, and their attempt numbers are never reused
  const retried = buildMarkers(first, ago(5 * MIN));
  assertEquals(retried, { started: 0, nextAttempt: 3, lastError: null });
  const second = [...first, row(BRIEF_BUILD_STEP, 3, 4, "request timed out")];
  assertEquals(buildMarkers(second, ago(5 * MIN)), { started: 1, nextAttempt: 4, lastError: "request timed out" });
  // a row written at the very moment of the Retry belongs to the start before it
  assertEquals(buildMarkers([row(BRIEF_BUILD_STEP, 1, 5)], ago(5 * MIN)).started, 0);
  // an unreadable requeue time counts every row, so the bound can only come sooner
  assertEquals(buildMarkers(first, "not a date").started, 2);
  // rows out of attempt order still give the next free attempt
  assertEquals(buildMarkers([row(BRIEF_BUILD_STEP, 4, 3), row(BRIEF_BUILD_STEP, 2, 9)], null).nextAttempt, 5);

  // the count feeds the gate: two rows since the start stop the run, a Retry lets it build again
  const gate = (started: number) => briefGate(facts({ buildsStarted: started }));
  assertEquals(gate(buildMarkers(first, null).started), "fail");
  assertEquals(gate(buildMarkers(first, ago(5 * MIN)).started), "build");
  assertEquals(gate(buildMarkers(second, ago(5 * MIN)).started), "build");
  assertEquals(gate(buildMarkers([...second, row(BRIEF_BUILD_STEP, 4, 2)], ago(5 * MIN)).started), "fail");
});

Deno.test("brief build: what ingest-source does after a source that could not be read", () => {
  type F = Parameters<typeof afterFailedSource>[0];
  const f = (over: Partial<F>): F => ({ runExtraction: false, otherDone: 0, otherBusy: 0, hasProductSentence: false, buildRunning: false, ...over });
  const rows: [string, F, FailedSourceNext][] = [
    // the build was asked for and there is something to build from
    ["last source failed, another was read", f({ runExtraction: true, otherDone: 1 }), "build"],
    ["last source failed, several were read", f({ runExtraction: true, otherDone: 4 }), "build"],
    ["the only source failed, the setup answers say what the product is", f({ runExtraction: true, hasProductSentence: true }), "build"],
    ["last source failed, both another source and a product sentence", f({ runExtraction: true, otherDone: 2, hasProductSentence: true }), "build"],
    ["last source failed, another was read while one more is still being read", f({ runExtraction: true, otherDone: 1, otherBusy: 1 }), "build"],
    // the caller marks the offer before it asks, so the mark being fresh says nothing here
    ["last source failed, another was read, the offer marked a moment ago", f({ runExtraction: true, otherDone: 1, buildRunning: true }), "build"],

    // the build was asked for and there is nothing to build from
    ["the only source failed, nothing else", f({ runExtraction: true }), "leave"],
    ["the only source failed, the offer marked a moment ago by whoever asked", f({ runExtraction: true, buildRunning: true }), "leave"],
    // another source still marked as waiting or being read does not hold the answer back: no other read starts the
    // build or takes the offer off its mark, and a read that died stays marked as being read
    ["the last source failed, nothing read, another source still marked as being read", f({ runExtraction: true, otherBusy: 1 }), "leave"],
    ["the last source failed, nothing read, others still marked, the offer marked a moment ago", f({ runExtraction: true, otherBusy: 3, buildRunning: true }), "leave"],

    // no build was asked for after this source: whoever sent it starts the build
    ["one of several failed, others read", f({ otherDone: 2 }), "reset"],
    ["one of several failed, a product sentence", f({ hasProductSentence: true }), "reset"],
    ["one of several failed, nothing else", f({}), "reset"],
    ["one of several failed, others still being read", f({ otherDone: 1, otherBusy: 2, hasProductSentence: true }), "keep"],

    // no build was asked for and a build is running (started before this source was added): its mark is left alone
    ["a source added while the brief is being built", f({ otherDone: 2, buildRunning: true }), "keep"],
    ["a source added while the brief is being built, nothing else read", f({ buildRunning: true }), "keep"],
    ["a source added while the brief is being built, others still being read", f({ otherBusy: 1, buildRunning: true }), "keep"],
  ];
  for (const [name, facts, want] of rows) assertEquals(afterFailedSource(facts), want, name);
  for (const otherDone of [0, 1, 3]) {
    for (const otherBusy of [0, 2]) {
      for (const hasProductSentence of [false, true]) {
        for (const buildRunning of [false, true]) {
          // a build is started only when the caller asked for one: a caller that starts the build itself never gets a second
          assert(afterFailedSource({ runExtraction: false, otherDone, otherBusy, hasProductSentence, buildRunning }) !== "build");
          // and a read that was not asked to build never takes the mark off an offer whose brief is being built
          if (buildRunning) assertEquals(afterFailedSource({ runExtraction: false, otherDone, otherBusy, hasProductSentence, buildRunning }), "keep");
          // a caller that asked for the build always gets an answer about it: the build when there is something to
          // build from, the offer off its mark when there is not, whatever its other sources are doing
          assertEquals(afterFailedSource({ runExtraction: true, otherDone, otherBusy, hasProductSentence, buildRunning }), otherDone > 0 || hasProductSentence ? "build" : "leave");
        }
      }
    }
  }
});

Deno.test("brief build: the reason a failed build records, and reading it back", () => {
  assertEquals(extractionErrorEntry("request timed out"), "Extraction error: request timed out");
  assertEquals(extractionErrorEntry("request timed out.", REBUILD_HINT), `Extraction error: request timed out. ${REBUILD_HINT}`);
  assertEquals(extractionErrorEntry("  no source could be read...  \n", NO_SOURCE_HINT), `Extraction error: no source could be read. ${NO_SOURCE_HINT}`);
  assert(extractionErrorEntry("x", REBUILD_HINT).startsWith(EXTRACTION_ERROR_PREFIX));

  assertEquals(recordedBuildError({ unknowns: ["refund rate", "Extraction error: first. Use Build the brief or Re-run extraction to try again.", "Extraction error: second"] }), "second");
  assertEquals(recordedBuildError({ unknowns: [extractionErrorEntry("request timed out", REBUILD_HINT)] }), `request timed out. ${REBUILD_HINT}`);
  assertEquals(recordedBuildError({ unknowns: ["refund rate", "what the bonus is worth"] }), null);
  assertEquals(recordedBuildError({ unknowns: ["Extraction error:   "] }), null);
  assertEquals(recordedBuildError({ unknowns: [42, null, { a: 1 }] }), null);
  for (const odd of [null, undefined, "text", 7, [], {}, { unknowns: "Extraction error: not a list" }, { unknowns: null }]) assertEquals(recordedBuildError(odd), null);

  // recording a reason keeps the brief as it was, replaces what an earlier build left, and is read back as the newest
  const typed = { product_name: "DailyGreens", one_line: "A greens powder", unknowns: ["refund rate", "Extraction error: an older one. Use Build the brief or Re-run extraction to try again.", 42] };
  const entry = extractionErrorEntry(DEAD_BUILD_REASON, REBUILD_HINT);
  const after = withExtractionError(typed, entry);
  assertEquals(after, { product_name: "DailyGreens", one_line: "A greens powder", unknowns: ["refund rate", entry] });
  assertEquals(typed.unknowns.length, 3, "the brief passed in is not changed");
  assertEquals(recordedBuildError(after), `${DEAD_BUILD_REASON}. ${REBUILD_HINT}`);
  assertEquals(plainBuildReason(recordedBuildError(after)), DEAD_BUILD_REASON);
  // a brief that is missing, empty or not an object becomes one that holds the reason and nothing else
  for (const none of [null, undefined, "text", 7, [], {}]) assertEquals(withExtractionError(none, entry), { unknowns: [entry] });
  assertEquals(withExtractionError({ unknowns: "not a list", terms: "cancel any time" }, entry), { unknowns: [entry], terms: "cancel any time" });
});

/** What may never reach the run's page: field paths, API words, counts of anything the model used. */
const NOT_FOR_USERS = /token|schema|json|valid|\bapi\b|\b4\d\d\b|\b5\d\d\b|request|stack|undefined|null|[{}[\]<>_]|\$\d/i;

Deno.test("brief build: a recorded reason is reported in plain words", () => {
  for (const [recorded, want] of [
    ["structured output failed validation: brief: Invalid input: expected object, received undefined | answer shape: 2 top-level JSON values", "the answer came back in the wrong shape"],
    ["(root): the answer held no JSON object", "the answer came back in the wrong shape"],
    ["structured output was cut off at max_tokens", "the answer ran past the length budget"],
    ["Request timed out.", "it took too long"],
    ["Connection timeout after 240000ms", "it took too long"],
    ['429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your rate limit"}}', "the writing service was busy"],
    ['529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', "the writing service was busy"],
    ["the model refused: stop_reason refusal", "the model declined to write from these sources"],
    ["the worker was shut down before the build finished", "the build stopped before it finished"],
    ["the source could not be read and no other source has been read. Add a source that can be read, or paste the page's text, then build the brief.", "none of its sources could be read"],
    ["extraction needs at least one ingested source or a product sentence", "none of its sources could be read"],
    ["no text could be extracted from the PDF", "none of its sources could be read"],
    ['500 {"type":"error","error":{"type":"api_error","message":"Internal server error"}} request_id req_011CXyz', "it hit a problem on our side"],
    ["TypeError: Cannot read properties of undefined (reading 'brief')", "it hit a problem on our side"],
    ["", "the build stopped before it finished"],
    ["   ", "the build stopped before it finished"],
  ] as const) {
    assertEquals(plainBuildReason(recorded), want, recorded);
  }
  assertEquals(plainBuildReason(null), "the build stopped before it finished");

  // whatever was recorded, the words that come out are from the fixed list
  for (const raw of ["a-secret-looking-string-in-an-error", "input_tokens: 182000, max_tokens: 12000", "claims.14.evidence.quote: Invalid input", "https://api.example.com/v1/messages 404", "<html><body>502 Bad Gateway</body></html>"]) {
    const plain = plainBuildReason(raw);
    assert(!NOT_FOR_USERS.test(plain), `"${plain}" from "${raw}"`);
    assert(!plain.includes(raw));
  }
});

Deno.test("brief build: the message a stopped run shows says what happened and what to do, in plain words", () => {
  const two = briefBuildFailedMessage("structured output failed validation: brief.price.amount: expected number, received string | answer shape: 1 top-level JSON value: 1) object {brief, config}", 2);
  assertEquals(two, `The offer's brief could not be built from its sources after two tries: the answer came back in the wrong shape. Open the offer and check its sources, then use "Retry" here or write the piece again.`);
  assertStringIncludes(briefBuildFailedMessage(null, 1), "after one try: the build stopped before it finished.");
  // a run stopped on a build that died says so, whatever an earlier build recorded
  assertEquals(briefBuildFailedMessage(DEAD_BUILD_REASON, 2), `The offer's brief could not be built from its sources after two tries: the build stopped before it finished. Open the offer and check its sources, then use "Retry" here or write the piece again.`);
  assertStringIncludes(briefBuildFailedMessage(null, 0), "after one try:");
  assertStringIncludes(briefBuildFailedMessage("Request timed out.", 3), "after 3 tries: it took too long.");

  const shown = [
    two,
    briefBuildFailedMessage(null, 2),
    briefBuildFailedMessage('529 {"type":"error","error":{"type":"overloaded_error"}}', 2),
    briefBuildFailedMessage("input_tokens: 182000 exceeded; claims.3.claim_type: Invalid option", 2),
    WAITING_FOR_BRIEF_MESSAGE,
    WAITING_FOR_SOURCES_MESSAGE,
    buildingBriefMessage(0),
    buildingBriefMessage(1),
    REBUILD_HINT,
    NO_SOURCE_HINT,
  ];
  for (const text of shown) {
    assert(!NOT_FOR_USERS.test(text), text);
    // no em dash, en dash, emoji or hashtag in anything a user reads
    assert(!/[\u2012-\u2015#]|\p{Extended_Pictographic}/u.test(text), text);
    assert(/^[A-Z]/.test(text) && /[.]$/.test(text), text);
  }
  // the stopped run names the way forward
  for (const m of shown.slice(0, 4)) {
    assertStringIncludes(m, "Open the offer and check its sources");
    assertStringIncludes(m, '"Retry"');
  }
  // the first build and the second say different, true things
  assertEquals(buildingBriefMessage(0), "Building the offer's brief and facts from its sources first.");
  assertEquals(buildingBriefMessage(1), "The offer's brief did not build the first time; building it again from its sources.");
  assertEquals(buildingBriefMessage(4), buildingBriefMessage(1));
});
