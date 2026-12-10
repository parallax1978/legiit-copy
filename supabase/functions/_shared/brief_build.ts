/**
 * Brief build decisions, kept apart from the database calls so each reads as a table and is tested as one
 * (engine/tests/brief_build.test.ts): whether an offer's brief is being built right now, what a run does before a
 * step that reads the brief (run it, wait, start the build, or stop), what ingest-source does after a source that
 * could not be read, and the words a failed build is reported in. No I/O here.
 */

/** An offer marked "extracting" this long after its last write is not being built: a running build writes the offer every minute. */
export const STALE_EXTRACTING_MS = 4 * 60_000;
/** While sources are still waiting to be read, an offer marked "extracting" counts as being built this long after its last write. */
export const SOURCE_READ_WAIT_MS = 10 * 60_000;
/** How often a running build writes its offer, so a waiting run can tell it from a build whose worker died. */
export const BUILD_HEARTBEAT_MS = 60_000;
/**
 * A source added this lately belongs to a submission that may still be at work: whoever sent it starts the build.
 * While a source is still waiting to be read the same holds for SOURCE_READ_WAIT_MS after the newest was added.
 */
export const SOURCE_SETTLE_MS = 2 * 60_000;
/** Brief builds one run starts for its offer per start of the run (its first start, and each Retry after). */
export const MAX_BRIEF_BUILDS_PER_RUN = 2;
/** generation_steps.step of the row a run writes for each brief build it starts. Not a pipeline step: nothing routes on it. */
export const BRIEF_BUILD_STEP = "brief_build";

// ---------- is the brief being built ----------

export interface OfferBuildState {
  status: string;
  /** offers.updated_at */
  updatedAt: string | null;
}

/**
 * The offer's brief is being built right now: marked extracting and written lately. A build writes the offer every
 * minute while it runs, and ingest-source writes it when a read starts, so an offer nobody has written for
 * STALE_EXTRACTING_MS (SOURCE_READ_WAIT_MS while sources still wait their turn) was left there by a worker that died.
 */
export function briefBeingBuilt(offer: OfferBuildState, busySources: number, now: number): boolean {
  if (offer.status !== "extracting") return false;
  const age = now - Date.parse(offer.updatedAt ?? "");
  if (!Number.isFinite(age)) return false;
  return age <= STALE_EXTRACTING_MS || (busySources > 0 && age <= SOURCE_READ_WAIT_MS);
}

// ---------- what a run does before a step that reads the brief ----------

export interface BriefGateFacts {
  /** the run's offer, or null when the row is gone */
  offer: (OfferBuildState & { /** offers.setup.video: a video topic has no brief */ video: boolean }) | null;
  /** sources waiting to be read or being read */
  busySources: number;
  /** sources whose text was read */
  doneSources: number;
  /** offer_sources.created_at of the newest source, whatever its status; null when the offer has no source */
  newestSourceAt: string | null;
  /** the offer has its offer_config row: a build finished at least once */
  hasConfig: boolean;
  /** brief builds this run has started since it was last started */
  buildsStarted: number;
  now: number;
}

/**
 * run: go on to the step. wait: a build is running, look again shortly. settle: sources were just added, look again
 * shortly. build: start the brief build, then wait. fail: stop the run, the brief cannot be built. Neither wait
 * spends an attempt of the step.
 */
export type BriefGateDecision = "run" | "wait" | "settle" | "build" | "fail";

/**
 * Read top to bottom, the first line that applies decides:
 *   offer gone                                   run     (the step reports it)
 *   brief being built                            wait
 *   archived, or a video topic                   run
 *   a build finished before (config row)         run
 *   a source was added in the last two minutes,
 *   or is still being read (ten at most)         settle  (its submission is still at work; it starts the build)
 *   no source was read                           run     (a brief typed by hand, or nothing to build from: as before)
 *   this run started its builds already          fail
 *   otherwise                                    build
 * Every wait ends by itself: a build's mark goes stale when nothing writes the offer, and a source ages (a source
 * that stays unread holds the run for SOURCE_READ_WAIT_MS after the newest was added, no longer; a source dated
 * more than SOURCE_SETTLE_MS ahead of the clock is not counted as just added).
 */
export function briefGate(f: BriefGateFacts): BriefGateDecision {
  const o = f.offer;
  if (!o) return "run";
  if (briefBeingBuilt(o, f.busySources, f.now)) return "wait";
  if (o.status === "archived" || o.video) return "run";
  if (f.hasConfig) return "run";
  const sourceAge = f.newestSourceAt ? f.now - Date.parse(f.newestSourceAt) : NaN;
  const settleFor = f.busySources > 0 ? SOURCE_READ_WAIT_MS : SOURCE_SETTLE_MS;
  // a time well ahead of this worker's clock says nothing about when the source was added, so it holds nothing
  if (Number.isFinite(sourceAge) && sourceAge >= -SOURCE_SETTLE_MS && sourceAge <= settleFor) return "settle";
  if (f.doneSources <= 0) return "run";
  return f.buildsStarted >= MAX_BRIEF_BUILDS_PER_RUN ? "fail" : "build";
}

export interface BuildMarkerRow {
  step: string;
  attempt: number;
  error: string | null;
  created_at: string;
}

/**
 * The builds a run has started, from its step rows: how many since the run was last started (a Retry stamps
 * generations.requeued_at and gets its own allowance), the attempt number the next one takes (unique per run
 * across every start), and the newest error one of them recorded.
 */
export function buildMarkers(history: BuildMarkerRow[], requeuedAt: string | null): { started: number; nextAttempt: number; lastError: string | null } {
  const all = history.filter((r) => r.step === BRIEF_BUILD_STEP);
  const boundary = requeuedAt ? Date.parse(requeuedAt) : NaN;
  const pass = Number.isFinite(boundary) ? all.filter((r) => Date.parse(r.created_at) > boundary) : all;
  const lastError = [...pass].reverse().find((r) => (r.error ?? "").trim())?.error ?? null;
  return { started: pass.length, nextAttempt: all.reduce((m, r) => Math.max(m, r.attempt), 0) + 1, lastError };
}

// ---------- what ingest-source does after a source that could not be read ----------

export interface FailedSourceFacts {
  /** the caller asked for the brief to be built after this source */
  runExtraction: boolean;
  /** the offer's other sources whose text was read */
  otherDone: number;
  /** the offer's other sources waiting to be read or being read */
  otherBusy: number;
  /** the setup answers say what the product is */
  hasProductSentence: boolean;
  /** the offer's brief was being built when this read began (briefBeingBuilt on the offer as it was before the read wrote it) */
  buildRunning: boolean;
}

/**
 * build: the brief is built from what the offer has (another source that was read, or the product sentence).
 * leave: nothing to build from, so the offer leaves "extracting" with the reason recorded. Another source still
 *        marked as waiting or being read changes nothing: the caller that asked for the build is the only one
 *        that starts it, so no other read would take the offer off its mark, and a read that died stays marked
 *        as being read for good.
 * reset: no build was asked for, nothing else is being read and no build is running: an offer still marked
 *        "extracting" was left there by something that died, and goes back to "draft".
 * keep: no build was asked for and the status is not this read's to settle: other sources are still being read,
 *       or a build is running and will set it when it ends.
 */
export type FailedSourceNext = "build" | "leave" | "reset" | "keep";

export function afterFailedSource(f: FailedSourceFacts): FailedSourceNext {
  // the caller that asked for the build always gets an answer about it: the build, or the offer off its mark
  if (f.runExtraction) return f.otherDone > 0 || f.hasProductSentence ? "build" : "leave";
  if (f.otherBusy > 0) return "keep";
  return f.buildRunning ? "keep" : "reset";
}

// ---------- the recorded reason, and the words a run reports it in ----------

/** What starts the entry a failed build leaves in brief.unknowns. */
export const EXTRACTION_ERROR_PREFIX = "Extraction error:";
/** Follows the reason when building again can help. */
export const REBUILD_HINT = "Use Build the brief or Re-run extraction to try again.";
/** Follows the reason when no source could be read: building again reads nothing new. */
export const NO_SOURCE_HINT = "Add a source that can be read, or paste the page's text, then build the brief.";

export function extractionErrorEntry(message: string, hint: string | null = null): string {
  const reason = message.trim().replace(/[.\s]+$/, "");
  return hint ? `${EXTRACTION_ERROR_PREFIX} ${reason}. ${hint}` : `${EXTRACTION_ERROR_PREFIX} ${reason}`;
}

/** A brief with a build's reason recorded in its unknowns: one entry at the end, replacing any an earlier build left. */
export function withExtractionError(brief: unknown, entry: string): Record<string, unknown> {
  const prior = brief && typeof brief === "object" && !Array.isArray(brief) ? (brief as Record<string, unknown>) : {};
  const unknowns = Array.isArray(prior.unknowns) ? prior.unknowns.filter((u) => typeof u === "string" && !u.startsWith(EXTRACTION_ERROR_PREFIX)) : [];
  return { ...prior, unknowns: [...unknowns, entry] };
}

/** What is recorded for a build whose worker died: it left no reason of its own. */
export const DEAD_BUILD_REASON = "the build stopped before it finished";

/** The reason the newest failed build recorded in the offer's brief.unknowns, without the prefix; null when none did. */
export function recordedBuildError(brief: unknown): string | null {
  const unknowns = brief && typeof brief === "object" && !Array.isArray(brief) ? (brief as { unknowns?: unknown }).unknowns : null;
  if (!Array.isArray(unknowns)) return null;
  for (let i = unknowns.length - 1; i >= 0; i--) {
    const u = unknowns[i];
    if (typeof u === "string" && u.startsWith(EXTRACTION_ERROR_PREFIX)) return u.slice(EXTRACTION_ERROR_PREFIX.length).trim() || null;
  }
  return null;
}

/** A recorded reason in plain words for the run's page: never an API error string or a field path. The first pattern that matches decides. */
const PLAIN_REASONS: [RegExp, string][] = [
  [/could not be read|no other source|at least one ingested source|no text could be extracted/i, "none of its sources could be read"],
  [/failed validation|wrong shape|no json/i, "the answer came back in the wrong shape"],
  [/max_tokens|length budget/i, "the answer ran past the length budget"],
  [/timed out|timeout/i, "it took too long"],
  [/rate.?limit|overloaded|\b429\b|\b529\b/i, "the writing service was busy"],
  [/refus|declined/i, "the model declined to write from these sources"],
  [/shut down|never finished|stopped before/i, DEAD_BUILD_REASON],
];

export function plainBuildReason(recorded: string | null): string {
  if (!recorded || !recorded.trim()) return DEAD_BUILD_REASON;
  for (const [re, plain] of PLAIN_REASONS) if (re.test(recorded)) return plain;
  return "it hit a problem on our side";
}

/** What the run's page shows when the brief could not be built: the cause in plain words and what to do next. */
export function briefBuildFailedMessage(recorded: string | null, builds: number): string {
  const tries = builds <= 1 ? "one try" : builds === 2 ? "two tries" : `${builds} tries`;
  return `The offer's brief could not be built from its sources after ${tries}: ${plainBuildReason(recorded)}. Open the offer and check its sources, then use "Retry" here or write the piece again.`;
}

/** What the run's page shows while a step waits on a build that is running. */
export const WAITING_FOR_BRIEF_MESSAGE = "Waiting for the offer's brief and facts to finish building.";
/** What it shows while sources that were just added are given time to be read. */
export const WAITING_FOR_SOURCES_MESSAGE = "Waiting for the offer's new sources to be read.";

/** What it shows when the run starts the build itself. */
export function buildingBriefMessage(buildsStartedBefore: number): string {
  return buildsStartedBefore > 0
    ? "The offer's brief did not build the first time; building it again from its sources."
    : "Building the offer's brief and facts from its sources first.";
}
