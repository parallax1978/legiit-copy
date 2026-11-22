import type { FormatSpec } from "../spec.ts";

/**
 * Organic YouTube Short (docs/04 Section 14 and Section 9, YouTube Short): under a minute, vertical, no intro. The
 * first line is the hook, the body delivers one thing, and the last line loops back to the first.
 */
export const youtube_short: FormatSpec = {
  id: "youtube_short",
  name: "YouTube Short script",
  family: "video",
  description: "An organic Short under a minute: a title, a first line that is the hook with no intro, one thing delivered with a specific, and a last line that loops back to the first.",
  length_band_words: [60, 170],
  sections: [
    {
      id: "packaging",
      name: "Title",
      job: "Three titles, the chosen one first, each a promise the Short pays off.",
      band_words: [8, 40],
      must: ["the chosen title first", "titles of about 60 characters or fewer"],
      must_not: ["a promise the Short does not pay off"],
      block_types: ["bullets", "label"],
    },
    {
      id: "hook",
      name: "Hook (first 2 seconds)",
      job: "The first line is the hook: the thing shown or said that makes the viewer stay, with no greeting and no intro.",
      band_words: [5, 20],
      must: ["the promise or the surprising fact in line one", "something on screen as it is said, as a caption block"],
      must_not: ["a greeting", "\"in this video\"", "a subscribe ask"],
      block_types: ["hook", "caption"],
    },
    {
      id: "body",
      name: "The one thing",
      job: "Deliver one thing with a specific: a step, a number with its tag, a before and after.",
      band_words: [40, 120],
      must: ["one idea, delivered with a specific", "short sentences said aloud"],
      must_not: ["a second idea", "a number, study or name without its tag"],
      block_types: ["beat", "caption"],
    },
    {
      id: "loop",
      name: "Last line",
      job: "The last line lands the point and leads back into the first line, so a replay reads on.",
      band_words: [4, 25],
      must: ["leads back into the first line"],
      must_not: ["\"thanks for watching\"", "a subscribe ask that replaces the last line"],
      block_types: ["beat", "caption"],
    },
  ],
  draft_order: ["packaging", "hook", "body", "loop"],
  lead_variants: 0,
  skim_path_block_types: ["hook", "caption"],
  hard_gates: ["youtube_short.spoken_words<=190", "page.no_markdown_headings"],
  cadence_floor_cv: 0.7,
  allow_markdown_headings: false,
  allow_caps: false,
  platform_limits: { seconds_max: 60, spoken_words: 170 },
  standard_section: "YouTube Short",
};
