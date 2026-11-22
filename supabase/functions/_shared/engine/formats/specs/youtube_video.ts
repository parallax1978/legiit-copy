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
        "the words that carry the promise first, so the promise survives a cut at about 50 characters; never past 100 characters",
        "a search title in the words searchers type; a browse title with a specific (a result, a stake, a turn)",
        "thumbnail texts of two to four words (up to six when they read as one message), each adding what its title does not say",
      ],
      must_not: [
        "a promise or a concrete claim the script does not pay off",
        "ALL CAPS or stacked exclamation marks",
        "a question title unless the uncertainty is the reason to click",
        "a number that is not the point, or a frame (\"Inside X\", \"Turning X into Y\") the video does not literally contain",
      ],
      block_types: ["bullets", "label"],
    },
    {
      id: "cold_open",
      name: "Cold open (first 30 seconds)",
      job: "Confirm the click and reward it: line one confirms the title's promise in other words or shows the thing; the subject is unmistakable within about 5 seconds and what is coming is teased within 15; then a reason to stay that the body pays. About 30 seconds spoken.",
      band_words: [35, 95],
      must: [
        "line one confirms the title and thumbnail promise (said another way, or the thing shown; a how-to shows the finished result)",
        "a search video: the query restated and what the viewer will have by the end, the first step starting within about 30 seconds",
        "a browse video: a second question by about 30 seconds that the body pays off",
      ],
      must_not: [
        "\"Hey guys\", \"welcome back\", \"in this video I'm going to\" or any greeting before the promise",
        "a channel or logo intro, a subscribe ask or a sponsor before the payoff starts",
        "the title read out word for word",
        "the viewer's own history told to him as a fact",
        "an introduction where the reward belongs",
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
        "a re-engagement beat at each turn of the route: a new question, a raised stake, a payoff promised a little later",
        "beats joined by but or therefore (a cause, a complication), never and then",
        "the viewer's likely misconception said and resolved; a key term defined before the process that uses it",
        "the skeleton of the kind of video (Section 14); a search video never withholds the answer",
        "in a long video, crossheads that name what each chapter delivers (they become chapters: at least three, each at least 10 seconds)",
        "a caption beside the line it supports where a visual carries the point (the screen, the chart, the result, two or three key words)",
      ],
      must_not: [
        "filler that restates what was just said, or a recap at the end of a section",
        "a number, study, name or quote without its tag",
        "a list of tips with no example or step under any of them",
        "an interesting fact that does not serve the promise",
        "the narration printed on screen as a caption",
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
      job: "The title's promise paid off in full, then what the viewer can do now, in a sentence or two. The video ends soon after.",
      band_words: [40, 220],
      must: [
        "the promise of the title paid off in full before any ask",
        "what the viewer can do now, in one or two sentences",
      ],
      must_not: [
        "a recap of the whole video, \"in conclusion\" or any signal that the end is coming before the payoff",
        "new material the body did not set up",
      ],
      block_types: ["beat", "caption"],
    },
    {
      id: "cta",
      name: "Call to action and end screen",
      job: "One ask after the payoff, with its reason: the user's call to action if there is one, else the specific next video and why it follows (the end screen holds the last 5 to 20 seconds). Then stop.",
      band_words: [10, 70],
      must: [
        "one ask, said after the payoff",
        "the reason to take it, in the viewer's terms",
      ],
      must_not: [
        "more than one ask",
        "a subscribe, like or comment ask in place of the one ask",
        "a long goodbye or a list of social accounts",
        "a product as the answer to the title's promise, or a sales pitch the brief did not ask for",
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
  platform_limits: { title_chars: 100, title_promise_chars: 50, thumbnail_words: 6, words_per_minute: 160 },
  standard_section: "YouTube video",
};
