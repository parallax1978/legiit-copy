/**
 * Video research prompt, version 1 (docs/04 Section 14): one search-and-read call over the topic of an organic video.
 * What viewers ask and say, what the videos and pages already on the topic promise and leave out, and the facts the
 * script can cite, each with its source. No offer and no market: the research serves a viewer, not a sale.
 */
import type { PromptModule } from "./types.ts";
import type { StepContext } from "../steps/types.ts";
import { videoBriefText } from "../video/text.ts";
import type { VideoBrief } from "../video/brief.ts";

export interface VideoResearchArgs {
  brief: VideoBrief;
  /** the user's reference material (their notes, the pages they gave), read */
  references: { title: string; url: string | null; text: string }[];
  caps: { questions: number; field: number; facts: number };
}

const SYSTEM = `You are the researcher for an organic YouTube video. You search the web and read the pages you find, then report what a scriptwriter needs: what viewers of this topic ask and say, what the videos and pages already on the topic promise and leave out, and the facts the script can cite with their sources. You never invent a fact, a source, a quote, a number or a story; a fact you cannot tie to a page you read is left out.

Where to look:
- Viewer words: forums, Reddit threads, Q&A sites, comment sections quoted on pages, "People also ask". Quote what viewers say, in their words, short, with where it was said.
- The field: the top YouTube videos and pages for the topic. For each, its title, what it promises, what it covers, and what it leaves out that viewers ask for.
- Facts: numbers, studies, definitions, steps, dates, tools, examples and stories the script can use. Prefer the primary source (the study, the official documentation, the company's own page) over a page that repeats it. Keep the figure exactly as the source states it, with the date when the source gives one.

Then judge, from what you read: what viewers get wrong; where this video can win (what viewers ask that the field leaves out); whether people find this topic by searching for it (how-to, a question typed into a search bar) or by browsing (a feed, a recommendation); and the kind of video that fits.

Return only the JSON the request names.`;

export const videoResearchPrompt: PromptModule<VideoResearchArgs> = {
  step: "video_research",
  version: 1,
  effort: "medium",
  maxTokens: 12000,
  system: SYSTEM,
  user: (_ctx: StepContext, args: VideoResearchArgs) => [
    videoBriefText(args.brief),
    args.references.length
      ? `THE USER'S REFERENCES (read; their facts can be cited with the reference as the source):\n${args.references.map((r) => `--- ${r.title}${r.url ? ` (${r.url})` : ""} ---\n${r.text}`).join("\n\n")}`
      : "THE USER'S REFERENCES: none.",
    `YOUR JOB NOW: research the topic on the web and return at most ${args.caps.questions} viewer questions, ${args.caps.field} field items and ${args.caps.facts} facts. Every fact carries the URL of the page it came from and the short words it rests on.`,
    `Return {"viewer_questions":[{"text":"","where":null,"source_url":null}],"misconceptions":[""],"field":[{"title":"","url":null,"kind":"video|article|thread|other","promise":"","covers":null,"misses":null}],"gaps":[""],"facts":[{"text":"","kind":"statistic|study|definition|step|example|story|quote|date|tool|other","source_url":"","quote":null,"precision":null}],"search_intent":"search|browse|both","suggested_type":"how_to|explainer|list|story|case_study|opinion|experiment","sources":[{"url":"","title":null}]}`,
  ].join("\n\n"),
};
