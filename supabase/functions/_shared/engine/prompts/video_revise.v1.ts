/**
 * Video revise prompt, version 1 (docs/04 Section 14): the video writer revising from the copy chief's notes, the
 * factual flags, the mechanical report and the cold read, under the revision discipline the desk checks by machine.
 */
import { CACHE_BREAK, type PromptModule } from "./types.ts";
import type { ReviseArgs } from "./revise.v31.ts";
import { revisePrompt as salesRevise } from "./revise.v31.ts";
import { REVISION } from "./revise.v19.ts";
import { PIECE_JOB_RULE } from "./revise.v30.ts";
import { VIDEO_NEVER, VIDEO_OUTPUT, VIDEO_WRITER } from "./video_draft.v1.ts";
import { writerTells } from "./draft.v29.ts";
import { factsText } from "../draft/brief_text.ts";
import { angleText, videoBriefText, videoRun, winningVideoAngle } from "../video/text.ts";

export type { ReviseArgs };

const SYSTEM = [VIDEO_WRITER, "", REVISION, "", VIDEO_NEVER, "", writerTells(), "", VIDEO_OUTPUT, "", PIECE_JOB_RULE].join("\n");

/** The sales reviser's notes, flags, report and draft sections, kept as they are; only the stable material differs. */
function notesAndDraft(ctx: Parameters<typeof salesRevise.user>[0], args: ReviseArgs): string {
  const full = salesRevise.user(ctx, args);
  const i = full.indexOf("REVISION CYCLE");
  return i >= 0 ? full.slice(i) : full;
}

export const videoRevisePrompt: PromptModule<ReviseArgs> = {
  step: "video_revise",
  version: 1,
  effort: "high",
  maxTokens: 12000,
  system: SYSTEM,
  user: (ctx, args) => {
    const brief = videoRun(ctx);
    return [
      brief ? videoBriefText(brief) : "",
      angleText(winningVideoAngle(ctx), ctx.winningAngle?.thesis ?? null),
      factsText(ctx.claims, ctx.format),
      CACHE_BREAK,
      notesAndDraft(ctx, args), // carries the notes, the draft and the piece's job (revise v30)
    ].filter(Boolean).join("\n\n");
  },
};
