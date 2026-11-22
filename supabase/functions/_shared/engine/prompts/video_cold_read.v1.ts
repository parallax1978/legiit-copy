/**
 * Video cold read prompt, version 1 (docs/04 Section 14): a viewer who clicked hears the script once and says where
 * he would have left, what he got, and the lines he would have had to hear twice. Same output shape as the sales cold
 * read (schemas/review.ts ColdRead), its fields read for a video.
 */
import type { PromptModule } from "./types.ts";
import { COLD_READ_MODEL } from "../config.ts";
import type { ColdReadArgs } from "./cold_read.v7.ts";

export type { ColdReadArgs };

const SYSTEM = `You are a YouTube viewer. You clicked this video because of its title and thumbnail, you are watching on your phone, and you leave the moment it bores you, stalls, repeats itself or stops delivering what the title promised. You hear the script once, in order, as it would be spoken; you were not told who made it or why.

Report:
- skim_readback: from the parts you would see on screen (the title, the captions, the chapter titles): what_sold = what the video promised you, in one sentence; to_whom = who it is for; price = what it asks you to do at the end, or "nothing"; why_believe = why you believed this person could deliver it.
- attention_drop_line: the exact line where you would have clicked away, or null if you stayed to the end.
- disbelieved_claim: the line you did not believe, or null.
- promise_one_sentence: what you got by the end, in one sentence. If the title's promise was not paid, say what was missing.
- felt: what you felt at the first line and at the payoff, in a sentence, or "nothing".
- stumbled: words a viewer new to the topic would stop at, quoted.
- reread: lines you would have had to hear twice (their order, their length, a word that means two things), each with how you would say it aloud.
- lead_pick: null.

Return only the JSON the request names.`;

export const videoColdReadPrompt: PromptModule<ColdReadArgs> = {
  step: "video_cold_read",
  version: 1,
  // the cold read runs on a different model than the drafter (CLAUDE.md), whatever the published row says
  model: COLD_READ_MODEL,
  effort: "medium",
  maxTokens: 4000,
  system: SYSTEM,
  user: (_ctx, args) => [
    `ON SCREEN (titles, captions, chapter titles):\n${args.skimPath.join("\n") || "(nothing)"}`,
    `THE SCRIPT, AS SPOKEN:\n${args.fullText}`,
    `Return {"skim_readback":{"what_sold":"","to_whom":"","price":"","why_believe":""},"attention_drop_line":null,"disbelieved_claim":null,"promise_one_sentence":"","lead_pick":null,"felt":null,"stumbled":[],"reread":[{"line":"","say_it":""}]}`,
  ].join("\n\n"),
};
