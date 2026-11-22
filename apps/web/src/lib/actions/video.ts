"use server";
/**
 * An organic YouTube script, written from a topic with no offer (engine steps/video.ts, docs/04 Section 14). The
 * topic becomes a record of its own (offers.setup.video, never listed as an offer) that holds the user's references
 * and the research's facts; the run researches the topic, picks the angle and writes the script.
 */
import { z } from "zod";
import { requireWorkspace, canEdit } from "@/lib/auth";
import { createOffer, addOfferSources, markVideo } from "./offers";
import { createGeneration } from "./generations";
import { VIDEO_LENGTHS, VIDEO_TYPES, videoFormatFor } from "@engine/video/brief.ts";

const VideoInput = z.object({
  topic: z.string().trim().min(3, "Say what the video is about.").max(300),
  takeaway: z.string().trim().max(500).default(""),
  audience: z.string().trim().max(500).default(""),
  speaker: z.string().trim().max(200).default(""),
  channel: z.string().trim().max(300).default(""),
  length: z.enum(VIDEO_LENGTHS).default("8_12"),
  video_type: z.enum(["", ...VIDEO_TYPES]).default(""),
  cta: z.string().trim().max(500).default(""),
  notes: z.string().trim().max(4000).default(""), // the run carries them as its instructions (4,000 characters at most)
  urls: z.array(z.string().trim().url("Each reference has to be a full address starting with http:// or https://.")).max(5).default([]),
});
export type VideoInput = z.input<typeof VideoInput>;

type Done = { ok: true } | { ok: false; error: string };

/** Creates the video's topic record, reads its references, and starts the script. Redirects to the run. */
export async function startVideo(raw: VideoInput): Promise<Done> {
  const parsed = VideoInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const v = parsed.data;
  const { role } = await requireWorkspace();
  if (!canEdit(role)) return { ok: false, error: "Only owners and editors can write scripts." };

  const created = await createOffer({ name: v.topic.slice(0, 120) });
  if (!created.ok) return created;
  const offerId = created.data.offerId;
  const nul = (s: string) => (s ? s : null);
  const marked = await markVideo(offerId, {
    topic: v.topic,
    takeaway: nul(v.takeaway),
    audience: nul(v.audience),
    speaker: nul(v.speaker),
    channel: nul(v.channel),
    length: v.length,
    video_type: nul(v.video_type),
    cta: nul(v.cta),
    notes: nul(v.notes),
  });
  if (!marked.ok) return marked;

  // the references the research reads: pages opened in the browser like any source; the notes are the video brief's own
  if (v.urls.length) {
    const added = await addOfferSources({ offerId, urls: v.urls, text: "", files: [], extract: false });
    if (!added.ok) return { ok: false, error: `The references could not be read: ${added.error}` };
  }

  return createGeneration({
    offer_id: offerId,
    format: videoFormatFor(v.length),
    purpose: v.takeaway || v.topic,
    instructions: v.notes,
    skip_offer: true,
  });
}
