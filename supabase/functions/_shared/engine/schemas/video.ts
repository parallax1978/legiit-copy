/**
 * The organic video's research and angle. Research is one search-and-read call (what viewers ask, what the videos
 * and pages already on the topic promise and leave out, and the facts with their sources); its facts become ledger
 * rows so the script cites them the way every piece cites its facts. The angle step writes the packaging options
 * and picks one: the title, the thumbnail text, the first line, the promise and how the script pays it off.
 */
import { z } from "zod";
import { VIDEO_TYPES } from "../video/brief.ts";

const nstr = () => z.string().nullable().default(null);

export const ViewerQuestion = z.object({
  /** what a viewer asked or said, in their words */
  text: z.string(),
  where: nstr(),
  source_url: nstr(),
});

export const FieldItem = z.object({
  title: z.string(),
  url: nstr(),
  kind: z.enum(["video", "article", "thread", "other"]).default("other"),
  /** what its title or opening promises */
  promise: z.string(),
  /** what it covers, in a phrase */
  covers: nstr(),
  /** what it leaves out that viewers ask for */
  misses: nstr(),
});

export const TOPIC_FACT_KINDS = ["statistic", "study", "definition", "step", "example", "story", "quote", "date", "tool", "other"] as const;
export const TopicFact = z.object({
  text: z.string(),
  kind: z.enum(TOPIC_FACT_KINDS).default("other"),
  source_url: nstr(),
  /** the words of the source the fact rests on, short */
  quote: nstr(),
  /** the figure exactly as the source states it */
  precision: nstr(),
});

export const TopicDossier = z.object({
  viewer_questions: z.array(ViewerQuestion).default([]),
  /** what viewers get wrong or believe that the video can correct */
  misconceptions: z.array(z.string()).default([]),
  field: z.array(FieldItem).default([]),
  /** what the field leaves out that viewers ask for: where this video can win */
  gaps: z.array(z.string()).default([]),
  facts: z.array(TopicFact).default([]),
  search_intent: z.enum(["search", "browse", "both"]).default("both"),
  suggested_type: z.enum(VIDEO_TYPES).default("explainer"),
  sources: z.array(z.object({ url: z.string(), title: nstr() })).default([]),
});
export type TopicDossier = z.infer<typeof TopicDossier>;

export const VideoAngle = z.object({
  id: z.string(),
  video_type: z.enum(VIDEO_TYPES),
  title: z.string(),
  alt_titles: z.array(z.string()).default([]),
  /** on the thumbnail: a few words that add to the title, never repeat it */
  thumbnail_text: z.string(),
  /** the first spoken line */
  hook: z.string(),
  /** what the viewer gets by the end, one sentence */
  promise: z.string(),
  /** how and where the script pays the promise off */
  payoff: z.string(),
  /** what the field leaves out that this video gives */
  gap: z.string(),
  scores: z.object({
    curiosity: z.number().min(1).max(5),
    clarity: z.number().min(1).max(5),
    deliverable: z.number().min(1).max(5),
    novelty: z.number().min(1).max(5),
    audience_fit: z.number().min(1).max(5),
  }),
  /** one line on the scores */
  rationale: z.string(),
});
export type VideoAngle = z.infer<typeof VideoAngle>;

export const AngleSet = z.object({
  angles: z.array(VideoAngle).min(1),
  winner_id: z.string(),
  /** one sentence: what this video promises and how it pays it off */
  thesis: z.string(),
});
export type AngleSet = z.infer<typeof AngleSet>;

/** The angle row's candidate for a video: what the writer and the reviewers read. */
export function videoAngleOf(candidate: unknown): VideoAngle | null {
  const r = VideoAngle.safeParse(candidate);
  return r.success ? r.data : null;
}

export function angleTotal(a: VideoAngle): number {
  const s = a.scores;
  return s.curiosity + s.clarity + 2 * s.deliverable + s.novelty + s.audience_fit;
}
