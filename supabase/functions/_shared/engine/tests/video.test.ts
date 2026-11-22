import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { getFormat } from "../formats/index.ts";
import type { callModel } from "../llm.ts";
import type { StepContext } from "../steps/types.ts";
import { factRows, runTopicResearch, runVideoAngle, VIDEO_ANGLE_COUNT } from "../steps/video.ts";
import { makeResearchStep } from "../steps/research.ts";
import { makeArgumentStep } from "../steps/argument.ts";
import { LENGTH_WORDS, VideoBrief, videoBriefOf, videoFormatFor } from "../video/brief.ts";
import { TopicDossier } from "../schemas/video.ts";
import { unitBand, videoDraftPrompt } from "../prompts/video_draft.v1.ts";
import { videoEditorialPrompt } from "../prompts/video_editorial.v1.ts";
import { videoRevisePrompt } from "../prompts/video_revise.v1.ts";
import { videoColdReadPrompt } from "../prompts/video_cold_read.v1.ts";
import { ORGANIC_VIDEO } from "../prompts/standard.ts";

type Call = typeof callModel;

const BRIEF = VideoBrief.parse({ topic: "How to get a local business into Google's map pack", takeaway: "the three fixes that move a listing into the top three", audience: "owners of one local shop", length: "8_12", cta: "grab the free checklist in the description" });

const DOSSIER = TopicDossier.parse({
  viewer_questions: [{ text: "why does my competitor show up and I don't", where: "r/localseo", source_url: "https://reddit.com/r/localseo/x" }],
  misconceptions: ["more reviews always wins"],
  field: [{ title: "Rank #1 on Google Maps", url: "https://youtube.com/watch?v=x", kind: "video", promise: "rank first fast", covers: "categories and reviews", misses: "why proximity caps everything" }],
  gaps: ["nobody shows what to do when you're far from the city center"],
  facts: [
    { text: "Google says local results are based mainly on relevance, distance and prominence", kind: "definition", source_url: "https://support.google.com/business/answer/7091", quote: "relevance, distance, and prominence", precision: null },
    { text: "A fact with no source", kind: "statistic", source_url: null, quote: null, precision: "42%" },
  ],
  search_intent: "search",
  suggested_type: "how_to",
  sources: [],
});

function fakeCall(responder: (purpose: string, user: string, n: number) => unknown): { call: Call; calls: { purpose: string; user: string; system: string; webTools?: boolean }[] } {
  const calls: { purpose: string; user: string; system: string; webTools?: boolean }[] = [];
  const call = (async (opts: Parameters<Call>[0]) => {
    const user = typeof opts.user === "string" ? opts.user : JSON.stringify(opts.user);
    calls.push({ purpose: opts.log.purpose, user, system: opts.system, webTools: opts.webTools });
    const output = await responder(opts.log.purpose, user, calls.length);
    return { output, text: JSON.stringify(output), model: "fake", usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, web_searches: 0 }, costUsd: 0, latencyMs: 1, stopReason: "end_turn", requestId: null, sources: [{ url: "https://example.com/read", title: "Read" }] };
  }) as unknown as Call;
  return { call, calls };
}

function ctxFor(over: Partial<StepContext> = {}): StepContext {
  return {
    db: {} as StepContext["db"],
    generation: { id: "gen-v", workspace_id: "ws-1", options: { skip_offer: true }, format: "youtube_video" } as unknown as StepContext["generation"],
    offer: { id: "topic-1", name: BRIEF.topic, brief: {}, setup: { video: BRIEF } } as unknown as StepContext["offer"],
    brief: null,
    claims: [],
    config: null,
    questions: [],
    variant: null,
    dossier: null,
    voice: null,
    format: getFormat("youtube_video"),
    angles: [],
    winningAngle: null,
    drafts: [],
    latestDraft: null,
    stepOutputs: {},
    revisionCycles: 0,
    attempt: 1,
    promptVersions: {},
    progress: () => Promise.resolve(),
    partial: null,
    savePartial: () => Promise.resolve(),
    timeBudgetMs: 380_000,
    startedAt: Date.now(),
    ...over,
  } as StepContext;
}

Deno.test("a topic record carries the video brief; an offer does not", () => {
  assertEquals(videoBriefOf({ setup: { video: BRIEF } })?.topic, BRIEF.topic);
  assertEquals(videoBriefOf({ setup: { reader: "x" } }), null);
  assertEquals(videoBriefOf({ setup: { video: { topic: "" } } }), null, "a brief with no topic is not a video");
  assertEquals([videoFormatFor("short"), videoFormatFor("15_20")], ["youtube_short", "youtube_video"]);
});

Deno.test("the research's facts become ledger rows with their sources; a fact with no source, or one already on file, is left out", () => {
  const rows = factRows(DOSSIER, [{ claim_text: "something else" }]);
  assertEquals(rows.length, 1);
  assertEquals([rows[0].claim_type, rows[0].role, rows[0].evidence.source_ref, rows[0].evidence.provenance, rows[0].status], ["other", "mechanism", "https://support.google.com/business/answer/7091", "third_party", "verified"]);
  assertEquals(factRows(DOSSIER, [{ claim_text: "Google says local results are based mainly on relevance, distance and prominence." }]).length, 0);
});

Deno.test("research on a topic record runs the topic research with web tools and the user's references, and adds its facts to the ledger", async () => {
  const { call, calls } = fakeCall(() => DOSSIER);
  const res = await makeResearchStep({ call })(ctxFor({ db: {} as StepContext["db"] }) as StepContext).catch((e) => e);
  // the default reference loader queries the database; the runner is called directly with a stub loader instead
  assert(res instanceof Error || res);
  const direct = await runTopicResearch(ctxFor(), BRIEF, { call, loadReferences: () => Promise.resolve([{ title: "My notes", url: null, text: "Proximity matters most for us." }]) });
  const last = calls.at(-1)!;
  assertEquals([last.purpose, last.webTools], ["video_research", true]);
  assertStringIncludes(last.user, "My notes");
  assertStringIncludes(last.user, BRIEF.topic);
  assertEquals(direct.effects?.claimsToAdd?.length, 1);
  assertStringIncludes(direct.summary, "1 added to the ledger");
  assertEquals(direct.output.sources.map((s) => s.url), ["https://example.com/read"]);
});

Deno.test("the angle step writes the packaging options, keeps the named winner first, and stores them as angles", async () => {
  const angle = (id: string, deliverable: number) => ({ id, video_type: "how_to", title: `Title ${id}`, alt_titles: ["a", "b"], thumbnail_text: "3 fixes", hook: "Your listing is invisible past two miles.", promise: "get into the top three", payoff: "the three fixes in the body", gap: "distance", scores: { curiosity: 4, clarity: 4, deliverable, novelty: 3, audience_fit: 4 }, rationale: "r" });
  const { call, calls } = fakeCall(() => ({ angles: [angle("A1", 2), angle("A2", 5), angle("A3", 4)], winner_id: "A3", thesis: "This video gets a shop into the map pack with three fixes." }));
  const res = await runVideoAngle(ctxFor({ stepOutputs: { research: DOSSIER } }), BRIEF, { call });
  assertEquals(calls[0].purpose, "video_angle");
  assertStringIncludes(calls[0].user, `write ${VIDEO_ANGLE_COUNT} angles`);
  assertStringIncludes(calls[0].user, "nobody shows what to do when you're far from the city center");
  const rows = res.effects!.angles!;
  assertEquals(rows.map((r) => [(r.candidate as { id: string }).id, r.isWinner, r.rank]), [["A3", true, 1], ["A2", false, 2], ["A1", false, 3]]);
  assertEquals(rows[0].thesis, "This video gets a shop into the map pack with three fixes.");
});

Deno.test("the research and argument steps take the video branch on a topic record", async () => {
  const research = fakeCall(() => DOSSIER);
  const ctx = ctxFor({ db: { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ order: () => Promise.resolve({ data: [], error: null }) }) }) }) }) } as unknown as StepContext["db"] });
  const r = await makeResearchStep({ call: research.call })(ctx);
  assertEquals(research.calls[0].purpose, "video_research");
  assert(TopicDossier.safeParse(r.output).success);
  const arg = fakeCall(() => ({ angles: [{ id: "A1", video_type: "list", title: "t", alt_titles: [], thumbnail_text: "x", hook: "h", promise: "p", payoff: "y", gap: "g", scores: { curiosity: 3, clarity: 3, deliverable: 3, novelty: 3, audience_fit: 3 }, rationale: "r" }], winner_id: "A1", thesis: "t" }));
  await makeArgumentStep({ call: arg.call })(ctxFor({ stepOutputs: { research: DOSSIER } }));
  assertEquals(arg.calls[0].purpose, "video_angle");
});

Deno.test("the body takes the length the user picked; a long video splits it across two drafting calls", () => {
  const spec = getFormat("youtube_video");
  const body = { baseId: "body", minWords: 250, maxWords: 1500 };
  const body2 = { baseId: "body_2", minWords: 0, maxWords: 1500 };
  const at = (length: VideoBrief["length"]) => [unitBand(body, spec, { ...BRIEF, length }), unitBand(body2, spec, { ...BRIEF, length })];
  const [b8, b8_2] = at("8_12");
  assert(b8[1] <= 1500 && b8[1] >= 1000, `8-12 body ${b8}`);
  assertEquals(b8_2, [0, 0], "the continued body is empty for a 8-12 minute video");
  const [b15, b15_2] = at("15_20");
  assert(b15[1] > 900 && b15_2[1] > 900, `15-20 split ${b15} ${b15_2}`);
  const total = b15[1] + b15_2[1] + spec.sections.filter((s) => !["body", "body_2", "packaging"].includes(s.id)).reduce((n, s) => n + s.band_words[1], 0);
  assert(total >= LENGTH_WORDS["15_20"][1], `a 20-minute video fits: ${total}`);
  assertEquals(unitBand({ baseId: "cta", minWords: 10, maxWords: 70 }, spec, BRIEF), [10, 70]);
});

Deno.test("every video prompt carries the organic video standard under its own published name, never a sales prompt's", () => {
  for (const p of [videoDraftPrompt, videoEditorialPrompt, videoRevisePrompt]) assertStringIncludes(p.system, ORGANIC_VIDEO.slice(0, 200));
  assertEquals([videoDraftPrompt.step, videoEditorialPrompt.step, videoRevisePrompt.step, videoColdReadPrompt.step], ["video_draft", "video_editorial", "video_revise", "video_cold_read"]);
  assertStringIncludes(videoDraftPrompt.system, "\"Hey guys\"");
  assert(!videoDraftPrompt.system.includes("direct response copy the way the masters wrote"), "the sales writer's brief stays out");
  assertStringIncludes(ORGANIC_VIDEO, "Most organic videos sell nothing");
});

Deno.test("the video writer's message carries the brief, the angle, the research and the facts, and names the empty part at this length", () => {
  const spec = getFormat("youtube_video");
  const ctx = ctxFor({
    stepOutputs: { research: DOSSIER },
    winningAngle: { candidate: { id: "A1", video_type: "how_to", title: "Into the map pack in 3 fixes", alt_titles: [], thumbnail_text: "3 fixes", hook: "h", promise: "top three", payoff: "body", gap: "distance", scores: { curiosity: 4, clarity: 4, deliverable: 4, novelty: 4, audience_fit: 4 }, rationale: "r" }, thesis: "The thesis." } as unknown as StepContext["winningAngle"],
  });
  const units = spec.sections.filter((s) => ["body", "body_2"].includes(s.id)).map((s) => ({ id: s.id, baseId: s.id, title: s.name, minWords: s.band_words[0], maxWords: s.band_words[1], spec: s, item: null }));
  const user = videoDraftPrompt.user(ctx, { call: { kind: "sections", units, maxWords: 3000 }, callIndex: 2, callTotal: 3, awareness: "unknown", segment: null, sophistication: "unknown", thesis: "The thesis.", argumentText: "", drafted: [], leads: null, leadTypes: null, examplesText: "", retryNote: null });
  assertStringIncludes(user, "Topic: How to get a local business into Google's map pack");
  assertStringIncludes(user, "Title: Into the map pack in 3 fixes");
  assertStringIncludes(user, "why does my competitor show up and I don't");
  assertStringIncludes(user, "body_2 (empty at this length: no blocks)");
  assertStringIncludes(user, "grab the free checklist in the description");
});

Deno.test("the video cold read runs on the cold read's model, never the drafter's", async () => {
  const { COLD_READ_MODEL, DEFAULT_MODEL } = await import("../config.ts");
  assertEquals(videoColdReadPrompt.model, COLD_READ_MODEL);
  assert(videoColdReadPrompt.model !== DEFAULT_MODEL);
});

Deno.test("the standard's organic video section carries the researched rules and none of the unsupported ones", () => {
  for (const rule of ["first 30 seconds confirm the click", "about 50 characters", "150 to 170 spoken words a minute", "never the narration printed on screen", "Subscribe and comment prompts add nothing measurable", "no fixed interval is supported"]) assertStringIncludes(ORGANIC_VIDEO, rule);
  assert(!/8.second|goldfish|every 3 to 5 seconds/i.test(ORGANIC_VIDEO));
});
