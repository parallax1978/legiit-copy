/**
 * The organic video's material, said once for every video prompt: the brief, the chosen angle, what viewers ask,
 * what the field already says and leaves out. The facts go through draft/brief_text.ts factsText like every piece.
 */
import type { StepContext } from "../steps/types.ts";
import { LENGTH_LABEL, LENGTH_WORDS, VIDEO_TYPE_LABEL, type VideoBrief, WORDS_PER_MINUTE, videoBriefOf } from "./brief.ts";
import { TopicDossier, type VideoAngle, videoAngleOf } from "../schemas/video.ts";

export function videoBriefText(v: VideoBrief): string {
  const [lo, hi] = LENGTH_WORDS[v.length];
  return [
    `THE VIDEO`,
    `Topic: ${v.topic}`,
    v.takeaway ? `What the viewer walks away with: ${v.takeaway}` : "",
    v.audience ? `Who watches: ${v.audience}` : "",
    v.speaker ? `Who is on camera: ${v.speaker}` : "Who is on camera: not given; the script is in the first person and names no one.",
    v.channel ? `The channel: ${v.channel}` : "",
    `Length: ${LENGTH_LABEL[v.length]}, about ${lo} to ${hi} spoken words (${WORDS_PER_MINUTE} to 170 a minute).`,
    v.video_type ? `Kind of video (the user's choice): ${VIDEO_TYPE_LABEL[v.video_type]}` : "",
    v.cta ? `The one ask at the end (the user's words): ${v.cta}` : "The one ask at the end: none given; end on the payoff and one line pointing to the next video on the topic.",
    v.notes ? `The user's notes (their own word; use them): ${v.notes}` : "",
  ].filter(Boolean).join("\n");
}

export function angleText(a: VideoAngle | null, thesis: string | null): string {
  if (!a) return thesis ? `THE ANGLE: ${thesis}` : "";
  return [
    `THE ANGLE (chosen; write to it)`,
    `Title: ${a.title}`,
    a.alt_titles.length ? `Other titles: ${a.alt_titles.join(" | ")}` : "",
    `Thumbnail text: ${a.thumbnail_text}`,
    `Kind: ${VIDEO_TYPE_LABEL[a.video_type]}`,
    `First line: ${a.hook}`,
    `The promise: ${a.promise}`,
    `How the script pays it off: ${a.payoff}`,
    `What the other videos leave out that this one gives: ${a.gap}`,
    thesis ? `In one sentence: ${thesis}` : "",
  ].filter(Boolean).join("\n");
}

export function dossierText(d: TopicDossier | null): string {
  if (!d) return "THE RESEARCH: none on file.";
  const out: string[] = [];
  if (d.viewer_questions.length) out.push(`WHAT VIEWERS ASK AND SAY (their words; answer these, in their words where it fits):\n${d.viewer_questions.map((q) => `- "${q.text}"${q.where ? ` (${q.where})` : ""}`).join("\n")}`);
  if (d.misconceptions.length) out.push(`WHAT THEY GET WRONG:\n${d.misconceptions.map((m) => `- ${m}`).join("\n")}`);
  if (d.field.length) out.push(`WHAT THE VIDEOS AND PAGES ALREADY ON THE TOPIC SAY (never repeat what they all say without adding to it):\n${d.field.map((f) => `- ${f.title}${f.kind !== "other" ? ` (${f.kind})` : ""}: promises ${f.promise}${f.covers ? `; covers ${f.covers}` : ""}${f.misses ? `; leaves out ${f.misses}` : ""}`).join("\n")}`);
  if (d.gaps.length) out.push(`WHERE THIS VIDEO CAN WIN (what viewers ask that the field leaves out):\n${d.gaps.map((g) => `- ${g}`).join("\n")}`);
  out.push(`How viewers find this topic: ${d.search_intent === "search" ? "by searching (write a search video: restate the query, start the first step within about 30 seconds, never withhold the answer)" : d.search_intent === "browse" ? "by browsing (write a browse video: the packaging makes the question, a second question by about 30 seconds, the biggest payoff may come last)" : "both searching and browsing (confirm the query in the first line, then build like a browse video)"}.`);
  return out.join("\n\n");
}

/** The topic research's output for this run, or null. */
export function topicDossierOf(ctx: Pick<StepContext, "stepOutputs">): TopicDossier | null {
  const r = TopicDossier.safeParse(ctx.stepOutputs.research);
  return r.success ? r.data : null;
}

export function winningVideoAngle(ctx: Pick<StepContext, "winningAngle">): VideoAngle | null {
  return videoAngleOf(ctx.winningAngle?.candidate);
}

/** The video brief of a run, or null for a run on an offer. */
export function videoRun(ctx: Pick<StepContext, "offer">): VideoBrief | null {
  return videoBriefOf(ctx.offer);
}
