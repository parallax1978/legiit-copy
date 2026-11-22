/**
 * An organic video has no offer. Its brief is what the user told the form (lib/video in the web app): the topic, the
 * viewer, the one thing the viewer walks away with, the length, who speaks, an optional call to action and notes.
 * It is stored on the video's topic record (offers.setup.video), which also holds its sources and its facts ledger;
 * every video step reads it from there, and a run whose offer carries it takes the video branch of each step.
 */
import { z } from "zod";

export const VIDEO_LENGTHS = ["short", "5_8", "8_12", "15_20"] as const;
export type VideoLength = (typeof VIDEO_LENGTHS)[number];
export const VIDEO_TYPES = ["how_to", "explainer", "list", "story", "case_study", "opinion", "experiment"] as const;
export type VideoType = (typeof VIDEO_TYPES)[number];

export const VideoBrief = z.object({
  topic: z.string().min(1),
  /** the one thing the viewer can do or knows at the end, in the user's words */
  takeaway: z.string().nullable().default(null),
  audience: z.string().nullable().default(null),
  /** who is on camera, in the user's words (a name and what they do) */
  speaker: z.string().nullable().default(null),
  /** the channel and what it is about */
  channel: z.string().nullable().default(null),
  length: z.enum(VIDEO_LENGTHS).default("8_12"),
  /** the kind of video when the user chose one; null lets the research and the angle step choose */
  video_type: z.enum(VIDEO_TYPES).nullable().default(null),
  /** what the viewer is asked to do at the end, in the user's words; null: no ask beyond the next video */
  cta: z.string().nullable().default(null),
  notes: z.string().nullable().default(null),
});
export type VideoBrief = z.infer<typeof VideoBrief>;

/** The video brief on a topic record, or null for an offer. */
export function videoBriefOf(offer: { setup?: unknown } | null | undefined): VideoBrief | null {
  const setup = offer?.setup;
  const raw = setup && typeof setup === "object" && !Array.isArray(setup) ? (setup as Record<string, unknown>).video : null;
  if (!raw) return null;
  const r = VideoBrief.safeParse(raw);
  return r.success ? r.data : null;
}

/** Spoken narration at a conversational pace; the length bands below are minutes times this. */
export const WORDS_PER_MINUTE = 150;

export const LENGTH_WORDS: Record<VideoLength, [number, number]> = {
  short: [80, 150],
  "5_8": [750, 1200],
  "8_12": [1200, 1800],
  "15_20": [2250, 3000],
};

export const LENGTH_LABEL: Record<VideoLength, string> = {
  short: "a Short, under a minute",
  "5_8": "5 to 8 minutes",
  "8_12": "8 to 12 minutes",
  "15_20": "15 to 20 minutes",
};

export const VIDEO_TYPE_LABEL: Record<VideoType, string> = {
  how_to: "how-to (a task the viewer does, step by step)",
  explainer: "explainer (why something works the way it does)",
  list: "list (several items, best kept for its place)",
  story: "story (what happened, told in order with the stakes up front)",
  case_study: "case study (one real case taken apart)",
  opinion: "opinion (a position argued with evidence)",
  experiment: "experiment (a test run on camera and its result)",
};

/** The format a video of this length is written in. */
export function videoFormatFor(length: VideoLength): "youtube_short" | "youtube_video" {
  return length === "short" ? "youtube_short" : "youtube_video";
}

export const VIDEO_FORMAT_IDS = ["youtube_video", "youtube_short"] as const;
