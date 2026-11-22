/**
 * The organic video's own steps, run in place of research and argument when the run's offer is a video's topic
 * record (video/brief.ts): research is one search-and-read call over the topic whose facts become ledger rows, and
 * the angle step writes the packaging options and picks one. Draft, the tell edit and the reviews take their video
 * prompts in their own files; everything after research reads what these two wrote.
 */
import { callModel, InvalidOutputError, TruncatedError } from "../llm.ts";
import { lowerEffort, MAX_TOKENS_PER_CALL, STEP_DEFAULTS } from "../config.ts";
import { resolvePrompt } from "../prompts/types.ts";
import { videoResearchPrompt } from "../prompts/video_research.v1.ts";
import { videoAnglePrompt } from "../prompts/video_angle.v1.ts";
import { remainingBudgetMs } from "./budget.ts";
import { AngleSet, angleTotal, TopicDossier } from "../schemas/video.ts";
import type { ClaimRowInput } from "../schemas/brief.ts";
import { factsText } from "../draft/brief_text.ts";
import { topicDossierOf } from "../video/text.ts";
import type { VideoBrief } from "../video/brief.ts";
import type { ClaimRow, StepContext, StepResult } from "./types.ts";

export const VIDEO_RESEARCH_CAPS = { questions: 15, field: 8, facts: 25 };
export const VIDEO_RESEARCH_RETRY_CAPS = { questions: 8, field: 5, facts: 14 };
export const VIDEO_ANGLE_COUNT = 6;
/** a reference's text the research reads, at most */
const REFERENCE_CHARS = 8000;

export interface VideoDeps {
  call: typeof callModel;
  /** the topic record's sources, read (the user's notes and pages); injectable for tests */
  loadReferences?: (ctx: StepContext) => Promise<{ title: string; url: string | null; text: string }[]>;
}

async function referencesOf(ctx: StepContext): Promise<{ title: string; url: string | null; text: string }[]> {
  const { data, error } = await ctx.db.from("offer_sources").select("title, url, extracted_text, extraction_status").eq("offer_id", ctx.offer.id).eq("extraction_status", "done").order("created_at");
  if (error) throw new Error(`offer_sources query failed: ${error.message}`);
  return (data ?? []).filter((s) => (s.extracted_text ?? "").trim()).map((s) => ({ title: s.title ?? "Reference", url: s.url ?? null, text: (s.extracted_text ?? "").slice(0, REFERENCE_CHARS) }));
}

const FACT_TYPE: Record<string, ClaimRowInput["claim_type"]> = { statistic: "statistic", study: "statistic", quote: "expert_endorsement", story: "narrative", example: "narrative" };
const FACT_ROLE: Record<string, ClaimRowInput["role"]> = { statistic: "proof", study: "proof", quote: "proof", story: "story", example: "story", step: "mechanism", definition: "mechanism", tool: "feature" };

const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The research's facts as ledger rows the script cites: a fact with no source is left out; one already on file is not added twice. */
export function factRows(d: TopicDossier, existing: Pick<ClaimRow, "claim_text">[]): ClaimRowInput[] {
  const have = new Set(existing.map((c) => norm(c.claim_text ?? "")));
  const rows: ClaimRowInput[] = [];
  for (const f of d.facts) {
    if (!f.source_url?.trim() || !f.text.trim() || have.has(norm(f.text))) continue;
    have.add(norm(f.text));
    rows.push({
      claim_text: f.text.trim(),
      claim_type: FACT_TYPE[f.kind] ?? "other",
      role: FACT_ROLE[f.kind] ?? "other",
      evidence_grade: null,
      evidence: { source_ref: f.source_url.trim(), provenance: "third_party", quote: f.quote, endpoint: null, population: null, dose: null, duration: null, effect_size: null },
      precision: f.precision,
      typical_result: null,
      earnings_context: null,
      material_connection: false,
      guarantee_terms: null,
      former_price: null,
      scarcity: null,
      deadline: null,
      trial_terms: null,
      story_claim: f.kind === "story",
      establishment_signal: false,
      status: "verified",
      flag: null,
    });
  }
  return rows;
}

export async function runTopicResearch(ctx: StepContext, brief: VideoBrief, deps: VideoDeps): Promise<StepResult<TopicDossier>> {
  const p = resolvePrompt(ctx, videoResearchPrompt);
  const d = STEP_DEFAULTS.research;
  const references = await (deps.loadReferences ?? referencesOf)(ctx);
  const log = (purpose: string) => ({ db: ctx.db, workspaceId: ctx.generation.workspace_id, generationId: ctx.generation.id, step: "research" as const, attempt: ctx.attempt, purpose, promptVersionId: p.promptVersionId });
  const run = (retry: boolean, retryNote: string | null = null) =>
    deps.call({
      model: p.model ?? d.model,
      // searching is reading, not reasoning: the step's effort less a rung, two on the retry
      effort: retry ? lowerEffort(lowerEffort(p.effort ?? d.effort)) : lowerEffort(p.effort ?? d.effort),
      maxTokens: Math.min(p.maxTokens ?? d.maxTokens, MAX_TOKENS_PER_CALL),
      timeoutMs: remainingBudgetMs(ctx),
      system: p.system,
      user: videoResearchPrompt.user(ctx, { brief, references, caps: retry ? VIDEO_RESEARCH_RETRY_CAPS : VIDEO_RESEARCH_CAPS }) + (retryNote ? `\n\n${retryNote}` : ""),
      schema: TopicDossier,
      webTools: true,
      log: log(retryNote ? "video_research.retry_shape" : retry ? "video_research.retry_fewer" : "video_research"),
    });
  await ctx.progress(`Researching "${brief.topic}": what viewers ask, what the videos already on it say, and the facts with their sources`);
  let res;
  try {
    res = await run(false);
  } catch (e) {
    if (e instanceof TruncatedError) {
      await ctx.progress("The research ran past the output budget; searching again with tighter caps");
      res = await run(true);
    } else if (e instanceof InvalidOutputError) {
      await ctx.progress("The research came back in the wrong shape; writing it again");
      res = await run(false, `Your previous answer did not fit the JSON shape; fix exactly these fields and return the whole object: ${e.issues.join("; ")}.`);
    } else throw e;
  }
  const dossier = TopicDossier.parse({ ...res.output, sources: mergeSources(res.output.sources, res.sources) });
  const rows = factRows(dossier, ctx.claims);
  return {
    output: dossier,
    model: res.model,
    summary: `${dossier.viewer_questions.length} viewer questions, ${dossier.field.length} videos and pages on the topic, ${dossier.facts.length} facts (${rows.length} added to the ledger with their sources), ${dossier.gaps.length} gaps; ${dossier.search_intent} traffic; suggested ${dossier.suggested_type.replace("_", " ")}`,
    effects: rows.length ? { claimsToAdd: rows } : undefined,
  };
}

function mergeSources(a: TopicDossier["sources"], b: { url: string; title?: string }[]): TopicDossier["sources"] {
  const seen = new Set(a.map((s) => s.url));
  return [...a, ...b.filter((s) => !seen.has(s.url)).map((s) => ({ url: s.url, title: s.title ?? null }))];
}

export async function runVideoAngle(ctx: StepContext, brief: VideoBrief, deps: VideoDeps): Promise<StepResult<AngleSet>> {
  const dossier = topicDossierOf(ctx);
  const p = resolvePrompt(ctx, videoAnglePrompt);
  const d = STEP_DEFAULTS.argument;
  const args = { brief, dossier, factsText: factsText(ctx.claims, ctx.format), count: VIDEO_ANGLE_COUNT };
  const log = (purpose: string) => ({ db: ctx.db, workspaceId: ctx.generation.workspace_id, generationId: ctx.generation.id, step: "argument" as const, attempt: ctx.attempt, purpose, promptVersionId: p.promptVersionId });
  const run = (effortDown: number, retryNote: string | null = null) => {
    let effort = p.effort ?? d.effort;
    for (let i = 0; i < effortDown; i++) effort = lowerEffort(effort);
    return deps.call({
      model: p.model ?? d.model,
      effort,
      maxTokens: Math.min(p.maxTokens ?? d.maxTokens, MAX_TOKENS_PER_CALL),
      timeoutMs: remainingBudgetMs(ctx),
      system: p.system,
      user: videoAnglePrompt.user(ctx, args) + (retryNote ? `\n\n${retryNote}` : ""),
      schema: AngleSet,
      log: log(retryNote ? "video_angle.retry" : "video_angle"),
    });
  };
  await ctx.progress(`Writing ${VIDEO_ANGLE_COUNT} ways to make this video (titles, thumbnail text, first line, promise) and picking one`);
  let res;
  try {
    res = await run(1);
  } catch (e) {
    if (e instanceof TruncatedError) res = await run(2, "Your previous answer ran past the output budget: keep each field to a sentence and the rationale to a line.");
    else if (e instanceof InvalidOutputError) res = await run(1, `Your previous answer did not fit the JSON shape; fix exactly these fields and return the whole object: ${e.issues.join("; ")}.`);
    else throw e;
  }
  const set = AngleSet.parse(res.output);
  // the winner the model named, else the best total (deliverable counts double); ranks follow the totals
  const ranked = [...set.angles].sort((a, b) => angleTotal(b) - angleTotal(a));
  const winner = set.angles.find((a) => a.id === set.winner_id) ?? ranked[0];
  const order = [winner, ...ranked.filter((a) => a !== winner)];
  return {
    output: set,
    model: res.model,
    summary: `${set.angles.length} angles; chosen: "${winner.title}" (${winner.video_type.replace("_", " ")}), thumbnail "${winner.thumbnail_text}"`,
    effects: {
      angles: order.map((a, i) => ({
        candidate: a,
        gates: null,
        scores: a.scores,
        total: angleTotal(a),
        isFinalist: i < 3,
        isWinner: a === winner,
        keptAsLoser: i > 0 && i < 3,
        rank: i + 1,
        thesis: a === winner ? set.thesis : undefined,
      })),
    },
  };
}
