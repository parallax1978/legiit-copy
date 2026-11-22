/**
 * Video draft prompt, version 1 (docs/04 Section 14): the writer of an organic YouTube script. No offer and no sale:
 * one person talking to one viewer who clicked on a title, paying that title off. Same output shape as the sales
 * writer (sections of blocks with ledger tags), so the desk, the tell edit and the reviews read it unchanged.
 */
import { CACHE_BREAK, type PromptModule } from "./types.ts";
import type { DraftArgs } from "./draft.v29.ts";
import { writerTells } from "./draft.v29.ts";
import { ORGANIC_VIDEO } from "./standard.ts";
import { sectionsWithIds } from "../draft/prompt_text.ts";
import { factsText, voiceLine } from "../draft/brief_text.ts";
import { exemptTermsFrom } from "../tells.ts";
import { angleText, dossierText, topicDossierOf, videoBriefText, videoRun, winningVideoAngle } from "../video/text.ts";
import { LENGTH_WORDS, type VideoBrief } from "../video/brief.ts";
import type { FormatSpec } from "../formats/spec.ts";
import type { DraftUnit } from "../draft/plan.ts";

export type { DraftArgs };

export const VIDEO_WRITER = `You write organic YouTube scripts the way the best educational creators do: one person talking to one viewer who chose to click, paying off what the title promised, so well that he stays to the end and wants the next one. Nothing is for sale unless the brief says so. You write the words the person on camera says, in the order they say them, and what the viewer sees beside the line it supports.

${ORGANIC_VIDEO}`;

export const VIDEO_NEVER = `What sends a script back:

- Anything invented. Every number, name, date, study, quote, story and result comes from the facts you are given and carries its tag, [[L:<id>]], right after it, the id copied character for character. A fact the script needs and the list lacks is written with [[NEEDS SOURCE]] and listed in needs_source. Precision as given.
- A greeting or a windup before the promise ("Hey guys", "welcome back", "in this video I'm going to show you", "before we get started"), a channel intro, a subscribe ask or a sponsor before the payoff begins.
- Filler: a line that restates the one before it, a recap at the end of a section, "as I said", "without further ado", "let's dive in", "let's get into it", "in conclusion", a long outro, any signal that the end is coming before the payoff.
- Manufactured drama, a stake or a twist the facts do not hold.
- A beat with no specific in it (no step, example, demonstration or fact).
- A promise the packaging makes that the script does not keep, or a payoff that comes after the ask.
- More than one ask; a subscribe, like or comment ask in place of the one ask; a hard sell the brief did not ask for; a product as the answer to the title's promise; a long goodbye.
- Em dashes, emojis, hashtags, markdown headings, bold-label-colon bullets, placeholders, stage directions inside spoken lines, notes to the client, an explanation of what you did. What the viewer sees goes in a caption block, never in brackets inside a spoken line.
- Six words in a row from any example you were shown.
- The owner's tells below. Two in one script fail it.`;

export const VIDEO_OUTPUT = `Output:

- Return only the JSON the request names. Block ids are "<section_id>-<n>", numbered from 1 within each section. "items" is null except for bullets and numbered blocks; "meta" is null.
- Spoken lines are "beat" blocks, one short paragraph of speech each; the opening line of the cold open is a "hook" block. What the viewer sees (the screen being shown, a chart, the result, two or three key words) is a "caption" block placed right after the spoken line it supports, written as what appears ("On screen: the Search Console graph, clicks up 40% [[L:<id>]]"); never the narration printed on screen. A crosshead marks a chapter in a long video and names what the chapter delivers.
- The packaging part holds a "bullets" block of three titles (the chosen title first) and a "bullets" block of three thumbnail texts, each led by a "label" block ("Titles", "Thumbnail text").
- Keep each part inside its length band (spoken words, tags excluded). Write the parts in the order the request lists them.`;

const SYSTEM = [VIDEO_WRITER, "", VIDEO_NEVER, "", writerTells(), "", VIDEO_OUTPUT].join("\n");

const BODY_PARTS = new Set(["body", "body_2"]);

/**
 * A body part's band for the length the user picked: what the total leaves after the other parts, all in the body
 * when it fits one drafting call, else split evenly with the continued body. Other parts keep their spec bands.
 */
export function unitBand(u: Pick<DraftUnit, "baseId" | "minWords" | "maxWords">, spec: FormatSpec, brief: VideoBrief): [number, number] {
  if (!BODY_PARTS.has(u.baseId)) return [u.minWords, u.maxWords];
  const [lo, hi] = LENGTH_WORDS[brief.length];
  const others = spec.sections.filter((s) => !BODY_PARTS.has(s.id) && s.id !== "packaging");
  const bodyLo = Math.max(0, lo - others.reduce((n, s) => n + s.band_words[1], 0));
  const bodyHi = Math.max(bodyLo + 50, hi - others.reduce((n, s) => n + s.band_words[0], 0));
  const body = spec.sections.find((s) => s.id === "body");
  // split only when even the shortest body for this length outgrows one drafting call
  const split = spec.sections.some((s) => s.id === "body_2") && !!body && bodyLo > body.band_words[1];
  if (!split) return u.baseId === "body" ? [Math.max(u.minWords, Math.min(bodyLo, u.maxWords)), Math.min(u.maxWords, bodyHi)] : [0, 0];
  return [Math.round(bodyLo / 2), Math.min(u.maxWords, Math.round(bodyHi / 2))];
}

function partsText(spec: FormatSpec, brief: VideoBrief): string {
  return [
    `THE SCRIPT: ${spec.name}. ${spec.description}`,
    `Its parts, in order:`,
    ...spec.sections.map((s) => {
      const band = unitBand({ baseId: s.id, minWords: s.band_words[0], maxWords: s.band_words[1] }, spec, brief);
      if (band[1] === 0) return `- ${s.id}: empty at this length (return it with no blocks).`;
      return [
        `- ${s.id} (${band[0]} to ${band[1]} words): ${s.name}. ${s.job}`,
        s.must.length ? `  it has: ${s.must.join("; ")}` : "",
        s.must_not.length ? `  never: ${s.must_not.join("; ")}` : "",
        s.block_types?.length ? `  block types: ${s.block_types.join(", ")}` : "",
      ].filter(Boolean).join("\n");
    }),
    `Spoken English a viewer follows by ear: short words, one idea a sentence, sentence lengths that vary the way speech does.`,
  ].join("\n");
}

export const videoDraftPrompt: PromptModule<DraftArgs> = {
  step: "video_draft",
  version: 1,
  effort: "high",
  maxTokens: 12000,
  system: SYSTEM,
  user: (ctx, args) => {
    const brief = videoRun(ctx);
    if (!brief) throw new Error("video draft prompt on a run with no video brief");
    const spec = ctx.format;
    const exempt = exemptTermsFrom(ctx.offer?.name, null);
    const units = args.call.units;
    const job = [
      `Write these parts now, in this order (call ${args.callIndex} of ${args.callTotal}): ${units.map((u) => { const [a, b] = unitBand(u, spec, brief); return b === 0 ? `${u.id} (empty at this length: no blocks)` : `${u.id} (${a} to ${b} words)`; }).join(", ")}.`,
      `Return {"sections":[{"section_id":"...","title":"<short chapter title or null>","blocks":[{"id":"<section_id>-1","type":"...","text":"...","items":null,"meta":null}]}],"ledger_refs_used":["<every tag you used>"],"needs_source":["<every sentence marked [[NEEDS SOURCE]]>"]}. One entry per section_id listed, in that order.`,
    ].join("\n");
    return [
      videoBriefText(brief),
      angleText(winningVideoAngle(ctx), ctx.winningAngle?.thesis ?? null),
      dossierText(topicDossierOf(ctx)),
      factsText(ctx.claims, spec),
      voiceLine(ctx.voice, null, exempt),
      partsText(spec, brief),
      CACHE_BREAK,
      args.drafted.length ? `ALREADY WRITTEN (in order; do not rewrite these; pay off what they set up):\n${sectionsWithIds(args.drafted)}` : "",
      args.retryNote ? `CORRECTION FROM THE DESK (your previous attempt was rejected; fix exactly this):\n${args.retryNote}` : "",
      `YOUR JOB NOW:\n${job}`,
    ].filter(Boolean).join("\n\n");
  },
};
