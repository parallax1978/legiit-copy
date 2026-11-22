import type { FormatSpec } from "../spec.ts";

/**
 * Organic YouTube video, long form (docs/04 Section 14 and Section 9, YouTube video). No offer: the script pays off
 * the title's promise for a viewer who chose to click, and the length the user picked sets the words (150 a minute).
 */
export const youtube_video: FormatSpec = {
  id: "youtube_video",
  name: "YouTube video script",
  family: "video",
  description: "An organic video script, 5 to 20 minutes, spoken by one person to one viewer who clicked on the title. The packaging first (three titles and three thumbnail texts); the cold open confirms the click inside 30 seconds; the stakes and the plan; the body pays off the promise one beat at a time with a reason to keep watching at each turn; the payoff lands in full before one call to action.",
  length_band_words: [400, 3300],
  sections: [
    {
      id: "packaging",
      name: "Titles and thumbnail text",
      job: "Three titles, the chosen one first, and three thumbnail texts. Each title is a promise the script pays off; each thumbnail text adds to its title and never repeats it.",
      band_words: [15, 90],
      must: [
        "the chosen title first, then two alternatives that make the same promise another way",
        "titles about 60 characters or fewer, the promise in the first words",
        "thumbnail texts of four words or fewer, each adding to the title (a number, a result, a twist), never repeating it",
      ],
      must_not: [
        "a promise the script does not pay off",
        "a title in all capitals",
        "a question the viewer can answer no to",
      ],
      block_types: ["bullets", "label"],
    },
    {
      id: "cold_open",
      name: "Cold open (first 30 seconds)",
      job: "Confirm the click: line one restates the title's promise in other words or shows the thing; then why it is worth his next ten minutes, and a loop the body closes. About 30 seconds spoken.",
      band_words: [35, 95],
      must: [
        "line one confirms the title and thumbnail promise (said another way, or the thing shown)",
        "what the viewer gets by the end and why it matters to him, said plainly",
        "an open loop: something promised later that the body pays off",
      ],
      must_not: [
        "\"Hey guys\", \"welcome back\", \"in this video I'm going to\" or any greeting before the promise",
        "a channel or logo intro, a subscribe ask or a sponsor before the payoff starts",
        "the title read out word for word",
        "the viewer's own history told to him as a fact",
      ],
      block_types: ["hook", "beat", "caption"],
    },
    {
      id: "setup",
      name: "The stakes and the plan",
      job: "Why this matters to the viewer in his situation, who is talking and why they can show this (only from the facts on file), and, in a long video, the route in the order it comes.",
      band_words: [40, 200],
      must: [
        "the stakes in the viewer's terms: what it costs him to get this wrong or what he gains",
        "who is talking in one line when the brief or a fact names them",
      ],
      must_not: [
        "biography or the channel's history",
        "a credential the facts on file do not hold",
      ],
      block_types: ["beat", "caption"],
    },
    {
      id: "body",
      name: "The body",
      job: "Pay the promise off one beat at a time. Each beat delivers a specific (a step he can do, an example, a fact with its tag) and ends on a reason to keep watching; beats join on but and therefore, not and then.",
      band_words: [250, 1500],
      must: [
        "every beat delivers one part of the promise with a specific: a step he can do, an example, a demonstration or a fact with its tag",
        "a re-hook every minute or so: a question raised, a payoff promised a little later, a turn",
        "beats joined by but or therefore (a cause, a complication), never and then",
        "the strongest item or the answer kept for its place, not spent in the first minute",
        "on-screen cues as caption blocks where a visual carries the point (a chart, the screen, the result)",
      ],
      must_not: [
        "filler that restates what was just said",
        "a number, study, name or quote without its tag",
        "a list of tips with no example or step under any of them",
      ],
      block_types: ["beat", "crosshead", "caption", "bullets", "numbered"],
    },
    {
      id: "body_2",
      name: "The body, continued",
      job: "In a long video only, the second half of the body: the beats that continue the route from where the body stopped, each with its specific and its reason to keep watching. Empty when the length does not need it.",
      band_words: [0, 1500],
      must: [
        "picks up where the body stopped, with no recap",
        "every beat delivers a specific and ends on a reason to keep watching",
      ],
      must_not: [
        "a restart, a recap or a second introduction",
        "a number, study, name or quote without its tag",
      ],
      optional: true,
      block_types: ["beat", "crosshead", "caption", "bullets", "numbered"],
    },
    {
      id: "payoff",
      name: "The payoff",
      job: "The title's promise paid off in full, then what the viewer can do now, in a sentence or two.",
      band_words: [40, 220],
      must: [
        "the promise of the title paid off in full before any ask",
        "what the viewer can do now, in one or two sentences",
      ],
      must_not: [
        "a long recap of the whole video",
        "new material the body did not set up",
      ],
      block_types: ["beat", "caption"],
    },
    {
      id: "cta",
      name: "Call to action and end screen",
      job: "One ask after the payoff: the user's call to action if there is one, else the next video that continues this one. Then stop.",
      band_words: [10, 70],
      must: [
        "one ask, said after the payoff",
        "the reason to take it, in the viewer's terms",
      ],
      must_not: [
        "more than one ask",
        "a long goodbye or a list of social accounts",
        "a sales pitch the brief did not ask for",
      ],
      block_types: ["beat", "cta", "caption"],
    },
  ],
  draft_order: ["packaging", "cold_open", "setup", "body", "body_2", "payoff", "cta"],
  lead_variants: 0,
  skim_path_block_types: ["hook", "caption", "crosshead", "cta"],
  hard_gates: ["youtube_video.spoken_words<=3300", "page.no_markdown_headings"],
  cadence_floor_cv: 0.7,
  allow_markdown_headings: false,
  allow_caps: false,
  platform_limits: { title_chars: 70, thumbnail_words: 4 },
  standard_section: "YouTube video",
};
