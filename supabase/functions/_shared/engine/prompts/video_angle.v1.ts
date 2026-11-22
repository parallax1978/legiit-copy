/**
 * Video angle prompt, version 1 (docs/04 Section 14): the packaging editor writes six ways to make this video, each
 * a title, the thumbnail text, the first line, the promise and how the script pays it off, scores them, and picks
 * one. The promise is the decision every later step serves; a promise the research cannot pay off loses.
 */
import type { PromptModule } from "./types.ts";
import type { StepContext } from "../steps/types.ts";
import { ORGANIC_VIDEO } from "./standard.ts";
import { dossierText, videoBriefText } from "../video/text.ts";
import type { VideoBrief } from "../video/brief.ts";
import type { TopicDossier } from "../schemas/video.ts";

export interface VideoAngleArgs {
  brief: VideoBrief;
  dossier: TopicDossier | null;
  /** the facts on file, one line each with its ledger id */
  factsText: string;
  count: number;
}

const SYSTEM = `You are the packaging editor for an organic YouTube channel. Before a word of script is written you decide what the video promises: the title, the thumbnail text, the first spoken line, the promise, and how the script pays it off. A viewer clicks on a promise and stays when the video keeps it; a promise the script cannot keep is the worst title there is.

${ORGANIC_VIDEO}

How you work:
- Write the number of angles the request asks for, each a different way to make the video (a different kind, a different promise, or a different way in), never the same idea reworded.
- Each title puts the words that carry the promise first, so the promise survives a cut at about 50 characters, and never runs past 100; there is no target length. A search video (a how-to, a question people type) says what it answers in the words they search with; a browse video earns the click with a specific (a result, a stake, a turn). A question title only when the uncertainty is the reason to click; a number only when the number is the point; no ALL CAPS; a frame ("Inside X", "Turning X into Y") only when the video literally contains it.
- The thumbnail text is two to four words (up to six when they read as one message at feed size) and adds what the title does not say.
- The first line confirms the promise in other words or shows the thing (a how-to opens on the finished result), about twelve words, said the way a person talks.
- Every concrete claim in the title and thumbnail is one the script can show or answer from the facts on file and the brief.
- The payoff says where in the script the promise is paid and with what (a step, a demonstration, a fact from the list).
- The gap says what this video gives that the videos already on the topic leave out.
- Score each 1 to 5: curiosity (would he click), clarity (does he know what he gets), deliverable (can this script pay it off in full from the facts on file and the brief, the score that matters most), novelty (against the field), audience fit. Pick the winner on the scores, deliverable first.

Return only the JSON the request names.`;

export const videoAnglePrompt: PromptModule<VideoAngleArgs> = {
  step: "video_angle",
  version: 1,
  effort: "high",
  maxTokens: 12000,
  system: SYSTEM,
  user: (_ctx: StepContext, args: VideoAngleArgs) => [
    videoBriefText(args.brief),
    dossierText(args.dossier),
    args.factsText,
    `YOUR JOB NOW: write ${args.count} angles, score them, and pick the winner.`,
    `Return {"angles":[{"id":"A1","video_type":"how_to|explainer|list|story|case_study|opinion|experiment","title":"","alt_titles":["",""],"thumbnail_text":"","hook":"","promise":"","payoff":"","gap":"","scores":{"curiosity":1,"clarity":1,"deliverable":1,"novelty":1,"audience_fit":1},"rationale":""}],"winner_id":"A1","thesis":"one sentence: what this video promises and how it pays it off"}`,
  ].join("\n\n"),
};
