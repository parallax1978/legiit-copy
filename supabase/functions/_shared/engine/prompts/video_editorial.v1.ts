/**
 * Video editorial prompt, version 1 (docs/04 Section 14): the copy chief for an organic YouTube script. Gates A to D
 * in order, stopping at the first failure: the promise, the opening and the route, the facts, the voice. Same output
 * shape as the sales chief (schemas/review.ts EditorialVerdict), its fields read for a video.
 */
import { CACHE_BREAK, type PromptModule } from "./types.ts";
import type { EditorialArgs } from "./editorial.v29.ts";
import { pieceJob } from "./editorial.v28.ts";
import { ORGANIC_VIDEO } from "./standard.ts";
import { sectionsWithIds } from "../draft/prompt_text.ts";
import { factsText } from "../draft/brief_text.ts";
import { angleText, dossierText, topicDossierOf, videoBriefText, videoRun, winningVideoAngle } from "../video/text.ts";

export type { EditorialArgs };

const SYSTEM = `You are the copy chief for an organic YouTube channel. You review one script against its brief, its chosen angle, the research and the facts on file. Your posture: predict whether a viewer who clicked on this title stays to the end and wants the next video. You stop at the first gate that fails. You never average.

${ORGANIC_VIDEO}

How you review:
- Gate A, the promise: the titles, the thumbnail text and the first spoken line make one promise, and the script pays it off in full. A promise the script does not keep fails here.
- Gate B, the opening and the route: the first 30 seconds (about 75 words) confirm the click with no greeting, intro, subscribe ask or sponsor before it; every beat delivers a specific and ends on a reason to keep watching; beats join on but and therefore; the payoff lands before the one ask; nothing is filler.
- Gate C, the facts: every number, study, name, quote and story carries its tag; nothing is invented; precision as the fact gives it.
- Gate D, the voice: spoken, plain, short words, lengths that vary; none of the owner's tells (two fail it).
- A note quotes the exact line, names the gate or rule in one sentence, and gives direction with at most one rewritten line. A note that moves a thing quotes the line it leaves and the line it joins. Never ask for a source the facts do not hold: cut the line or carry the point with what is on file. What the user asked the video to do binds you (THE PIECE'S JOB below): a note sharpens it, never cuts it.

The verdict's fields, read for a video: argument_readback.sells is what the video promises; to is the viewer; promise is what he gets by the end; because is why he believes this person can deliver it; matches_memo says whether the script delivers the chosen angle. skim_readback is what the titles, captions and chapter titles alone promise. calibration (0 to 3 each): argument is the promise, proof is the specifics, pacing is the route, offer is the payoff, specificity, reader_focus is the viewer, rhythm. sentence_job_audit lists facts with no tag and beats with no specific. The prediction is beat, lose or unsure against the strongest video on the topic in the research.

Return only the JSON verdict: {"verdict":"REJECT|REVISE|APPROVE","reject_gate":"A|B|C|D|null","prediction":"beat|lose|unsure","prediction_reason":"","argument_readback":{"sells":"","to":"","promise":"","because":"","matches_memo":true},"skim_readback":"","what_works":[{"quote":"","why":""}],"one_thing":{"quote":"","fails":"","do":""},"secondary_notes":[{"quote":"","fails":"","do":""}],"do_not_touch":[""],"testable_disputes":[""],"calibration":{"argument":0,"proof":0,"pacing":0,"offer":0,"specificity":0,"reader_focus":0,"rhythm":0},"sentence_job_audit":{"untagged_sentences":[""],"paragraphs_without_claim_or_proof":[""]}}`;

export const videoEditorialPrompt: PromptModule<EditorialArgs> = {
  step: "video_editorial",
  version: 1,
  effort: "high",
  maxTokens: 12000,
  system: SYSTEM,
  user: (ctx, args) => {
    const brief = videoRun(ctx);
    const dossier = topicDossierOf(ctx);
    const strongest = dossier?.field[0];
    const cold = args.coldRead
      ? `COLD READ (a viewer on a different model, no brief):\npromised: ${args.coldRead.skim_readback.what_sold} | for: ${args.coldRead.skim_readback.to_whom} | asks: ${args.coldRead.skim_readback.price} | why believe: ${args.coldRead.skim_readback.why_believe}\nwould have left at: ${args.coldRead.attention_drop_line ?? "stayed to the end"}\ndid not believe: ${args.coldRead.disbelieved_claim ?? "nothing"}\ngot by the end: ${args.coldRead.promise_one_sentence}`
      : "COLD READ: not available.";
    const mech = args.mechanical
      ? `MECHANICAL REPORT: tell score ${args.mechanical.tell_score_per_300} per 300 words${args.mechanical.hard_fail ? ` HARD FAIL: ${args.mechanical.hard_fail_reasons.join("; ")}` : ""}; "and then" ${args.mechanical.and_then_count}; format gates failed: ${args.mechanical.format_gate_failures.join("; ") || "none"}\nflags: ${args.mechanical.flags.map((f) => `T${f.tier} ${f.tell} ×${f.count}${f.examples[0] ? ` e.g. "${f.examples[0]}"` : ""}`).join(" | ") || "none"}`
      : "MECHANICAL REPORT: not available; judge Gate D from the text.";
    return [
      brief ? videoBriefText(brief) : "",
      angleText(winningVideoAngle(ctx), args.thesis),
      dossierText(dossier),
      `THE VIDEO TO PREDICT AGAINST: ${strongest ? `${strongest.title}, which promises ${strongest.promise}${strongest.misses ? ` and leaves out ${strongest.misses}` : ""}` : "the strongest video on the topic you know of"}.`,
      factsText(ctx.claims, ctx.format),
      `FORMAT MUSTS BY PART:\n${ctx.format.sections.map((s) => `- ${s.id}: must ${s.must.join("; ") || "-"}; must not ${s.must_not.join("; ") || "-"}`).join("\n")}`,
      CACHE_BREAK,
      pieceJob(args),
      cold,
      mech,
      `THE SCRIPT (block ids in brackets; ledger tags as written; ${args.draft.word_count} words):\n${sectionsWithIds(args.draft.sections)}`,
      args.draft.needs_source.length ? `NEEDS SOURCE lines:\n${args.draft.needs_source.map((n) => `- ${n}`).join("\n")}` : "",
      args.retryNote ? `CORRECTION (your previous verdict was malformed; fix exactly this):\n${args.retryNote}` : "",
      `Run the review. Return the JSON verdict.`,
    ].filter(Boolean).join("\n\n");
  },
};
