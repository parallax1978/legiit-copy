/**
 * Mechanical review: the tiered AI-tell detector and the format hard gates. Pure code, no model call.
 *
 * Ported from research/tells/analyze.py (the regexes and the structural counters) and shaped by
 * docs/04-copy-standard.md §7: Tier 0 hard rejects, Tier 1 weight 4, Tier 2 weight 2 by density per 1,000 words,
 * Tier 3 weight 1 and never alone. Score = sum of weights per 300 words; review flag at 6, hard fail at 10 or any
 * Tier 0 hit. Density thresholds are the human per-document p90 from research/tells/human_calibration_report.md
 * (899 public DR documents), per format profile where the report gives one. The non-tells in §7 are never scanned:
 * exclamation marks, ellipses, ALL CAPS, fragments, "Dear Friend", "P.S.".
 *
 * The owner's list (§7.1) governs where it and the calibration disagree: em dashes, emojis and hashtags are Tier 0
 * in every format, and the owner's pattern tells and words are Tier 1 per hit, scanned outside quotations and
 * testimonials, skipping proper nouns and the literal words of what the offer sells. Two or more owner hits in a
 * piece are the stack: a hard fail that sends the draft back to revision. Four of them read only each piece's opening
 * (reader_scene_opener, closing_verdict, slogan_rehook, talking_tool; see openingsOf), ported from the hook14
 * measurement of the engine's hooks against human openings.
 *
 * Two entry points:
 *  - analyzeDraft(sections, spec): block-aware. Headline, deck and crosshead blocks are legitimate display text, so
 *    markdown artifacts (headings, bold-label-colon, emoji bullets) are scanned on paragraph and bullet text only.
 *  - analyzeText(text, {format}): raw text (a pasted draft, a corpus sample) treated as paragraphs; here a `# heading`
 *    line is what the model emitted and counts as a Tier 0 artifact.
 */
import type { Block, Section } from "./schemas/draft.ts";
import { PLAIN_WORDS, REPORT_WORDS } from "./plain_words.ts";
import type { MechanicalReport } from "./schemas/review.ts";
import type { FormatSpec } from "./formats/spec.ts";
import type { FormatId } from "./schemas/common.ts";
import { LEDGER_TAG, NEEDS_SOURCE_TAG } from "./schemas/common.ts";
import { FORMATS, sectionBaseId, sectionItemIndex } from "./formats/index.ts";
import { draftWordCount } from "./render.ts";
import { ADMISSION_TELL_RE, READER_STATE, keepsReaderState, readerStatesIn, sellersLackAt, statesReader } from "./draft/admissions.ts";
import { itemShape, leadSectionId } from "./draft/plan.ts";
import * as STANDARD_TEXT from "./prompts/standard.ts";
import { allExemplarTexts } from "./prompts/exemplars/index.ts";

// ---------------------------------------------------------------------------------------------------------------
// Rule table
// ---------------------------------------------------------------------------------------------------------------

export type Tier = 0 | 1 | 2 | 3;
export type TellScope = "all" | "body" | "paragraph" | "structural";

/** Human-corpus profile a format is calibrated against (human_calibration_report.md §3). */
export type DensityProfile = "email" | "social" | "optin" | "page" | "ad";
export const DENSITY_PROFILES: Record<FormatId, DensityProfile> = {
  email_single: "email",
  email_sequence: "email",
  cold_email: "email",
  sms: "email",
  organic_social: "social",
  tiktok_reels: "social",
  youtube_video: "social", // spoken to camera, calibrated like the other spoken social scripts
  youtube_short: "social",
  optin: "optin",
  sales_letter: "page",
  landing_page_short: "page",
  upsell: "page",
  order_bump: "page",
  order_form: "page",
  thank_you: "page",
  webinar_package: "page",
  vsl_long: "page",
  vsl_short: "page",
  youtube_ad: "page",
  advertorial: "page",
  product_description: "page",
  pricing_page: "page",
  podcast_read: "page",
  meta_ad: "ad",   // no human control yet; carries the page thresholds
  google_rsa: "ad",
};

export interface TellRule {
  tier: Tier;
  name: string;
  /** Null for rules computed structurally in code (listed so the admin UI can display them). */
  regex: RegExp | null;
  weight: number;
  example: string;
  fix: string;
  /** Density rule: flag only the hits above this many per 1,000 words. 0 means any hit is flagged. */
  density_per_1000?: number;
  /** Per-profile override of density_per_1000 (human p90 by format). */
  density_by_profile?: Partial<Record<DensityProfile, number>>;
  /** Hits exempt before counting (e.g. "cancel anytime" said once in the offer block). */
  free_hits?: number;
  /** Where the rule is scanned: every block; body prose and bullet items; paragraph blocks only; or code. */
  scope: TellScope;
  note?: string;
  /** The owner's list (§7.1), with the tell's number there when it has one. Owner rules other than 11-13 skip quotations and testimonials. */
  owner?: { tell?: number; words?: boolean };
  /** Block types an owner rule does not scan (a disclosure block carries the legal text by design). */
  skip_block_types?: Block["type"][];
  /** The format families the rule counts in (all when absent). */
  families?: FormatSpec["family"][];
}

export const TIER_WEIGHT: Record<Tier, number> = { 0: 10, 1: 4, 2: 2, 3: 1 };
export const TELL_THRESHOLDS = { flag: 6, hard_fail: 10 } as const;
/** Scores are normalised per 300 words; copy shorter than this is scored as if it were this long. */
export const SCORE_FLOOR_WORDS = 300;
/** Density thresholds are per 1,000 words; copy shorter than this uses this denominator so one hit in an SMS is not a density. */
export const DENSITY_FLOOR_WORDS = 500;
/** §7.1: two or more owner tells (Tier 1 patterns and words) in one piece are the stack, a hard fail. */
export const OWNER_STACK = 2;

const A = "['’]?"; // optional straight or curly apostrophe
/** What a delivery line hands over ("Here's the link:", "Here's your replay"): a handover, not a windup. */
const DELIVERY = `(?:links?|replay|recording|address|schedule|agenda|phone|code|login|password|details|pdf|file|guide|download|calendar|invoice|receipt|slides|transcript|map|directions|form|url|zoom|ticket|confirmation)`;
/** Negated sentence openers of the "It's not X. It's not Y. It's Z." three-beat. */
const NEG_OPEN = `(?:It${A}s not|It is not|It isn${A}t|It was not|It wasn${A}t|This is not|This isn${A}t|This was not|This wasn${A}t|That${A}s not|That is not|That isn${A}t)`;

/**
 * The owner's never-rules (§7.1, tells 11-13), defined once: the detector counts with these and the tell edit's
 * backstop (draft/tell_edit.ts) removes with them, so what the backstop leaves is never what the detector flags.
 *
 * Emoji: emoji-presentation characters, any pictograph shown as an emoji (VS16), check marks and hearts, flags,
 * keycaps, with skin tones, ZWJ sequences and tag characters attached. Rating stars, check boxes, card suits, ©, ®
 * and ™ are typography, not emoji.
 */
export const EMOJI_SOURCE = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|[✓✔☑❤♥])(?:\uFE0F|\u200D(?:\p{Emoji_Presentation}|\p{Extended_Pictographic})\uFE0F?|[\u{1F3FB}-\u{1F3FF}]|[\u{E0020}-\u{E007F}])*|[\u{1F1E6}-\u{1F1FF}]{1,2}|[0-9#*]\uFE0F?\u20E3`;
/** A hashtag: "#" then a tag holding a letter ("#SEO", "#100DaysOfCode"; "#1" is not one), not inside a word, an entity, a URL, a markdown anchor or a quote, and not a hex colour with a digit. */
export const HASHTAG_SOURCE = String.raw`(?<![\p{L}\p{N}_&#/=?.\-("'“‘\[])#(?!(?=[0-9a-fA-F]*\d)[0-9a-fA-F]{3,8}\b)((?=[\p{N}_]*\p{L})[\p{L}\p{N}_]+)`;
/** An em dash, or a spaced en dash, a double hyphen or a spaced hyphen between words used as one ("It works - fast."). Links are blanked before scanning. */
export const EM_DASH_SOURCE = String.raw`—|(?<=\S) – (?=\S)|(?<=\S) -- (?=\S)|(?<=[a-z\d])--(?=[a-z])|(?<=[a-z])--(?=\d)|(?<=[A-Za-zÀ-ÿ][,.!?"”’)]?) - (?=[A-Za-zÀ-ÿ"“(])`;
/** Links in copy, blanked before the em dash scan (a URL may hold "--") and kept whole by the backstop. */
export const LINK_SOURCE = String.raw`https?:\/\/[^\s)\]]+|www\.[^\s)\]]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|co|io|net|org|ai|app|me|us|uk|ca|de|store|shop|so|gg)\b(?:\/[^\s)\]]*)?`;

export const TELLS: TellRule[] = [
  // ---- Tier 0: hard reject ----
  {
    tier: 0, name: "assistant_residue", weight: 10, scope: "all",
    regex: new RegExp(
      "(?:^(?:\\*\\*|#{1,6}\\s*)?(?:Notes?:|A few notes|Quick notes|Production notes|Implementation notes|Compliance (?:notes?|tips)|Notes? before|Things to (?:swap|replace|customize)|What to customize|Next steps\\b|Creative ideas\\b|Before (?:you|this) (?:send|publish|run|launch|go(?:es)? live))" +
        `|\\b(?:Want me to|If you (?:share|tell me|send me)|If you${A}d like (?:a|me)|Here${A}s (?:a|the|your) draft|Let me know if|Swap in\\b|I can also (?:write|draft|tailor|adjust|shorten)|Fill in the brackets|Replace the brackets|as placeholders?\\b|I left [^.\\n]{0,40}placeholder))`,
      "gim",
    ),
    example: "Notes: swap in your product name.",
    fix: "Delete. Reasoning and instructions live in structured fields, never in the copy.",
  },
  {
    tier: 0, name: "bracket_placeholder", weight: 10, scope: "all",
    regex: /(?<!\[)\[(?!\[)(?:[A-Za-z][^[\]\n]{0,40}|\$?(?:X[X,.\d]*|_{2,}[^\]\n]{0,20})|\d+(?:[-–/]\d+)*|\.\.\.)\](?!\()/g,
    example: "[Product Name] helps [target audience]",
    fix: "Fill from the ledger or stop and ask. Never ship a bracket.",
    note: "Any bracketed word, XXX, blanks or bare numbers. Ledger tags [[L:id]], [[NEEDS SOURCE]] and markdown links are excluded; timestamps like [0:12] are not matched. One hit in 879k human words.",
  },
  {
    tier: 0, name: "bold_label_colon", weight: 10, scope: "body",
    regex: /\*\*[^*\n]{1,45}:\*\*|\*\*[^*\n]{1,45}\*\*\s*:|__[^_\n]{1,45}:__/g,
    example: "**Speed:** get reports in minutes",
    fix: "A sentence with the claim and its carrier.",
    note: "Markdown branches only. analyze.py's plain-text `Label:` branch fires on 55% of human documents (92% of sales pages) and is demoted to Tier 3 as label_colon_line.",
  },
  {
    tier: 0, name: "markdown_heading", weight: 10, scope: "body",
    regex: /^\s{0,3}#{1,6}\s+\S/gm,
    example: "### What's Inside",
    fix: "A crosshead block that states the answer, or a sentence.",
    note: "Scanned on paragraph and bullet text only; headline, deck and crosshead blocks are rendered as headings legitimately.",
  },
  {
    tier: 0, name: "em_dash", weight: 10, scope: "all", owner: { tell: 11 },
    regex: new RegExp(EM_DASH_SOURCE, "g"),
    example: "It works — fast.",
    fix: "A period, a comma or parentheses.",
    note: "The owner's rule (§7.1, tell 11), in every format, quotations included. A spaced en dash, a double hyphen or a spaced hyphen between words used as a dash is the same tell; an unspaced en dash or hyphen in a range (3–5, 9-5) is not, and links are not scanned. Human direct response runs 1.57 per 1,000; the owner bans it anyway.",
  },
  {
    tier: 0, name: "emoji", weight: 10, scope: "all", owner: { tell: 12 },
    regex: new RegExp(EMOJI_SOURCE, "gu"),
    example: "✅ Syncs your sales automatically.",
    fix: "Remove it; never add one.",
    note: "The owner's rule (§7.1, tell 12), in every format and block: emoji-presentation characters and pictographs shown as emoji, check marks, hearts, flags and keycaps. Rating stars (★ ☆), check boxes, card suits, ©, ® and ™ are typography, not emoji.",
  },
  {
    tier: 0, name: "hashtag", weight: 10, scope: "all", owner: { tell: 13 },
    regex: new RegExp(HASHTAG_SOURCE, "gu"),
    example: "#SEO #marketing",
    fix: "Remove it; never add one.",
    note: "The owner's rule (§7.1, tell 13). \"#1\", \"C#\", HTML entities, URL fragments, markdown anchors and hex colours with a digit are not hashtags.",
  },

  {
    tier: 0, name: "copied_exemplar", weight: 10, scope: "structural",
    regex: null,
    example: "They laughed when I sat down at the piano",
    fix: "Say it in the speaker's own words with the offer's facts: an example in the standard teaches a move, never its words.",
    note: "Six or more words in a row from a quoted example in docs/04 Section 3 (the masters' openings and the owner's rejected lines) or Section 11, ignoring case and punctuation; a run of common short words alone does not count, and a testimonial is the customer's words. Teaching examples are studied, never reproduced (CLAUDE.md).",
  },

  // ---- Tier 1: weight 4 (phrases at 0.00-0.02 per 1,000 in 879k human words) ----
  {
    tier: 0, name: "proof_confession", weight: 10, scope: "all",
    regex: new RegExp(
      "\\b(?:no (?:blind |independent |split |a/b )?(?:test|evaluation|study|trial|comparison)s? (?:has|have) (?:yet )?been (?:run|done|conducted|completed)" +
        `|(?:has|have)n${A}t (?:yet )?been (?:tested|proven|measured|evaluated)` +
        `|(?:we|I) (?:have ?n${A}t|have not) (?:yet )?(?:tested|proven|measured)` +
        `|can${A}t (?:show|prove) (?:you )?(?:yet|that it|it (?:sells|works|converts))` +
        `|won${A}t (?:tell|claim|promise)(?: you)? (?:that )?(?:it|this|the copy|this copy) (?:sells|works|converts|outsells|beats)` +
        "|(?:is|are|has|have) not (?:yet )?(?:been )?proven to" +
        `|hasn${A}t been proven` +
        "|no (?:customer )?(?:results|testimonials|reviews|case studies) (?:yet|to show)" +
        "|no (?:paying )?(?:customers|clients|users|buyers|sales) (?:yet|to show)" +
        `|(?:we|I) (?:don${A}t|do not) have (?:any )?(?:proof|results|testimonials|data) (?:yet|that))`,
      "gi",
    ),
    example: "No blind test has been run, so I won't tell you it sells better.",
    fix: "Cut the confession and keep the promise at full strength, carried by the demonstration, the mechanism, reason-why and the risk reversal (rules 8 and 12); the absence of proof is never copy.",
    note: "Zero hits in 871,661 words of human direct response (900 documents); six in 2,410 words of the engine's own drafts before rule 12 was tightened.",
  },
  {
    tier: 1, name: "thats_why_we_built", weight: 4, scope: "all",
    regex: new RegExp(`\\bthat${A}s why (?:we|I) (?:created|built|made|designed|developed|put together)\\b`, "gi"),
    example: "That's why we built Reportly.",
    fix: "A reason-why turn: discovery, failed fixes, cause.",
  },
  {
    tier: 1, name: "youre_not_alone", weight: 4, scope: "all",
    regex: new RegExp(`\\byou${A}re not alone\\b|\\bif (?:that|this) sounds (?:like you|familiar)\\b|\\bsound familiar\\?|\\bsound like you\\?`, "gi"),
    example: "If that sounds familiar, you're not alone.",
    fix: "The concrete thing the reader lived, from a verbatim, the story inventory or the plain facts of their work (rule 2), said at full strength in the speaker's words (rule 11).",
  },
  {
    tier: 1, name: "less_than_a_cup", weight: 4, scope: "all",
    regex: /\bless than (?:a|one|the cost of|the price of|your daily) (?:cup|coffee|latte|lunch|dinner|pizza|tank|netflix|month|day|single)\b/gi,
    example: "for less than your daily latte",
    fix: "A comparable comparison with the full price stated.",
  },
  {
    tier: 1, name: "vsl_opener_promise", weight: 4, scope: "all",
    regex: new RegExp(`\\bin the next (?:few|\\d+) minutes\\b|\\bI${A}m (?:going to|about to) (?:show|share|reveal|walk you through)\\b|\\bin this (?:video|short video|presentation)\\b`, "gi"),
    example: "In the next few minutes I'll show you exactly how...",
    fix: "The interrupt tied to the promise.",
  },
  {
    tier: 1, name: "stay_with_me", weight: 4, scope: "all",
    regex: /\b(?:stay with me|stick with me|stick around|keep (?:watching|reading))\b/gi,
    example: "Stay with me, because...",
    fix: "An open loop with a specific. VSLs may say \"keep watching\" once.",
  },
  {
    tier: 1, name: "summary_closer", weight: 4, scope: "all", owner: { words: true },
    regex: /(?:^|[.!?]["”’)]?\s+)(?:In (?:short|summary|conclusion)|To (?:sum up|summarize|recap|wrap (?:it |things )?up)|So,? to recap|All in all|In a nutshell)\b/gim,
    example: "In short, X gives you A, B and C.",
    fix: "The CTA and what happens after the click.",
  },
  {
    tier: 1, name: "self_posed_question_header", weight: 4, scope: "structural",
    regex: /^\s*(?:#{1,6}\s*)?\*\*[^*\n]{3,80}\?\*\*\s*$/gm,
    example: "### Why only $49?",
    fix: "A crosshead that states the answer.",
    note: "Also counts crosshead and deck blocks that end with a question mark. 0.00 per 1,000 in human copy.",
  },
  {
    tier: 1, name: "bold_leadin_bullet", weight: 4, scope: "body",
    regex: /^\s*(?:[-*•]\s*)?\*\*[^*\n:]{2,60}\*\*\s+\S/gm,
    example: "**Seven dinners planned.** With quick weeknight meals...",
    fix: "A bullet that withholds the closing noun, or a sentence. Opt-in and upsell blocks may keep five plain bold lead-ins.",
  },
  {
    tier: 1, name: "markdown_list_in_paragraph", weight: 4, scope: "structural",
    regex: /^\s*(?:[-*•]|\d+[.)])\s+\S/gm,
    example: "- Payouts that never line up",
    fix: "A bullets block, or prose.",
    note: "Counted once per run of list lines inside a paragraph block, not per line.",
  },

  // ---- Tier 1: the owner's list (§7.1), weight 4 per hit ----
  {
    tier: 1, name: "quietly", weight: 4, scope: "all", owner: { tell: 1 },
    regex: /\bquietly\b/gi,
    example: "Legiit quietly passed a million orders.",
    fix: "Cut it, or say who did not know.",
  },
  {
    tier: 1, name: "three_beat_deep_third", weight: 4, scope: "all", owner: { tell: 2 },
    regex: new RegExp(
      `(?:^|[.!?:]["”’)]?\\s+)(?:Not|No|Never)\\s[^.?!\\n]{1,40}[.!]\\s+(?:Not|No|Never|Nor)\\s[^.?!\\n]{1,40}[.!]\\s+(?:(?:Not|No|Never)\\s[^.?!\\n]{1,40}[.!]\\s+)?(?:It${A}s|It is|It|This is|This|That${A}s|Just|Only|But|Instead|What|The|A|An|Real|Pure|All|Simply)\\b` +
        `|(?:^|[.!?:]["”’)]?\\s+)${NEG_OPEN}\\s[^.?!\\n]{1,40}[.!]\\s+(?:${NEG_OPEN}|Not|Nor)\\s[^.?!\\n]{1,40}[.!]\\s+(?:It${A}s|It is|It was|This is|This was|That${A}s|It|This)\\b` +
        `|\\b[Nn]ot [^,.?!\\n]{1,30}, not [^,.?!\\n]{1,30}, (?:but|just|only)\\b`,
      "gm",
    ),
    example: "Not a tool. Not a course. It's a system.",
    fix: "State the claim once: \"It's a system.\"",
    note: "Two negated beats, then a third that turns: \"Not a tool. Not a course. A system.\", \"No fluff. No theory. Real results.\", \"It's not about the money. It's not about the fame. It's about the freedom.\" A plain list of negations (\"No ads. No spam. No tracking.\") or terms (\"No contracts. No setup fees. Cancel anytime.\") does not turn and is not counted. Absorbs the old Tier 2 \"No X. No Y. Just Z.\" rule; no social exemption.",
  },
  {
    tier: 1, name: "self_answered_question", weight: 4, scope: "structural", owner: { tell: 3 },
    regex: null,
    example: "The result? More sales.",
    fix: "Make the point: \"You make more sales.\"",
    note: "A question of seven words or fewer followed in the same block by a short statement that is not an instruction: the copy asks and answers itself.",
  },
  {
    tier: 1, name: "repeated_phrase", weight: 4, scope: "structural", owner: {}, free_hits: 1,
    regex: null,
    example: "…leaves the decision to you. … Ahrefs and Semrush hand you a keyword list and leave the decision to you.",
    fix: "Say it once. Keep the first use and cut or rephrase the later ones.",
    note: "§7.1 structure (no line that says again what the piece already said): a run of five words or more, two of them content words, repeated in another sentence of the body. CTAs, prices, guarantees, disclosures, captions, a P.S. and quotations are not scanned. Short pieces only (organic social, TikTok/Reels, Meta ad, Google RSA, single, sequence and cold email, SMS): a page or a script repeats its promise on purpose. Each sentence that repeats an earlier one is one hit, and one repeat per piece is free (a third of human posts have one).",
  },
  {
    tier: 1, name: "heres_the_windup", weight: 4, scope: "all", owner: { tell: 4 },
    regex: new RegExp(
      `\\bhere(?:${A}s| is) (?:the|my|our|one|a|another) (?:real |big |best |worst |crazy |funny |scary |sad |ugly |simple |short |honest |hard |important |interesting |surprising |wild |weird |tricky |good |bad )?(?:kicker|thing|part|catch|deal|truth|secret|twist|problem|rub|key|reason|question|answer|point|difference|bottom line|takeaway|lesson|rule|bit|news|math|trick|kick|story|idea|tip|hint|thought|confession|warning|reminder)\\b` +
        `|\\bhere(?:${A}s| is) (?:the|my|our|a|one|another) (?!(?:[\\w'’-]+ ){0,3}${DELIVERY}\\b)(?:[\\w'’-]+ ){0,3}[\\w'’-]+:(?!\\s*(?:https?:|www\\.|\\S+@|\\+?\\d))` +
        `|\\bhere(?:${A}s| is) (?:what|why|how|where|who|when)\\b(?![^.?!\\n:]{0,60}\\b${DELIVERY}\\b)[^.?!\\n:]{0,60}(?::|\\.(?=\\s|$)|$)` +
        `|\\b(?:the part|what) (?:nobody|no one|few people|most people (?:don${A}t|never)) (?:talks? about|tells? you|mentions?|wants? to (?:hear|admit|say))\\b` +
        `|(?:^|[.!?]["”’)]?\\s+)[A-Z][^.!?\\n:]{0,40}\\b(?:this|these)\\s*:`,
      "gim",
    ),
    example: "Here's the part the score hides:",
    fix: "Make the point directly.",
    note: "\"Here's the ___\" (\"Here's the one number that matters:\") and its near-variants \"Here's what / why / how ...\" (a crosshead or subject line included) and a short clause ending in \"this:\" (\"The score hides this:\", \"Do this:\") announce the point instead of making it.",
  },
  {
    tier: 1, name: "label_windup", weight: 4, scope: "all", owner: { tell: 4 },
    regex: new RegExp(
      `(?:^|[.!?]["”’)]?\\s+)(?:(?:So|And|But|Then|Now),? )?(?:(?:My|Our|The|Your|One) )?(?:rule|fix|bottom line|upshot|takeaway|lesson|point|kicker|catch|twist|good news|bad news|short version|long story short|translation|real talk|pro tip|secret|trick|move|play|verdict|irony|reality|punchline|math)\\s*:` +
        `|\\b(?:I${A}d|I would|I${A}ll|I) (?:ask|check|look at|want to know) (?:two|three|four|five|a few|one) (?:things|questions)\\b` +
        `|\\b(?:two|three|four|five|a few) (?:questions|things|checks|tests|rules) (?:decide|matter|settle|separate)\\b` +
        `|\\b(?:it|this|everything|that) (?:all )?(?:comes|boils) down to (?:one|two|three|four|a few) (?:things|questions)\\b` +
        `|\\bone more (?:check|thing|question|test|step|rule)\\b[^.?!\\n:]{0,40}:` +
        // "it leaves the decision with you: whether your site can beat them"
        `|\\b(?:to|with|on) you: (?:whether|what|which|how|who)\\b(?![^.!?\\n]*\\?)` +
        // "What comes back is a decision for each group:", "What matters is..."
        `|(?:^|[.!?]["”’)]?\\s+)What (?:comes back|you get|you see|matters|actually matters|really matters|happens next|changes|I want|you need|you want) (?:is|are)\\b`,
      "gim",
    ),
    example: "My rule: never pay for a keyword tool you open once a month.",
    fix: "Drop the label or the count and make the point: \"Never pay for a keyword tool you open once a month.\"",
    note: "The windup reworded as a label (\"My rule:\", \"The fix:\", \"Bottom line:\"), a count of what is coming (\"Two questions decide it.\", \"I'd ask two things.\", \"One more check:\"), a colon reveal (\"it leaves the decision with you: whether...\") or a \"What ... is\" opener (\"What comes back is a decision:\") announces the point instead of making it (§7.1 tell 4). Under 1% of human posts and emails use the last two.",
  },
  {
    tier: 1, name: "count_windup", weight: 4, scope: "all", owner: { tell: 4 }, families: ["social", "ad", "email", "message"],
    regex: new RegExp(
      // a count that announces a list ("seven steps, in this order:", "Follow these 5 steps:"); the colon is a label's,
      // not a clock's, a ratio's or a link's; a digit count only after a determiner or at a sentence start
      `\\b(?:two|three|four|five|six|seven|eight|nine|ten) (?:steps|stages|ways|reasons|signs|mistakes|secrets)\\b[^.?!\\n:]{0,40}:(?![\\d/])` +
        `|(?:(?:^|[.!?]["”’)]?\\s+)|\\b(?:these|the|my|our|your|in|of|with|follow|are|were)\\s+)\\d+ (?:steps|stages|ways|reasons|signs|mistakes|secrets)\\b[^.?!\\n:]{0,40}:(?![\\d/])` +
        // "It takes seven steps, and...": the count of a process as the hook, a clause of its own; "It takes three steps
        // to set up" and "The process takes three steps and ten minutes" are facts
        `|(?:^|[.!?]["”’)]?\\s+)(?:(?:So|And|But),? )?(?:it|this) takes (?:two|three|four|five|six|seven|eight|nine|ten|\\d+) (?:steps|stages|moves)\\b(?=\\s*(?:[.:;]|,\\s*(?:and|but|so)\\b|$))`,
      "gim",
    ),
    example: "It takes seven steps, and your keyword tool stops at the list.",
    fix: "Drop the count and say what the reader gets: \"Your keyword tool stops at the list.\"",
    note: "§7.1 tell 4 and rule 1: in a short piece a count of the product's steps, or of the reasons or ways coming next (\"It takes seven steps\", \"seven steps, in this order:\", \"Three reasons to switch:\"), announces instead of saying. Short pieces only: a webinar's three secrets, a VSL's plan and a listicle's numbered reasons are the structure those formats ask for.",
  },
  {
    tier: 1, name: "worth_noting", weight: 4, scope: "all", owner: { tell: 5 },
    regex: new RegExp(
      `\\bworth (?:noting|remembering|keeping in mind|bearing in mind|mentioning|pointing out|repeating|highlighting|emphasizing|emphasising|a mention)\\b|\\b(?:keep|bear) in mind\\b|\\bit bears (?:repeating|mentioning|noting)\\b|\\bimportant to (?:note|remember|mention|point out|keep in mind)\\b|\\bshould be noted\\b|(?:^|[.!?]["”’)]?\\s+)(?:Please )?[Nn]ote that\\b`,
      "gim",
    ),
    example: "It's worth noting that the trial is free.",
    fix: "State the point: \"The trial is free.\"",
  },
  {
    tier: 1, name: "buzzword_pile", weight: 4, scope: "all", owner: { tell: 6 }, free_hits: 1,
    regex: /\bdoubl(?:e|es|ed|ing) down\b|\bat scale\b|\bbest[- ]in[- ]class\b|\bmov(?:e|es|ing) fast\b|\bmoved fast\b/gi,
    example: "double down, at scale, best in class, move fast",
    fix: "Keep one precise term, cut the rest.",
    note: "A pile is two or more: the first buzzword in a piece is free.",
  },
  {
    tier: 1, name: "genuinely_meaningfully", weight: 4, scope: "all", owner: { tell: 7 },
    regex: /\bgenuinely\b|\bmeaningfully\b/gi,
    example: "a genuinely useful report",
    fix: "Cut the word when the sentence means the same without it.",
  },
  {
    tier: 1, name: "disguise_frame", weight: 4, scope: "all", owner: { tell: 8 },
    regex: new RegExp(
      `\\b(?:wearing|wears|wore|in) (?:a|an|the|its|their) [^.?!\\n]{1,30}?\\bcostumes?\\b|\\bcosplay(?:s|ed|ing|er|ers)?\\b|\\b(?:dressed|dresses|dressing) (?:up )?as\\b|\\bwrapped (?:up )?in (?:a |an |the )?(?:nicer|shinier|new|fancy|fancier|pretty|prettier|clever|slick|slicker|nice|better)\\b|\\bmasquerad(?:e|es|ed|ing) as\\b|\\bdisguised as\\b|\\bin disguise\\b|\\bin (?:sheep|[a-z]+${A}s) clothing\\b|\\bwith (?:a|an) [^.?!\\n]{1,30}? (?:veneer|skin|wrapper)\\b|\\b(?:posing|poses|posed) as\\b|\\bpass(?:es|ed|ing)? (?:itself|themselves|yourself|himself|herself) off as\\b` +
        `|\\b(?:feels|looks|sounds|seems) like [^.?!\\n]{1,40}\\.\\s+(?:It${A}s|It is|That${A}s|But it${A}s|It${A}s really|It${A}s actually)\\b` +
        `|\\b(?:was|is|were|are)(?: never|n${A}t| not)(?: really| actually)? [^.?!\\n]{1,40}\\.\\s+(?:The|Your|Their|Its|It${A}s|They|That)\\b[^.?!\\n]{1,60}\\b(?:is|are|was|were)\\.`,
      "gi",
    ),
    example: "Sorting by difficulty feels like research. It's where bad content gets made.",
    fix: "State the claim directly: \"X is really Y\" or \"X is just Y\".",
    note: "One thing presented as another in disguise; the reframes \"X feels like Y. It's Z.\" and \"X was never Y. Z is.\" are the same pattern.",
  },
  {
    tier: 1, name: "never_reveal", weight: 4, scope: "all", owner: { tell: 8 },
    // "The keyword was never your competition", "You were never the problem"; the "going to" form only where a thing
    // was never going to tell, find or pick (a story's "My dad was never going to retire" and "It was never going to be
    // easy" are not the reveal)
    regex: /\b(?:was|were|is|are)(?: never| not ever) (?:the|your|their|a) (?:problem|point|issue|question|goal|enemy|bottleneck|competition|real \w+)\b|(?<!\b(?:I|we|he|she|they)\s)\b(?:was|were) never going to (?:tell|show|give|hand|find|pick|choose|save|make|get|bring|rank|win|sell)\b/gi,
    example: "A list of traffic numbers was never going to tell you which pages would.",
    fix: "Say plainly what it does or does not do: \"A traffic number does not say which page will sell.\"",
    note: "The \"was never\" reveal the owner rejected (\"The keyword was never your competition.\"): the reader's belief recast as a mistake in a line built to be quoted (§7.1 tell 8 and structure). Under 1% of human sales pages, none of the human posts or emails.",
  },
  {
    tier: 1, name: "aphorism_reframe", weight: 4, scope: "all", owner: { tell: 8 },
    // "every skip is a page you don't pay a writer for", "every page it skips is a page nobody has to write"; a product
    // fact with a negative ("each one is a soy blend that won't tunnel", "a tool you won't find anywhere else") passes
    regex: /\b(?:every|each) (?:[\w'’]+ ){1,3}?(?:is|was) (?:a|an|one) (?:\w+ ){0,2}(?:you(?:['’](?:ll|d))? (?:don['’]t|didn['’]t|never|won['’]t|can['’]t|will never|do not|will not)(?: have to| need to)? (?:pay|spend|lose|waste|write|build|buy|fund)|(?:nobody|no one) (?:has to |needs to |ever )?(?:pays?|writes?|builds?|buys?|spends?))\b/gi,
    example: "Every skip is a page you don't pay a writer for.",
    fix: "Say what happens plainly: \"A skip means no writer gets paid for that page.\"",
    note: "A reframe written as an aphorism (§7.1 tell 8 and structure): each X recast as a Y the reader does not lose. None of 895 human posts, emails and pages.",
  },
  {
    tier: 1, name: "bare_credential", weight: 4, scope: "paragraph", owner: {},
    regex: /^(?:I['’]m|I am) (?:[A-Z][\w'’-]+(?: [A-Z][\w'’-]+)?, )?(?:the |a |an )?(?:[A-Z][\w'’]+['’]s )?(?:[Cc]o-?)?(?:[Ff]ounder|CEO|[Cc]eo|[Oo]wner|[Cc]reator|[Pp]resident|[Dd]irector)(?: (?:of|at) [A-Z][\w'’ ]{0,30})?\s*[.!]?$|^I (?:founded|started|built|run|own) [A-Z][\w'’]+(?: [A-Z][\w'’]+)?\s*[.!]?$/gm,
    example: "I'm Legiit's founder.",
    fix: "Put the credential in the sentence that says why it matters, in the speaker's own words (the pattern: \"I've wired houses here for twenty years, and I quote every job in person.\")",
    note: "A credential as a paragraph of its own (§7.1 structure, the feed's AI cadence): it says who is talking and never why to listen. None of 895 human posts, emails and pages.",
  },
  {
    tier: 1, name: "slogan_couplet", weight: 4, scope: "structural", owner: {},
    regex: null,
    example: "A keyword tool settles neither. … Legiit Keywords settles both.",
    fix: "Say what the product does that the other does not, plainly, once.",
    note: "§7.1 structure (a slogan couplet): a line with \"neither\", \"nothing\" or \"none\" answered a few lines later by the same verb with \"both\", \"everything\" or \"all\". Scanned across the paragraphs of one piece. None of 895 human posts, emails and pages.",
  },
  // ---- the opening (§7.1 hooks): computed in code over the opening lines of each piece (see openingsOf) ----
  {
    tier: 1, name: "reader_scene_opener", weight: 4, scope: "structural", owner: {},
    regex: null,
    example: "You paid a writer for a page your keyword tool scored as easy. / You've paid... / Your keyword tool sold you... / If you pick keywords by...",
    fix: "Open on a fact with one of the masters' moves (docs/04 Section 3) instead of the reader's history: a test he can run on his own work now, a question he answers about it, a fact true of everyone in his trade, the loss told as it happened to someone else, or the speaker's own fact in the first person with a date, number or name from the ledger or the story inventory. Example (a plumber): not 'You paid for a new water heater and it died inside a year.' but 'A water heater shows rust at the drain valve months before it floods.' or 'I replaced the same water heater on Elm Street twice this March.'",
    note: "The first sentence of line 1 narrates the reader's own past or present habit back to them: \"You / You've / Your X\" with a past-tense verb that takes an object, \"You / Your X\" with a present verb of the problem (pay, pick, sort, buy, bills...), or \"If you + that verb\" / \"If your X is\". \"You've heard\", \"You've been told\", \"You've got\" and a sentence with a date or time anchor (a reader action on record: \"You signed up on Wednesday, November 26.\") are exempt. Measured (hook14): engine 31 of 45 hooks (21 of 32 hook families, 3 of the 6 the owner rejected), human 0 of 842 openings (0 of 144 social posts), 6 of 6,572 held-out human body paragraphs.",
  },
  {
    tier: 1, name: "closing_verdict", weight: 4, scope: "structural", owner: {},
    regex: null,
    example: "You paid a writer for a page your keyword tool scored as easy. It never brought in a single customer. / ..., and it never cracked page one. / ...feels like research. It's where bad content gets made.",
    fix: "End line 1 on the fact, not a verdict on it: cut the closing 'It never...', ', and it never...', 'nothing', 'nobody', 'not a single' clause or sentence; if the outcome is the point, say what was counted with its size and source inside the sentence that states the fact. Example (a gym owner): not 'The annual pass looked like a deal in January. It never got used after February.' but 'I count who scans in at the front desk in March, and it's about a third of January's sign-ups.'",
    note: "Line 1 ends on a short negative verdict after a setup (a last sentence of 14 words or fewer opening on it, they, that, this, the X or your X with never, didn't, nothing, nobody, a single...; or the same clause after \", and\", \", then\" or \", but\"), on a short pronoun verdict that carries a negative or a reframe (\"feels like research. It's where bad content gets made.\"), or on an elliptic twist (\"The pages ranking for it are.\"). Measured (hook14): engine 14 of 45 hooks (4 of the 6 the owner rejected), human 1 of 842 openings (\"Do you know who's awesome? You are.\"), 0 of 144 social posts; 49 of 6,572 held-out human body paragraphs read as a line 1, which is why the rule reads the opening only.",
  },
  {
    tier: 1, name: "slogan_rehook", weight: 4, scope: "structural", owner: {},
    regex: null,
    example: "You win rankings your site can hold, on keywords that bring paying customers.",
    fix: "Cut the slogan line: say the promise once, as what the product hands the reader and when, with a ledger fact in the same sentence, or as the speaker's own decision in first person. Example (an accountant): not 'You keep the deductions you earned, on returns that never get flagged.' but 'I send every client the list of deductions I took, with the receipt for each one, before I file.'",
    note: "A tagline sentence in lines 1-5 of the opening: \"You\" + a benefit verb (get, win, rank, find, keep, end up, land, grow, make, own, reach, beat, outrank) with a relative tail (that, who, where, you can, your X can, can't, worth, never), no number and no first person. Measured (hook14): engine 24 of 124 leads, human 0 of 842 openings, 0 of 6,572 held-out human paragraphs.",
  },
  {
    tier: 1, name: "talking_tool", weight: 4, scope: "structural", owner: {},
    regex: null,
    example: "the difficulty score said it was easy / Semrush rated the keyword easy / the tool hands you a list / that rating left you guessing",
    fix: "Make a person the subject: a tool shows a number; a person reads it, picks, pays or decides. Example (a mechanic): not 'The dashboard said the tires were fine.' but 'I check every tire with a tread gauge at every oil change.'",
    note: "In lines 1-3 of the opening a tool, score, list or export is the subject of a verb of saying, judging, choosing or giving (said, rated, hides, hands you, left you, knows, picks, can't tell...). The nouns are the generic ones (score, rating, number, estimate, list, export, tool, report, dashboard, data...) plus the tools and metrics the offer's comparative ledger rows name, when the caller passes them. Measured (hook14, with the offer's names Ahrefs, Semrush, Google, volume, difficulty): engine 97 of 124 leads (73 with the generic nouns alone), human 0 of 842 openings, 4 of 6,572 held-out human paragraphs.",
  },
  {
    tier: 1, name: "unintroduced_product", weight: 4, scope: "structural", owner: { tell: 18 },
    regex: null,
    example: "Then it reads the pages ranking for each group, and you get a build, improve or skip call on it. / In the tool I use, that price sits on every keyword.",
    fix: "Say the promise with its reason or a number instead; the product waits for the body, which names it first in one plain sentence (rule 38). Example (a florist): not 'Then it texts the order to the driver, and you get a delivery slot.' but 'A bouquet ordered by noon is on the doorstep the same afternoon.'",
    note: "In lines 1-5 of the opening, before the product's name has appeared in it, \"it\" (or \"this tool\", \"the app\", \"the tool I use\") is the actor of a verb of doing (reads, checks, tells, gives, writes, decides...): the reader is told what \"it\" does before he is told what it is (§7.1 tell 18, rule 38). Read only when the caller passes the product's name. Found in the owner's rejected post of 30 October (\"Then it reads the pages ranking for each group\").",
  },
  {
    tier: 1, name: "unnamed_thing", weight: 4, scope: "structural", owner: { tell: 22 },
    regex: null,
    example: "Pick the easiest keyword on your last list and Google it. / Nobody read one of them before that keyword went on the list you pay for every month. / Once you know what those ten pages get wrong",
    fix: "Name the thing the first time: 'the keyword list Ahrefs gives you', 'the list your keyword tool hands you', 'the ten pages already on page one'; only then 'the list' (rule 40). Example (a plumber): not 'Check the gauge before the next one.' but 'Check the pressure gauge on the boiler before the next call.'",
    note: "In lines 1-5 of the opening a definite phrase (the list, your last list, those ten pages, the top ten) appears before the opening has named the thing (a tool's name, 'keyword list', 'page one', the product). The reader asks 'what list?' and leaves (the owner's note on the 31 October post). Counted once per opening.",
  },
  {
    tier: 1, name: "metric_name", weight: 4, scope: "all", owner: { tell: 22 }, families: ["social", "ad", "email", "message", "audio", "video"],
    regex: null,
    example: "a difficulty number / the volume column / a quality score",
    fix: "Say the thing in plain words once, as what it is to him (\"the number your keyword tool gives each search\"), or cut it (rule 40). Example (a dentist): not 'your plaque index' but 'the film your toothbrush misses'.",
    note: "A metric's name in a short piece: a word followed by a metric noun (score, number, rating, column, metric, estimate, index), or one of the metric words the offer's comparative ledger rows name (toolNamesFrom: the lowercase ones), which a cold reader outside the trade stops at (§7.1 tell 22). Everyday numbers (a phone number, an order number) are left alone.",
  },
  {
    tier: 1, name: "long_word", weight: 4, scope: "all", owner: { tell: 23 }, families: ["social", "ad", "email", "message", "audio", "video"],
    regex: null,
    example: "purchase / demonstrate / interpret / enquiries / a solution / performance",
    fix: "The short word for the thing (buy, show, read, calls) or the concrete thing in place of the report word (rule 40). Example (a baker): not 'purchase a sufficient quantity' but 'buy enough'.",
    note: "A word from the plain-words table (plain_words.ts: the government's plain-language list, Hemingway's simpler alternatives, the masters' own swaps) or a report word, in a short piece, outside a quotation (§7.1 tell 23). The owner on the post of 30 October: not only the grade, \"the type of words\".",
  },
  {
    tier: 1, name: "hard_truth", weight: 4, scope: "all", owner: { tell: 9 },
    regex: new RegExp(
      `\\b(?:uncomfortable|hard|harsh|brutal|ugly|cold|painful|inconvenient|sobering) truths?\\b|\\btruth (?:nobody|no one|few people) (?:wants|likes|talks|tells|admits)\\b|\\btruth bombs?\\b|(?:^|[.!?]["”’)]?\\s+)The truth is\\b`,
      "gim",
    ),
    example: "The hard truth: most pages never rank.",
    fix: "Drop the signpost; a plain \"honestly\" once is fine.",
  },
  {
    tier: 1, name: "pressure_test", weight: 4, scope: "all", owner: { tell: 10 },
    regex: /\b(?:stress|pressure)[- ]?test(?:s|ed|ing)?\b|\bsanity[- ]?check(?:s|ed|ing)?\b|\bgut[- ]?check(?:s|ed)?\b/gi,
    example: "Let's stress test this.",
    fix: "Say what is checked and how.",
  },
  {
    tier: 1, name: "ai_words", weight: 4, scope: "all", owner: { words: true },
    regex: /\bdelv(?:e|es|ed|ing)\b|\btapestr(?:y|ies)\b|\brealms?\b|\bnavigat(?:e|es|ed|ing|ion)\b|\bunlock(?:s|ed|ing)?\b|\bseamless(?:ly)?\b|\belevat(?:e|es|ed|ing)\b|\blandscapes?\b|\btestament\b|\bbustling\b|\bharness(?:es|ed|ing)?\b|\bever[- ]evolving\b|\bever[- ]changing\b|\bmultifaceted\b|\bmeticulous(?:ly)?\b|\bbespoke\b|\btailored\b|\bcaptivat(?:e|es|ed|ing)\b|\benthrall(?:s|ed|ing)?\b|\bbeacons?\b|\bunleash(?:es|ed|ing)?\b|\benrich(?:es|ed|ing)?\b|\bpoised\b|\btowards\b|\bunderpin(?:s|ned|ning)?\b|\bdemystif(?:y|ies|ied|ying)\b|\binsurmountable\b|\bunprecedented\b|\brobust\b/gi,
    example: "Unlock a seamless, robust way to navigate the landscape.",
    fix: "The plainest word that keeps the meaning, or cut it.",
  },
  {
    tier: 1, name: "corporate_filler", weight: 4, scope: "all", owner: { words: true },
    regex: new RegExp(
      `\\bparadigm shifts?\\b|\\bcutting[- ]edge\\b|\\bgame[- ]chang(?:ing|er|ers)\\b|\\btransformative\\b|\\bgroundbreaking\\b|\\brevolutionar(?:y|ies)\\b|\\brevolutioni[sz](?:e|es|ed|ing)\\b|\\bsynerg(?:y|ies|istic)\\b|\\becosystems?\\b|\\bscalab(?:le|ility)\\b|\\bdisruptive\\b|\\bmov(?:e|es|ing) the needle\\b|\\bmoved the needle\\b|\\bcircl(?:e|es|ed|ing) back\\b|\\bat the end of the day\\b|\\bwhen it comes to\\b|\\bthe world of\\b|\\bnot only\\b|\\bnot (?:just|merely|simply)\\b[^.?!\\n]{1,70}?\\b(?:but|it${A}s|it is|they${A}re)\\b|\\bnext[- ]level\\b|\\boptimi[sz]ed\\b|\\bvalue[- ]adds?\\b|\\bleverag(?:e|es|ed|ing)\\b`,
      "gi",
    ),
    example: "a game-changing, scalable ecosystem that moves the needle",
    fix: "The plainest word that keeps the meaning, or cut it.",
    note: "\"not just X but Y\" and \"not just X, it's Y\" are the near-variants of \"not only\" and count here.",
  },
  {
    tier: 1, name: "guru_speak", weight: 4, scope: "all", owner: { words: true },
    regex: /\babundance mindset\b|\bmanifest(?:s|ed|ing|ation)?\b|\bhigh[- ]vibrations?\b|\bthe universe\b|\balignment\b|\bhold(?:s|ing)? space\b|\bsit(?:ting)? with it\b|\bauthentic(?:ity|ally)?\b|\blean(?:s|ed|ing)? into\b|\byour truth\b|\bintentional(?:ly)?\b|\bmindful(?:ly|ness)?\b/gi,
    example: "lean into your truth with an abundance mindset",
    fix: "The plainest word that keeps the meaning, or cut it.",
  },
  {
    tier: 1, name: "empty_hedge", weight: 4, scope: "all", owner: { words: true },
    regex: new RegExp(`\\b(?:just )?my two cents\\b|\\bfor what it${A}s worth\\b|\\bfor what it is worth\\b|\\bFWIW\\b|\\bin my humble opinion\\b|\\bIMHO\\b|\\bin my (?:honest |personal )?(?:opinion|view)\\b|\\bif you ask me\\b|\\bwith a grain of salt\\b|\\byour mileage may vary\\b|\\bYMMV\\b`, "gi"),
    example: "Just my two cents, but your mileage may vary.",
    fix: "Cut it and state the point.",
  },
  {
    // §7.1 empty hedges: a hedge on the product's promise or its reason-why, and the speaker's call in the conditional
    tier: 1, name: "promise_hedge", weight: 4, scope: "all", owner: { words: true },
    regex: new RegExp(
      `\\b(?:could|might|may|can) help (?:you|your)\\b|\\b(?:could|might|may) (?:bring|win|land|earn|attract|send) (?:you|your)\\b` +
        `|\\b(?:could|might|may) (?:double|grow|boost|lift|increase) your\\b|\\byour [a-z]+ (?:could|might|may) (?:rank|win|sell|grow|bring|outrank)\\b` +
        `|\\b(?:could|might|may) (?:bring|get|win|land|earn|attract|book)(?: in)? (?:customers|clients|buyers|sales|leads|jobs|rankings)\\b` +
        `|\\bin some cases\\b|\\bsome (?:searchers|buyers|readers|visitors|shoppers|customers|clients) (?:do|will|might|may|can)\\b|\\bwould have (?:given|shown|saved|told) you\\b` +
        `|\\bI${A}d (?:start|begin|pick|choose|recommend|suggest|bet)\\b|\\bI would (?:start|begin|pick|choose|recommend|suggest)\\b` +
        `|\\bwould have had you\\b|\\bsome searchers do\\b`,
      "gi",
    ),
    example: "Keywords that could bring you customers. I'd start with the ones advertisers bid on.",
    fix: "Say it in the indicative at full strength, its carrier beside it: \"Keywords that bring you customers.\" / \"Start with the ones advertisers bid on.\" (rules 8 and 20)",
  },
  {
    // rule 12: a weakening admission about the product or its example, when the claim stays true without it
    tier: 1, name: "weakening_admission", weight: 4, scope: "all", owner: {},
    regex: new RegExp(ADMISSION_TELL_RE.source, "gi"),
    example: "The shop, a planned bean subscription with no website yet.",
    fix: "Cut the words that say the product, its example or its maker is planned, not launched, or without a site, customers or results yet, and name the thing as what it is, at full strength (rule 12).",
    note: "A phrase that states the reader's own state as the user gave it (\"Local business owner without a website\") is the fact that puts him on the list, not an admission: the offer's exempt terms carry it (readerStateTerms) and it is not counted.",
  },
  {
    tier: 1, name: "legal_boilerplate", weight: 4, scope: "all", owner: { words: true }, skip_block_types: ["disclosure"],
    regex: /\bnon-?waivable(?: legal)?(?: rights)?(?: apply)?\b|\blegal rights apply\b|\bterms (?:and conditions )?apply\b|\b(?:not|non-?) ?refundable\b|\bvoid where prohibited\b|\bsubject to change\b|\bwhere permitted by law\b|\ball rights reserved\b|\bwithout (?:prior )?notice\b|\bat (?:our|its) sole discretion\b|\brestrictions apply\b|\bfor informational purposes only\b/gi,
    example: "Credits come back as credits, not cash, and plan payments are not refundable; non-waivable legal rights apply.",
    fix: "Cut it. The copy states the offer in plain words; the terms live on the page that takes payment.",
    note: "The owner's rule (§7.1): sales copy carries no legal boilerplate. Disclosure blocks and the order form, which takes the billing details, are exempt.",
  },
  {
    tier: 1, name: "formal_words", weight: 4, scope: "all", owner: { words: true },
    regex: /\butili[sz](?:e|es|ed|ing|ation)\b|\bendeavou?r(?:s|ed|ing)?\b|(?:^|[.!?]["”’)]?\s+)(?:Furthermore|Moreover|Additionally|In addition)\b/gim,
    example: "Furthermore, you can utilize the report.",
    fix: "\"Use\", \"try\"; a new sentence or paragraph instead of the connective.",
  },
  {
    tier: 1, name: "empty_teaser", weight: 4, scope: "all", owner: { words: true },
    regex: new RegExp(
      `\\b(?:earlier|sooner|bigger|worse|deeper|closer|simpler|faster|harder) than you (?:think|might think|realize|realise|expect)\\b|\\bwhere (?:the )?(?:real )?(?:trouble|problem|mess|damage|rot|bad [a-z]+) (?:starts|begins|gets made|comes from)\\b|\\bthat${A}s where (?:it gets|things get) (?:interesting|tricky|ugly|good)\\b|(?:^|[.!?]["”’)]?\\s+)(?:But )?[Ff]irst,? though\\b|\\bmore on (?:that|this) (?:in a (?:second|minute|moment)|later|below)\\b|\\bthe real question is\\b|\\bbut there${A}s a catch\\b|\\bstay tuned\\b`,
      "gim",
    ),
    example: "And the guess starts one step earlier than you think.",
    fix: "End on the point: name the specific, or cut the line.",
    note: "A teaser that withholds nothing specific is a windup at the end of a line (§3 Hooks, §7.1 structure).",
  },
  {
    tier: 1, name: "windup_opener", weight: 4, scope: "all", owner: { words: true },
    regex: new RegExp(
      `(?:^|[.!?]["”’)]?\\s+)(?:In today${A}s (?:world|market|economy|landscape|digital (?:age|world)|fast[- ]paced (?:world|market))|In (?:a|this) (?:world|day and age) where|Today,? (?:I|we)(?: want| wanted|${A}m going| am going|${A}d like| would like) to (?:talk|share|discuss|show|cover|chat)|Let${A}s (?:talk|chat) about|In this (?:post|article|email|guide|blog),? (?:I|we)\\b)`,
      "gim",
    ),
    example: "In today's world, content is everything.",
    fix: "Open on the point.",
  },

  // ---- Tier 2: weight 2 by density per 1,000 words (human p90 by format) ----
  {
    tier: 2, name: "designed_to", weight: 2, scope: "all", density_per_1000: 1,
    regex: /\b(?:designed|built|crafted|engineered|curated) (?:to|for|specifically)\b/gi,
    example: "designed to help busy founders",
    fix: "Say what it does: \"pulls the number when the client opens the report\".",
    note: "Human sales pages p90 about 1 per 1,000 (AI 1.25, 35% of drafts); per-hit weight 4 flagged a product page on its second mention, so it is a density tell.",
  },
  {
    tier: 2, name: "cancel_anytime_triad", weight: 2, scope: "all", density_per_1000: 0, free_hits: 1,
    regex: /\bcancel anytime\b|\bno (?:long[- ]term )?contracts?\b|\bno set-?up fees?\b/gi,
    example: "Cancel anytime. No contracts. No setup fees.",
    fix: "The denominated guarantee, once.",
    note: "Allowed once (the offer block says it; 28% of human subscription sales pages do). The second and later mentions are the triad.",
  },
  {
    tier: 2, name: "rule_of_three", weight: 2, scope: "all", density_per_1000: 7, density_by_profile: { email: 4, social: 4, page: 7, optin: 11, ad: 7 },
    regex: /(?<![,\w])[^,.;:\n()]{2,28}, [^,.;:\n()]{2,28},? and [^,.;:\n()]{2,28}(?:[.?!\n]|$)/gm,
    example: "faster, cheaper, and easier.",
    fix: "Break the third item or add a fourth with a number.",
    note: "Human per-document p90: email 4.0, social 4.2, sales page 6.7, opt-in 10.9 per 1,000. The AI pooled rate (3.99) sits at the human sales-page median, so this only discriminates at the extreme.",
  },
  {
    tier: 2, name: "trailing_participle", weight: 2, scope: "structural", density_per_1000: 2,
    regex: /,\s+([a-z]{2,}ing)\b[^.?!\n]{0,80}[.?!]/g,
    example: ", giving you more time with your family.",
    fix: "A new sentence with a subject.",
    note: "Human p90 1.7-2.5 across long formats (AI 0.78). analyze.py required eight letters and missed \", giving you\"; the port accepts five and keeps a stop list of -ing nouns and prepositions.",
  },
  {
    tier: 2, name: "passive_voice", weight: 2, scope: "body", density_per_1000: 10,
    regex: /\b(?:am|is|are|was|were|be|been|being|get|gets|got|getting)\s+(?:(?:not|never|already|still|also|often|usually|just|then)\s+)?(?:[a-z]{3,}(?:ed|en)|built|made|done|given|taken|written|chosen|picked|paid|sold|bought|found|left|kept|put|set|sent|shown|told|seen|known|read|won|lost|hit|cut|led|met|held|run|begun|brought|caught|taught|thought|fought|spent|lent|torn|worn|driven|hidden|forgotten|beaten|broken|frozen|stolen|thrown|grown|blown|drawn|flown)\b(?!\s+(?:to|for|with|about|by)\b)/gi,
    example: "the page gets picked / the brief was given to a writer",
    fix: "Say who does it: a person as the subject, the verb he does (rule 40; Hemingway counts these).",
    note: "A form of be or get and a past participle with no actor after it (Hemingway's passive count): the actor is hidden, and copy that hides the actor reads like a report; \"opened by her dog\" names him and passes. Counted past about one sentence in five (ten per thousand words, Hemingway's tolerance); a testimonial keeps its words.",
  },
  {
    tier: 2, name: "hedge", weight: 2, scope: "body", density_per_1000: 2,
    regex: /\b(?:[Uu]sually|[Oo]ften|may|might|[Tt]ypically|[Gg]enerally|tends? to|in many cases|can help|may help|helps? support|supports? (?:a |your )?(?:healthy|normal)|results (?:may )?vary|individual results|many (?:people|customers|users|parents|owners|agents) (?:say|report|find|notice))\b/g,
    example: "usually saves most users a few hours",
    fix: "Say the promise in the indicative at full strength, its carrier beside it (rules 8 and 20); a number with no data behind it is left out, never hedged.",
    note: "Human p90 1.5-2.6 (AI 0.67). Testimonial and disclosure blocks are excluded. A bare vocabulary count; the ledger match inside claim sentences belongs to the factual review.",
  },
  {
    tier: 2, name: "intensifier", weight: 2, scope: "all", density_per_1000: 2, density_by_profile: { optin: 4, social: 4 },
    regex: /\bactually\b|\bexactly\b|\bevery single\b/gi,
    example: "exactly what you need, every single day",
    fix: "Cut.",
    note: "The one Tier 2 density tell that still separates: AI 3.65 vs human 1.08 per 1,000. Human p90: email 3.3, sales page 2.2, opt-in 4.7, social 3.9.",
  },
  {
    tier: 2, name: "anaphora_triad", weight: 2, scope: "structural", density_per_1000: 1.5,
    regex: null,
    example: "They skip it. They forget it. They regret it.",
    fix: "One plain sentence.",
    note: "Three or more consecutive sentences opening with the same word. Exempt in social formats (human threads 2.74 per 1,000, list style).",
  },
  {
    tier: 2, name: "generic_emotion", weight: 2, scope: "body", density_per_1000: 1,
    regex: /\b(?:frustrated|frustrating|overwhelmed|overwhelming|juggling|stressed out|burned out|burnt out|burnout)\b/gi,
    example: "overwhelmed by juggling it all",
    fix: "Replace with the consequence scene from a verbatim.",
    note: "Approximates \"generic emotion words as the only emotional content\" by density.",
  },
  {
    tier: 2, name: "unanswered_opener", weight: 2, scope: "structural", density_per_1000: 0,
    regex: null,
    example: "Imagine never worrying about dinner again.",
    fix: "Open on the specific instead: the scene, the number or the name from the research.",
    note: "An \"Imagine...\" or \"What if...\" opener whose next line carries no number, name, price or quote. A lone question is left alone: rule 22 wants a question the reader answers about their own situation, with no answer on the next line.",
  },
  {
    tier: 2, name: "its_not_x_its_y", weight: 2, scope: "all", density_per_1000: 1,
    regex: new RegExp(`\\b(?:it${A}s|this is|that${A}s|this isn${A}t|it isn${A}t) not (?:just |only |about )?[^.?!\\n]{1,60}[.;—–-]\\s*(?:It${A}s|It is|This is|That${A}s)\\b`, "gi"),
    example: "It's not a diet. It's a system.",
    fix: "Allowed once per 1,000 words when it corrects a belief the reader holds; otherwise state the thing.",
    note: "Human p95 0.0-0.14 per 1,000; fires on about 2% of human documents.",
  },
  {
    tier: 2, name: "not_this_that_clip", weight: 2, scope: "all", density_per_1000: 2,
    regex: /(?:^|[.!?]["”’)]?\s+)[A-Z][^.?!\n]{1,50}\. Not [^.?!\n]{1,40}\./gm,
    example: "Real food. Not powder.",
    fix: "One sentence with a subject and a verb.",
    note: "Human DR uses the clip (0.06 per 1,000 against 0.17 in AI drafts), so the threshold is looser than the \"It's not X. It's Y.\" rule.",
  },
  {
    tier: 2, name: "most_x_dont_because", weight: 2, scope: "all", density_per_1000: 0,
    regex: new RegExp(`\\b(?:don${A}t|doesn${A}t|didn${A}t|isn${A}t|aren${A}t|never|not) [^.?!\\n]{1,60}? because [^.?!\\n]{1,60}\\. (?:They|It|You|We|He|She) [^.?!\\n]{1,40} because\\b`, "gi"),
    example: "Most sellers don't fail because of effort. They fail because nobody checks their numbers.",
    fix: "A claim with a carrier.",
  },
  {
    tier: 2, name: "announced_turn", weight: 2, scope: "paragraph", density_per_1000: 0,
    regex: /(?:^|\n)\s*(?:This time|From now on|Now imagine|Imagine instead|But now|Instead,|Not anymore|Not this time|Never again)\b/g,
    example: "This time you show him pages that rank and the customers they bring.",
    fix: "The turn is the product's name, not a word that says things are about to change: name it, and say the result in the same breath.",
    note: "A paragraph that opens by announcing the change (\"This time\", \"From now on\", \"But now\", \"Instead,\") before anything has been named that makes the change. The owner read one as a transition that did not feel right; the promise it carries belongs with the product (rule 8).",
  },
  {
    tier: 2, name: "even_rhythm", weight: 2, scope: "structural", density_per_1000: 0,
    regex: null,
    example: "23 sentences, all 6 to 25 words; none under five, none past twenty-five",
    fix: "Let the lengths spread: a sentence of two or three words where he would say one, one that runs past twenty-five where the thought does.",
    note: "Every sentence of the piece between 5 and 25 words, in at least 120 words and ten sentences (twenty in an email, where human copy has fewer fragments). Fragments of four words or fewer are 29% of human sentences (social 32%, email 18%); human social copy's sentence-length CV is 0.70 (range 0.50 to 0.92), email 0.65. The owner's rejected post had 23 sentences, all 6 to 25 words, CV 0.37, and read sanitized. Words are counted between spaces, so \"72,300\" and \"don't\" are one each.",
  },
  {
    tier: 2, name: "repeated_paragraph_opener", weight: 2, scope: "structural", density_per_1000: 0,
    regex: null,
    example: "So: \"So you pick one marked easy, write...\" then \"So I built Legiit Keywords, an app...\"",
    fix: "Open the second paragraph on its own subject: cut the connective, or make the two paragraphs one.",
    note: "Two body paragraphs in a row opening on the same word (\"So... So...\", \"And... And...\"), each further repeat counted once. Articles, the first person (I, I'm, I've, I'd, I'll, we, my) and \"if\" are not counted: two \"If\" paragraphs are the two outcomes of a test the reader runs (Hopkins's water test). A subject or headline pasted as a line is no paragraph. Counted in social formats too, unlike anaphora_triad: the owner's post opened two paragraphs in a row on \"So\".",
  },
  {
    tier: 2, name: "reader_scene", weight: 2, scope: "structural", density_per_1000: 0,
    regex: null,
    example: "You pull two thousand keywords out of your keyword tool. You still don't know what the pages at the top say. You sit at your desk and choose one blind.",
    fix: "A specific inside the scene: the tool's name, the number it showed him, the page that outranked him; or a documented case with its name and number in place of the imagined day.",
    note: "A body paragraph after the opening with three or more sentences in a row opening on \"You\", \"You're\" or \"You've\" and no specific anywhere in it (no digit, currency sign, percent, quotation or capitalised word mid-sentence): the reader's imagined day told back to him. reader_scene_opener (§7.1 tell 14) reads line one; this reads the body. A paragraph that names a thing or a number passes.",
  },

  // ---- Tier 3: weight 1, never alone ----
  {
    tier: 3, name: "rather_than", weight: 1, scope: "all", density_per_1000: 6.67,
    regex: /\brather than\b/gi,
    example: "rather than guessing",
    fix: "Above two per 300 words, state the chosen thing alone.",
    note: "Demoted from Tier 2: the threshold is never reached by either corpus (human max 6.4, AI 0.03).",
  },
  {
    tier: 3, name: "label_colon_line", weight: 1, scope: "body", density_per_1000: 3,
    regex: /^\s*(?:[-*•]\s*)?[A-Z][A-Za-z' ]{2,40}:\s/gm,
    example: "Speed: get reports in minutes",
    fix: "A sentence with the claim and its carrier.",
    note: "The plain-text branch of analyze.py's bold_label_colon, demoted: \"Editor's note:\", speaker labels and FAQ labels are ordinary human copy (sales page p90 2.9 per 1,000). Exempt in social formats (threads 8.4).",
  },
  {
    tier: 3, name: "phrase_4o_era", weight: 1, scope: "all",
    regex: new RegExp(
      `\\bpicture this\\b|\\blet that sink in\\b|\\bno[- ]brainer\\b|\\bspoiler alert\\b|\\bfast[- ]forward\\b|\\blet${A}s dive in\\b|\\bdive in\\b|\\bthink of it (?:as|like)\\b|\\blet${A}s (?:be honest|face it|be real)\\b|\\bsay (?:goodbye|hello) to\\b|\\blook no further\\b|\\bwithout the fluff\\b|\\bno[- ]fluff\\b|\\bno (?:gimmicks|hype)\\b`,
      "gi",
    ),
    example: "Picture this: let that sink in.",
    fix: "Cut; carry the point with a specific.",
    note: "At or near zero in both corpora; kept on prior evidence. \"It's time to\" dropped (human 0.04, AI 0.00). \"Here's the kicker\", \"Here's the thing\", \"The result?\" and \"game-changer\" moved to the owner's list.",
  },
  {
    tier: 3, name: "marketing_vocab", weight: 1, scope: "all",
    regex: new RegExp(
      `\\bstreamlin(?:e|es|ed|ing)\\b|\\bstate[- ]of[- ]the[- ]art\\b|\\bsupercharge[sd]?\\b|\\bunparalleled\\b`,
      "gi",
    ),
    example: "a streamlined, state-of-the-art, supercharged solution",
    fix: "The mechanism, the number or the scene the word stands in for.",
    note: "The words the owner's list names (seamless, cutting-edge, delve, tapestry, testament, landscape, ever-evolving, \"in today's\") are Tier 1 there. \"transform\", \"empower\", \"effortless\", \"journey\" are genre markers of human self-development pages and are not scanned.",
  },
  {
    tier: 3, name: "hey_there_greeting", weight: 1, scope: "all",
    regex: /^(?:Hey|Hi) (?:there|friend)\b/gm,
    example: "Hey there,",
    fix: "The greeting from the voice profile, or the reader's name from the ESP.",
    note: "Human 0.01 per 1,000; AI 0.50.",
  },
  {
    tier: 3, name: "quick_question_opener", weight: 1, scope: "all",
    regex: /(?:^|[.!?]["”’)]?\s+)(?:Quick|Honest|Simple|Real) (?:question|answer|truth|talk)[:?]/gm,
    example: "Quick question: when did you last trust your numbers?",
    fix: "Ask the question.",
  },
  {
    tier: 3, name: "youve_tried", weight: 1, scope: "all",
    regex: new RegExp(`\\byou${A}ve (?:probably |already )?tried\\b`, "gi"),
    example: "You've probably tried meal kits.",
    fix: "Name the specific prior solution from the research.",
  },
  {
    tier: 3, name: "stop_verbing_opener", weight: 1, scope: "all",
    regex: /(?:^|[.!?]["”’)]?\s+)Stop [a-z]+ing\b/gm,
    example: "Stop guessing.",
    fix: "State what to do instead, with the mechanism.",
  },
  {
    tier: 3, name: "most_people_opener", weight: 1, scope: "all",
    regex: new RegExp(`(?:^|[.!?]["”’)]?\\s+)Most (?:people|[a-z]+s) (?:don${A}t|never|struggle|think|assume|spend|waste|fail|try|believe)\\b`, "gm"),
    example: "Most people never launch because...",
    fix: "A number from the research, or the reader's own verbatim.",
  },
  {
    tier: 3, name: "reassurance_adjective", weight: 1, scope: "body", density_per_1000: 0,
    regex: /\b(?:(?:one|a|an|the|this|that|these|those|our|my|some|several)\s+)?(?:real|actual|genuine|true|legit|legitimate|real[- ]world|real[- ]life)\s+(?:run|runs|result|results|example|examples|case|cases|client|clients|customer|customers|user|users|number|numbers|story|stories|data|test|tests|win|wins|proof|outcome|outcomes|people|business|businesses)\b/gi,
    example: "One real run was for Pull Shot Coffee.",
    fix: "Cut the adjective; the name, the date and the number say it was real.",
    note: "An assurance word in front of a proof noun (\"a real result\", \"actual results\", \"a genuine case\", \"a true story\"), with or without an article, vouches for proof that should stand on its own; a run with the client's name and a number needs no \"real\". The nouns are a closed list, so \"real estate\", \"real time\", \"true north\" and \"actual size\" are not matched.",
  },
  {
    tier: 3, name: "and_why_tail", weight: 1, scope: "body", density_per_1000: 0,
    regex: /,\s+(?:and|or)\s+(?:why|how|when|where|which)[.!?]/gi,
    example: "which pages to leave alone, and why.",
    fix: "Say the why (\"because page one is three shop pages with a cart\"), or end the list on its last item.",
    note: "A list that ends on a bare question word (\", and why.\", \", and how.\", \", or which.\") promises the reason and withholds it: the shape of the empty teaser (§7.1 structure), one clause long.",
  },
];

/** Listed for the admin UI; never scanned or penalised (§7 "Not tells"). Rates from the 899-document human corpus. */
export const NON_TELLS: { name: string; why: string }[] = [
  { name: "exclamation_marks", why: "Human DR 1.7 per 1,000 words (four-author corpus 6.1) against 0.25 in AI drafts." },
  { name: "ellipses", why: "Human DR 5.9 per 1,000 (financial e-letters 11.7) against 0.47." },
  { name: "all_caps_words", why: "Human DR 11.8 per 1,000 in 70% of documents; AI caps density is higher still." },
  { name: "fragments", why: "29% of human sentences are four words or fewer, against 23% in AI drafts." },
  { name: "dear_friend", why: "The classic salutation." },
  { name: "ps", why: "A second headline for the skimmer." },
  { name: "genre_vocabulary", why: "\"transform\", \"empower\", \"effortless\", \"journey\": human self-development pages 3.65 per 1,000, AI 0.03. The owner's list (§7.1) scores \"unlock\", \"elevate\", \"next level\" and the rest anyway." },
  { name: "superlatives_with_proof", why: "A superlative with its carrier is a claim, not a tell." },
  { name: "readability", why: "AI drafts read one to two grades easier than human copy on the corpus; the owner's reader is scrolling, so the FK grade is a format ceiling (rule 40: the sixth grade for a short piece, the eighth for a long one), not a tell." },
];

/** §7 overrides and calibration exemptions by format. */
export const FORMAT_OVERRIDES: Partial<Record<FormatId, { bold_leadins?: number; keep_watching?: number; exempt?: string[] }>> = {
  optin: { bold_leadins: 5 },
  order_form: { exempt: ["legal_boilerplate"] },
  upsell: { bold_leadins: 5 },
  vsl_long: { keep_watching: 1 },
  vsl_short: { keep_watching: 1 },
  organic_social: { exempt: ["anaphora_triad", "label_colon_line"] },
  tiktok_reels: { exempt: ["anaphora_triad", "label_colon_line"] },
};

/** The density threshold (per 1,000 words) a rule uses for a format, or undefined for a per-hit rule. */
export function densityThreshold(rule: TellRule, spec: FormatSpec): number | undefined {
  return rule.density_by_profile?.[DENSITY_PROFILES[spec.id]] ?? rule.density_per_1000;
}

/** Hits allowed before a density rule flags: floor(threshold × max(words, floor) / 1,000). */
export function densityAllowance(thresholdPer1000: number, words: number): number {
  return Math.floor((thresholdPer1000 * Math.max(words, DENSITY_FLOOR_WORDS)) / 1000);
}

// ---------------------------------------------------------------------------------------------------------------
// Text units
// ---------------------------------------------------------------------------------------------------------------

type UnitKind = "display" | "body" | "item";
interface Unit {
  text: string;
  kind: UnitKind;
  type: Block["type"];
  sectionId: string;
  item: number;
  /** an FAQ section or item: the buyer's questions, answered */
  faq: boolean;
  /** the block carried a ledger tag or NEEDS SOURCE mark (a quoted headline with one is a sourced quotation) */
  tagged: boolean;
  /** the text as written, ledger tags included (the opening rules strip them the way the measurement did) */
  raw: string;
  /** the block it came from */
  blockId: string;
}

export const DISPLAY_TYPES = new Set<Block["type"]>(["headline", "deck", "preheadline", "crosshead", "subject", "preview", "label", "button", "field"]);
const PROSE_TYPES = new Set<Block["type"]>(["paragraph", "beat", "hook", "slide", "caption", "cta", "ps", "greeting", "signoff", "recap", "price", "guarantee", "testimonial", "disclosure"]);

/** Strip ledger tags and the NEEDS SOURCE marker, keeping line structure (render.ts's stripLedger collapses newlines). */
function clean(text: string): string {
  return (text ?? "")
    .replace(LEDGER_TAG, "")
    .split(NEEDS_SOURCE_TAG).join(" ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** FAQ, objection and Q&A sections and roles: the buyer's questions, answered. */
const FAQ_RE = /\bfaqs?\b|frequently asked|\bobjections?\b|\bq ?& ?a\b|\bquestions\b/i;

function unitsOf(sections: Section[]): Unit[] {
  const out: Unit[] = [];
  for (const s of sections) {
    const item = sectionItemIndex(s.section_id);
    const faqSection = FAQ_RE.test(sectionBaseId(s.section_id).replace(/_/g, " ")) || FAQ_RE.test(s.title ?? "");
    for (const b of s.blocks) {
      const faq = faqSection || FAQ_RE.test((b.meta?.role ?? "").replace(/_/g, " "));
      const tagged = (raw: string) => new RegExp(LEDGER_TAG.source).test(raw) || raw.includes(NEEDS_SOURCE_TAG);
      const t = clean(b.text);
      if (t) out.push({ text: t, kind: DISPLAY_TYPES.has(b.type) ? "display" : "body", type: b.type, sectionId: s.section_id, item, faq, tagged: tagged(b.text ?? ""), raw: b.text ?? "", blockId: b.id });
      for (const i of b.items ?? []) {
        const it = clean(i);
        if (it) out.push({ text: it, kind: "item", type: b.type, sectionId: s.section_id, item, faq, tagged: tagged(i), raw: i, blockId: b.id });
      }
    }
  }
  return out;
}

const WORD_RE = /[A-Za-z0-9'’]+/g;
/** The word counter the density denominators use (analyze.py's token rule). */
export function countWords(text: string): number {
  return (text.match(WORD_RE) ?? []).length;
}

export function sentences(text: string): string[] {
  const t = text.replace(/\s*\n\s*\n\s*/g, " \n\n ");
  return t.split(/(?<=[.!?…]["”’)]?)\s+|\n\n/).map((p) => p.trim()).filter((p) => countWords(p) >= 1);
}

// ---------------------------------------------------------------------------------------------------------------
// Readability and cadence
// ---------------------------------------------------------------------------------------------------------------

/** Syllable estimate: vowel groups, minus silent endings, minimum one. Tokens with digits count one. */
export function syllables(word: string): number {
  if (/\d/.test(word)) return 1;
  let w = word.toLowerCase().replace(/[^a-z]/g, "");
  if (!w) return 0;
  if (w.length <= 3) return 1;
  w = w.replace(/(?:(?<![sc]h)[^laeiouyxsz]es|[^laeiouytd]ed|[^laeiouy]e)$/, "").replace(/^y/, "");
  const groups = w.match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 1);
}

/**
 * The grade the Hemingway app shows: the automated readability index (letters per word and words per sentence), which the
 * owner reads his copy by. Flesch-Kincaid counts syllables and read his rejected post two grades lower than Hemingway did.
 */
export function automatedReadabilityIndex(text: string): number | null {
  const words = text.match(WORD_RE) ?? [];
  const sents = sentences(text);
  if (words.length < 1 || sents.length < 1) return null;
  const letters = words.reduce((n, w) => n + w.replace(/[^A-Za-z0-9]/g, "").length, 0);
  return 4.71 * (letters / words.length) + 0.5 * (words.length / sents.length) - 21.43;
}

/** The grade Hemingway prints for an index: rounded to the nearest whole grade, never below 1. */
export function hemingwayGrade(ari: number): number {
  return Math.max(1, Math.round(ari));
}

export function fleschKincaidGrade(text: string): number | null {
  const words = text.match(WORD_RE) ?? [];
  const sents = sentences(text);
  if (words.length < 1 || sents.length < 1) return null;
  const syl = words.reduce((n, w) => n + syllables(w), 0);
  const grade = 0.39 * (words.length / sents.length) + 11.8 * (syl / words.length) - 15.59;
  return Math.round(grade * 10) / 10;
}

/** Coefficient of variation of sentence length in words; null under three sentences. */
export function sentenceLengthCV(text: string): number | null {
  const lens = sentences(text).map(countWords).filter((n) => n > 0);
  if (lens.length < 3) return null;
  const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
  const sd = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length);
  return Math.round((sd / mean) * 1000) / 1000;
}

// ---------------------------------------------------------------------------------------------------------------
// Structural counters (ported from analyze.py `constructions`)
// ---------------------------------------------------------------------------------------------------------------

const STOP_ING = new Set(
  "thing during morning evening something nothing anything everything bring king ring sing wing spring string ceiling feeling building meeting wedding marketing advertising writing shopping training including according regarding following pending notwithstanding being".split(" "),
);

function trailingParticiples(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/,\s+([a-z]{2,}ing)\b[^.?!\n]{0,80}[.?!]/g)) if (!STOP_ING.has(m[1])) out.push(m[0]);
  return out;
}

function anaphoraTriads(sents: string[]): string[] {
  const out: string[] = [];
  let prev: string | null = null, k = 0, start = 0;
  for (let i = 0; i < sents.length; i++) {
    const fw = (sents[i].split(/\s+/)[0] ?? "").toLowerCase().replace(/^["“*']+|["”*',.:;!?]+$/g, "");
    if (fw && fw === prev) k += 1;
    else {
      k = 1;
      prev = fw;
      start = i;
    }
    if (k === 3) out.push(sents.slice(start, i + 1).join(" "));
  }
  return out;
}

function hasSpecific(text: string): boolean {
  if (/\d|[$€£%]|["“”]/.test(text)) return true;
  const toks = text.split(/\s+/);
  for (let i = 1; i < toks.length; i++) {
    if (/^[A-Z][a-z]{2,}/.test(toks[i]) && !/[.!?]$/.test(toks[i - 1]) && toks[i] !== "I") return true;
  }
  return false;
}

/** "Imagine..." / "What if..." with no specific on the next line. A lone question is the reader's to answer (rule 22). */
function unansweredOpeners(bodyUnits: Unit[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < bodyUnits.length; i++) {
    const u = bodyUnits[i];
    if (!PROSE_TYPES.has(u.type) || u.type === "testimonial") continue;
    const sents = sentences(u.text);
    if (!sents.length) continue;
    const s0 = sents[0];
    if (!/^(?:imagine|picture this|what if|wouldn['’]?t it be)\b/i.test(s0)) continue;
    const answer = sents.length > 1 ? sents.slice(1).join(" ") : (bodyUnits[i + 1]?.text ?? "");
    if (!answer || !hasSpecific(answer)) out.push(s0);
  }
  return out;
}

/** What a reader counts as a word in a sentence: a run between spaces holding a letter or a digit ("72,300", "don't" and "touch-up" are one each). */
function spokenWords(sentence: string): number {
  return sentence.split(/\s+/).filter((t) => /[A-Za-z0-9]/.test(t)).length;
}

/**
 * The even rhythm: no sentence of `short` words or fewer and none past `long`, in a piece of at least `min_words` and
 * the profile's sentence floor. Fragments of four words or fewer are 29% of human sentences (social 32%, email 18%),
 * so the floor is ten sentences for social and the rest and twenty for email: about the same odds (one in fifty) of a
 * human piece with no fragment at each format's share.
 */
export const EVEN_RHYTHM = {
  min_words: 120,
  short: 4,
  long: 25,
  min_sentences: { email: 20, social: 10, optin: 10, page: 10, ad: 10 } as Record<DensityProfile, number>,
} as const;

/** The one-line statement of the lengths when every sentence sits between 5 and 25 words in a piece long enough for that to be unusual, else null. */
function evenRhythm(sents: string[], words: number, profile: DensityProfile): string | null {
  if (sents.length < EVEN_RHYTHM.min_sentences[profile] || words < EVEN_RHYTHM.min_words) return null;
  const lens = sents.map(spokenWords).filter((n) => n > 0);
  if (lens.length < EVEN_RHYTHM.min_sentences[profile]) return null;
  const min = Math.min(...lens), max = Math.max(...lens);
  if (min <= EVEN_RHYTHM.short || max > EVEN_RHYTHM.long) return null;
  return `${lens.length} sentences, all ${min} to ${max} words; none under five, none past twenty-five`;
}

/** Paragraph openers that repeat for a reason: articles, the first person, and "if" (two "If" paragraphs are the two outcomes of a test the reader runs). */
const FREE_OPENERS = new Set(["the", "a", "an", "i", "i'm", "i've", "i'd", "i'll", "we", "my", "if"]);

function openerOf(text: string): string {
  return (text.split(/\s+/)[0] ?? "").toLowerCase().replace(/’/g, "'").replace(/^["“*'(]+|["”*',.:;!?)]+$/g, "");
}

function headOf(text: string, n = 7): string {
  const w = text.trim().split(/\s+/);
  return w.length > n ? w.slice(0, n).join(" ").replace(/[,.;:]$/, "") + "..." : w.join(" ");
}

/**
 * Two body paragraphs in a row opening on the same word ("So... So..."); each further repeat counts once. A block of
 * another type between them breaks the run; a subject or headline pasted as a line is no paragraph; the first comment
 * of a social post is its own text.
 */
function repeatedParagraphOpeners(units: Unit[]): string[] {
  const out: string[] = [];
  let prev: { word: string; text: string } | null = null;
  for (const u of units) {
    const paragraph = u.kind === "body" && u.type === "paragraph" && sectionBaseId(u.sectionId) !== "first_comment" && !headlineLike(u.text, false);
    if (!paragraph) {
      prev = null;
      continue;
    }
    const word = openerOf(u.text);
    if (prev && word && word === prev.word && !FREE_OPENERS.has(word)) out.push(`${u.text.trim().split(/\s+/)[0]}: "${headOf(prev.text)}" then "${headOf(u.text)}"`);
    prev = { word, text: u.text };
  }
  return out;
}

const YOU_SENTENCE_RE = /^You(?:['’](?:re|ve))?\s+\S/;

/** A body paragraph after the piece's opening with three or more "You ..." sentences in a row and no specific in it: the reader's imagined day. One hit per paragraph, its first sentence as the example. */
function readerScenes(bodyUnits: Unit[], spec: FormatSpec): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of bodyUnits) {
    const piece = pieceOf(u, spec);
    const first = !seen.has(piece);
    seen.add(piece);
    if (first || u.kind !== "body" || u.type !== "paragraph") continue;
    const sents = sentences(u.text);
    let run = 0, longest = 0;
    for (const s of sents) {
      run = YOU_SENTENCE_RE.test(s) ? run + 1 : 0;
      if (run > longest) longest = run;
    }
    if (longest >= 3 && !hasSpecific(u.text)) out.push(sents[0]);
  }
  return out;
}

const CHECK_LINE_RE = /^\s*(?:[-*•]\s*)?[✓✔✅☑]/u;
const EMOJI_LINE_RE = /^\s*(?:[-*•]\s*)?(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})/u;

// ---------------------------------------------------------------------------------------------------------------
// The owner's list (§7.1): quotations, testimonials, proper nouns and the offer's own words are exempt
// ---------------------------------------------------------------------------------------------------------------

/** A display line that is one quotation and nothing else (a quoted headline). */
const WHOLE_QUOTE_RE = /^\s*(?:"[^"\n]+"|“[^”\n]+”)\s*$/;

/** A quotation, in double, curly or straight single quotes; a straight quote after a digit is an inch mark (6") and never opens one. */
const QUOTED_RE = /(?<!\d)"[^"\n]{1,600}"|“[^”\n]{1,600}”|‘[^’\n]{1,600}’|(?<![A-Za-z0-9])'(?=[^'\n]*\s[^'\n]*\s)[^'\n]{1,600}'(?![A-Za-z0-9])/g;

/**
 * Quotations of three words or more blanked to spaces (same length, so snippets stay aligned): a verbatim or quoted
 * source keeps its words. A quotation that ends a sentence leaves a period, so the next sentence still opens one.
 * Scare quotes and quoted labels ("free", "SEO expert") are the copy's own words and are scanned.
 */
export function blankQuotes(text: string): string {
  return text.replace(QUOTED_RE, (m) => {
    const inner = m.slice(1, -1);
    if (countWords(inner) < 3) return m;
    const blank = " ".repeat(m.length);
    const end = /[.!?](?=\s*$)/.exec(inner);
    return end ? blank.slice(0, 1 + end.index) + "." + blank.slice(2 + end.index) : blank;
  });
}

/** Function words: never an offer term, and never enough on their own to exempt a match. */
const STOP_WORDS = new Set(
  "a an and are as at be been but by for from has have here how in into is it its it's just more my no not of on only or our so than that the their them then there these they this those to too up very was we were what when where which who why will with you your yours".split(" "),
);

/** A crude stem, so "veneers" matches "veneer": a final "s" goes (not "ss"), and a final "'s". */
function stem(word: string): string {
  const w = word.toLowerCase().replace(/['’]s$/, "");
  return w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
}

/** Words of four letters or more from the offer's own name and product name, hyphenated parts included, function words left out: the literal words of what it sells. */
export function exemptTermsFrom(...names: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    for (const w of (n ?? "").toLowerCase().match(/[a-z][a-z'’-]{2,}/g) ?? []) {
      for (const part of [w, ...w.split("-")]) if (part.length >= 4 && !STOP_WORDS.has(part)) out.add(part);
    }
  }
  return Array.from(out);
}

/**
 * Marks an exempt term that is a word of the reader's own description as the user gave it ("readerword:office"),
 * beside the offer's own words. An opening made only of those words states the fact that puts the reader on the list
 * (docs/04 Section 9, the owner's rule of 2026-12-10), so tell 14 does not read it as his history told back to him.
 */
export const READER_WORD = "readerword:";
/** Words that carry no fact of their own in a line about the reader's state. */
const READER_FILLER = new Set("still yet now today currently also already own".split(" "));

/** The content words of the reader's description (who he is, his situation), as marked exempt terms. */
export function readerWordTerms(...facts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const f of facts) for (const w of (f ?? "").toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []) if (!STOP_WORDS.has(w)) out.add(READER_WORD + stem(w));
  return Array.from(out);
}

/**
 * Marks an exempt term that is one of the offer's own money amounts ("amount:399"), from its price, its terms and its
 * offer-term rows. A first sentence whose amounts are all the offer's own says the price to the reader as his terms
 * ("You pay $399 for the site and its hosting."), not a habit of his, so tell 14 does not read it as his life told back
 * to him. A sentence with any other figure in it ("You pay $200 a month for a tool you open twice.") still counts.
 */
export const OFFER_AMOUNT = "amount:";
/** A money amount: a currency sign before the figure, or a currency word after it. */
const MONEY_RE = /[$£€]\s?(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s?(?:dollars|usd|euros?|eur|pounds|gbp)\b/gi;

/** The money amounts in a text, as plain numbers ("$1,200.00" reads "1200"). */
export function moneyAmountsIn(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of (text ?? "").matchAll(MONEY_RE)) {
    const v = Number((m[1] ?? m[2] ?? "").replace(/,/g, ""));
    if (Number.isFinite(v)) out.push(String(v));
  }
  return out;
}

/** The offer's own money amounts, as marked exempt terms. */
export function offerAmountTerms(...texts: (string | null | undefined)[]): string[] {
  return Array.from(new Set(texts.flatMap((t) => moneyAmountsIn(t)).map((a) => OFFER_AMOUNT + a)));
}

/**
 * Marks for the people a piece that opens on the reader names (docs/04 Section 9), beside the offer's own words: the
 * reader's business or name as the user gave it in what he asked for ("readername:Rise Bakery"), the sender's first
 * name ("senderfirst:Chris"), his other names and his company ("sendername:Walker", "sendername:Superstar SEO"), and
 * what the user asked the sign-off to carry beside the first name ("signoff:Superstar SEO"). Kept as written, with
 * their capitals: the sender gate and the sign-off gate read them as names.
 */
export const READER_NAME = "readername:";
export const SENDER_FIRST = "senderfirst:";
export const SENDER_NAME = "sendername:";
export const SIGNOFF_ALSO = "signoff:";
const MARKS = [READER_STATE, READER_WORD, OFFER_AMOUNT, READER_NAME, SENDER_FIRST, SENDER_NAME, SIGNOFF_ALSO];
const isMarked = (t: string) => MARKS.some((m) => t.startsWith(m));

/** The offer's own words among the exempt terms: the marked terms are facts about the reader or the price, not names of what it sells. */
export function offerOwnWords(exemptTerms: string[]): string[] {
  return exemptTerms.filter((t) => !isMarked(t));
}

/** The exempt terms as the detector reads them: the offer's words stemmed, the marked terms as they are. */
function exemptSet(exemptTerms: string[]): Set<string> {
  return new Set(exemptTerms.map((t) => (isMarked(t) ? t : stem(t))));
}

/** The offer's own amounts among the detector's exempt terms, as plain numbers. */
function offerAmountsOf(exempt: Set<string> | null): string[] {
  return exempt ? Array.from(exempt).filter((t) => t.startsWith(OFFER_AMOUNT)).map((t) => t.slice(OFFER_AMOUNT.length)) : [];
}

/** A sentence made only of the reader's own description: every content word is one the user gave about him. */
function readerWordsOnly(sentence: string, exempt: Set<string>): boolean {
  const words = (sentence.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []).filter((w) => !STOP_WORDS.has(w) && !READER_FILLER.has(w));
  return words.length > 0 && words.every((w) => exempt.has(READER_WORD + stem(w)));
}

/** A match made only of the offer's own words ("landscape lighting" for a landscaper): one content word or more, every one an offer term. */
function offerWordsOnly(match: string, exempt: Set<string>): boolean {
  if (!exempt.size) return false;
  const words = (match.toLowerCase().match(/[a-z][a-z'’]*/g) ?? []).filter((w) => !STOP_WORDS.has(w));
  return words.length > 0 && words.every((w) => exempt.has(stem(w)));
}

/**
 * A line that reads as a headline: a display block's line, or a short line with no sentence end (a subject, an RSA
 * asset, a headline pasted as text). A body sentence full of names ("Ask Dana Reyes at Bright Smile Dental.") is not.
 */
export function headlineLike(line: string, display: boolean): boolean {
  return display || (!/[.!?]["”’)]?\s*$/.test(line.trim()) && countWords(line) <= 15);
}

/** A line set in Title Case (a headline, a subject line, an RSA asset): three in four of its longer words after the first are capitalised. */
export function isTitleCaseLine(line: string): boolean {
  const words = (line.match(/[A-Za-z][A-Za-z'’-]*/g) ?? []).slice(1).filter((w) => w.length >= 4);
  if (words.length < 2) return false;
  return words.filter((w) => /^[A-Z]/.test(w)).length / words.length >= 0.75;
}

function lineAt(text: string, index: number): { start: number; line: string } {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  const end = text.indexOf("\n", index);
  return { start, line: text.slice(start, end < 0 ? text.length : end) };
}

/** Before index there is a sentence end (a period, question or exclamation mark, an ellipsis or a colon, maybe closed by a quote mark or bracket), or only list markers and punctuation on the line. */
function opensSentence(text: string, index: number): boolean {
  const { start } = lineAt(text, index);
  const prefix = text.slice(start, index).replace(/^\s*(?:[-*•–]|\d+[.)])\s*/, "");
  if (!/[\p{L}\p{N}]/u.test(prefix)) return true;
  return /[.!?…:]["”’)\]]*$/.test(text.slice(0, index).replace(/\s+$/, ""));
}

const PRONOUN_I = /^I(?:['’](?:m|d|ll|ve|re))?$/;

/**
 * A capitalised word inside a match that does not open a sentence makes the match a proper noun ("the Realm app",
 * "Masters of the Universe"), not the word. Capitals say nothing about names in a Title Case display line (a headline,
 * a subject) or an all-caps line, and an all-caps word ("ROBUST", "IMHO") is never a name here.
 */
function isProperNoun(text: string, index: number, match: string, display: boolean): boolean {
  const { line } = lineAt(text, index);
  if ((headlineLike(line, display) && isTitleCaseLine(line)) || line === line.toUpperCase()) return false;
  for (const w of match.matchAll(/[A-Za-z][A-Za-z'’]*/g)) {
    const word = w[0];
    if (!/^[A-Z]/.test(word) || PRONOUN_I.test(word) || (word.length > 1 && word === word.toUpperCase())) continue;
    if (!opensSentence(text, index + (w.index ?? 0))) return true;
  }
  return false;
}

/** The sentence holding a match, and the part of it before the match. */
/** Where the sentence holding `at` starts: after the last line break or sentence punctuation before it. */
function sentenceStart(text: string, at: number): number {
  let s = 0;
  for (const m of text.slice(0, at).matchAll(/[.!?…]["”’)\]]*\s+|\n/g)) s = (m.index ?? 0) + m[0].length;
  return s;
}

function sentenceAround(text: string, start: number, end: number): { sentence: string; before: string } {
  let s = 0;
  for (const p of ["\n", ".", "!", "?"]) s = Math.max(s, text.lastIndexOf(p, start - 1) + 1);
  let e = text.length;
  for (const p of ["\n", ".", "!", "?"]) {
    const i = text.indexOf(p, end);
    if (i >= 0 && i < e) e = i;
  }
  return { sentence: text.slice(s, e), before: text.slice(s, start) };
}

/** A sound level or "quiet enough" next to "quietly": "runs quietly at 24 dB", "quietly enough to sleep". */
const SOUND_NEAR_QUIETLY_RE = /\bquietly\b(?:\s+\S+){0,3}?\s+(?:at\s+)?\d+(?:\.\d+)?\s?(?:dB|dBA|decibels?)\b|\b\d+(?:\.\d+)?\s?(?:dB|dBA|decibels?)\b(?:\s+\S+){0,3}?\s+quietly\b|\bquietly enough\b/i;
/** A machine that runs quietly is about sound: "it runs quietly all night". */
const OPERATES_QUIETLY_RE = /\b(?:runs?|running|ran|operates?|operating|hums?|spins?|purrs?|closes?|shuts?|glides?|rolls?|idles?|cools?|heats?|blows?|vibrates?|works?)\s+(?:\w+\s+)?quietly\b/i;
/** A cardiac or load stress test is the procedure itself, not the tell: medical words anywhere in the text, load words in the sentence. */
const MEDICAL_TEST_RE = /\b(?:heart|cardiac|cardio|cardiologist|treadmill|ekg|ecg|blood pressure|doctor|clinic|patients?|physician)\b/i;
const LOAD_TEST_RE = /\b(?:load|traffic|concurrent|requests?|servers?|users|uptime|bridge|beams?|pipes?|psi|welds?|steel|materials?)\b/i;
/** A concrete person or animal right before "in a ... costume": "every kid in a dinosaur costume". No pronouns. */
const PERSON_BEFORE_RE = /\b(?:kids?|child(?:ren)?|boys?|girls?|bab(?:y|ies)|toddlers?|guests?|dogs?|cats?|pets?|puppies|actors?|dancers?|performers?|students?|attendees?|players?|volunteers?)\s+$/i;
/** What people really dress up as: "kids dressed as superheroes". */
const COSTUME_AFTER_AS_RE = /\bas\s+(?:an?\s+|the\s+|their\s+|his\s+|her\s+)?(?:favou?rite\s+)?(?:superheroe?s?|pirates?|princess(?:es)?|santas?|elves|elf|witch(?:es)?|wizards?|zombies?|ghosts?|vampires?|cowboys?|astronauts?|dinosaurs?|characters?|clowns?|fairies|fairy|ninjas?|knights?|mermaids?|unicorns?|robots?|monsters?|animals?|bunn(?:y|ies)|pumpkins?)\b/i;
const MATERIAL_RE = /\b(?:porcelain|ceramic|composite|wood(?:en)?|oak|walnut|maple|cherry|teak|vinyl|leather|silicone|rubber|plastic|foil|paper|tissue|stone|marble|granite|quartz|metal|steel|alumini?um|brass|copper|glass|resin|laminate|acrylic|chocolate|sugar|pastry|gift|ribbon|bubble wrap)\b/i;

/**
 * Matches in the literal sense, not the tell: "runs quietly at 24 dB" is about sound; "kids dressed as superheroes",
 * "a porcelain veneer" and "a cardiac stress test" are what they say.
 */
const LITERAL_SENSE: Record<string, (sentence: string, match: string, before: string, text: string, exempt: Set<string>) => boolean> = {
  // the reader's own state, as the user gave it, is the fact that puts him on the list: rule 12 is about the product,
  // so a lack the clause gives the seller still counts ("We have no website yet."); one in a clause about the reader,
  // with the seller as the one who looked, does not ("We found no website for your business.")
  weakening_admission: (sentence, match, before, _text, exempt) => statesReader(match, exempt) && !sellersLackAt(sentence, before.length, match.length, exempt),
  quietly: (sentence) => !/\bin the background\b|\bbehind the scenes\b/i.test(sentence) && (SOUND_NEAR_QUIETLY_RE.test(sentence) || OPERATES_QUIETLY_RE.test(sentence)),
  pressure_test: (sentence, match, _b, text) => /\bstress[- ]?test/i.test(match) && (MEDICAL_TEST_RE.test(text) || LOAD_TEST_RE.test(sentence)),
  disguise_frame: (sentence, match, before) =>
    (/\bdress(?:ed|es|ing)\b/i.test(match) && COSTUME_AFTER_AS_RE.test(sentence.slice(sentence.indexOf(match) + match.length - 3))) ||
    (/\b(?:costumes?|wear(?:ing|s)?|wore)\b/i.test(match) && PERSON_BEFORE_RE.test(before)) ||
    (/\b(?:veneer|skin|wrapper|wrapped)\b/i.test(match) && MATERIAL_RE.test(sentence)),
};

/** Owner rules other than tells 11-13 (em dash, emoji, hashtag) leave quotations and testimonials alone. */
function quoteExempt(rule: TellRule): boolean {
  return !!rule.owner && !((rule.owner.tell ?? 0) >= 11);
}

interface OwnerHits {
  hit: Hit;
  /** hits per scanned text, for the per-piece stack */
  perText: number[];
}

/**
 * Words a rule claims from the start of its match when the match ends in a wildcard tail ("Here's how to ..." runs
 * on to the sentence's end): "Here's how to unlock seamless growth." is three tells, the windup and two words.
 */
const CLAIM_WORDS: Record<string, number> = { heres_the_windup: 3, three_beat_deep_third: 2, label_windup: 3, count_windup: 2, disguise_frame: 2, never_reveal: 2, aphorism_reframe: 3, corporate_filler: 2 };

/**
 * Scan the owner's regex rules in table order. A span one rule has counted is not counted again by a later rule, so
 * "Here's the hard truth:" is one tell, not two. Words skip proper nouns; every rule skips matches made only of the
 * offer's own words and matches in their literal sense.
 */
function scanOwnerRules(rules: TellRule[], texts: string[], exempt: Set<string>, originals: string[], display: boolean[], types: Block["type"][], items: boolean[] = []): Map<string, OwnerHits> {
  const claimed: [number, number][][] = texts.map(() => []);
  const windups: number[][] = texts.map(() => []);
  const out = new Map<string, OwnerHits>();
  for (const rule of rules) {
    const hit: Hit = { rule, count: 0, examples: [] };
    const perText = texts.map(() => 0);
    const re = new RegExp(rule.regex!.source, rule.regex!.flags.includes("g") ? rule.regex!.flags : rule.regex!.flags + "g");
    texts.forEach((t, ti) => {
      if (rule.skip_block_types?.includes(types[ti])) return;
      if (rule.scope === "paragraph" && (items[ti] || (types[ti] !== "paragraph" && types[ti] !== "hook"))) return;
      for (const m of t.matchAll(re)) {
        const lead = m[0].replace(/^[\s.!?:"”’)]+/, "").trimEnd();
        if (!lead) continue;
        const at = (m.index ?? 0) + m[0].indexOf(lead);
        const end = at + lead.length;
        if (rule.owner?.words && isProperNoun(t, at, lead, display[ti])) continue;
        if (offerWordsOnly(lead, exempt)) continue;
        const literal = LITERAL_SENSE[rule.name];
        if (literal) {
          const { sentence, before } = sentenceAround(t, at, end);
          if (literal(sentence, lead, before, t, exempt)) continue;
        }
        // a rule with a wildcard tail claims only its fixed head, so a tell inside the tail still counts on its own
        const head = CLAIM_WORDS[rule.name] ? (new RegExp(`^(?:\\S+\\s+){0,${CLAIM_WORDS[rule.name] - 1}}\\S+`).exec(lead)?.[0] ?? lead) : lead;
        const claimEnd = at + head.length;
        if (claimed[ti].some(([s, e]) => at < e && s < claimEnd)) continue;
        // tell 4 counts once a sentence: "Here's how it works, in three steps:" and "One more thing, in two steps:" are
        // one windup each, whichever of the tell's rules matched first
        if (rule.owner?.tell === 4) {
          const s = sentenceStart(t, at);
          if (windups[ti].includes(s)) continue;
          windups[ti].push(s);
        }
        claimed[ti].push([at, claimEnd]);
        perText[ti] += 1;
        hit.count += 1;
        if (hit.examples.length < 3) hit.examples.push(snippet(originals[ti] ?? t, at, lead.length));
      }
    });
    out.set(rule.name, { hit, perText });
  }
  return out;
}

const INSTRUCTION_START = /^(?:click|tap|call|read|open|get|grab|try|go|watch|see|join|book|reply|comment|hit|start|check|look|sign|download|scroll|send|text|e-?mail|visit|order|claim|pick|choose|write|count|ask|tell|keep|stop|take|use|put|find|add|make|do|don['’]t|let|please|contact|follow|subscribe|register|reach out|learn|discover|explore|type|drop|as always)\b/i;
/** "..., okay?" and "..., right?" check in with the reader; they are not a question the copy then answers. */
const TAG_QUESTION = /,\s*(?:okay|ok|right|huh|eh|yes|no|yeah|see|got it)\?+$/i;
/** The buyer's own question in the first person ("Can I cancel?", "What if I hate it?"): objection handling, not the tell. */
const BUYER_FIRST_PERSON = /\b(?:I|I['’](?:m|d|ll|ve)|my|me|mine)\b/;
const BUYER_QUESTION = /^(?:(?:and|but|so),?\s+)?(?:can|could|do|does|will|would|should|is|are|am|what if|how (?:do|much|long|soon|often|many)|when (?:do|will|can)|where (?:do|can))\b/i;
/** The narrator's own past ("So what did I do?") is the tell, whoever asks. */
const NARRATOR_PAST = /\b(?:did|was|had|were) I\b/i;
/** A question put to the reader ("Ready?", "Want the list?", "How many of your posts rank?", a trial close: "Is this making sense?"). */
const READER_DIRECTED = /\byou(?:r|rs|['’](?:re|ve|d|ll))?\b|\bmak(?:e|es|ing) sense\b|^(?:ready|interested|curious|need|prefer|new to|looking for|still (?:here|with me|reading)|want|sound (?:good|fair)|make sense|deal|agreed|questions)\b/i;

/** The copy asks and answers itself: "The result? More sales." "Why? Because..." "The fix? Use the score as a filter." */
function selfAnswered(q: string, a: string): boolean {
  if (!q.endsWith("?") || a.endsWith("?") || countWords(a) === 0 || a.startsWith("(")) return false;
  const qWords = countWords(q);
  const buyer = BUYER_FIRST_PERSON.test(q) && BUYER_QUESTION.test(q) && !NARRATOR_PAST.test(q) && !/^(?:because|I)\b/.test(a);
  if (qWords > 7 || TAG_QUESTION.test(q) || buyer) return false;
  // a question to the reader followed by what to do is a call to action ("Ready? Click below.")
  if (READER_DIRECTED.test(q) && INSTRUCTION_START.test(a)) return false;
  if (qWords <= 4 || /^because\b/i.test(a)) return true;
  return countWords(a) <= 20;
}

/** Body blocks where a repeat is the copy saying a point again; a CTA, a price, a guarantee or a disclosure may repeat the offer. */
export const REPEAT_SKIP = new Set<Block["type"]>(["cta", "button", "price", "guarantee", "disclosure", "field", "label", "testimonial", "caption", "ps"]);
const REPEAT_RUN = 5;
/**
 * Formats read in one sitting, where saying a point twice reads as filler. A long letter, a page or a video script
 * repeats its promise on purpose (calibration: 98% of human sales pages repeat a five-word run, a third of human
 * posts do), so the check runs on these families only.
 */
export const REPEAT_FAMILIES = new Set<FormatSpec["family"]>(["social", "ad", "email", "message"]);

/**
 * Runs of five words or more said again in another sentence of the body: "leave the decision to you" twice, "before
 * you spend a dollar on content" twice. Quotations are blanked first; a run needs two content words that are not
 * the offer's own name. Each sentence that repeats an earlier one is one hit, on its own text.
 */
function repeatedPhrases(units: { text: string; kind: UnitKind; type: Block["type"] }[], pieces: string[], exempt: Set<string>): { found: string[]; perText: number[] } {
  const perText = units.map(() => 0);
  const found: string[] = [];
  for (const p of repeatPairs(units, pieces, exempt)) {
    perText[p.later] += 1;
    if (found.length < 6) found.push(`"${p.run}…" again`);
  }
  return { found, perText };
}

/**
 * The repeats of a set of texts read as one piece, in reading order: each later text that says again a five-word run
 * of an earlier one, with the run and the text it first appeared in. The tell edit cuts or rephrases the later one.
 */
export function repeatedRuns(texts: { text: string; type: Block["type"]; piece?: string }[], exemptTerms: string[] = []): { later: number; first: number; run: string }[] {
  const units = texts.map((t) => ({ text: clean(t.text), type: t.type, kind: (DISPLAY_TYPES.has(t.type) ? "display" : "body") as UnitKind }));
  return repeatPairs(units, texts.map((t) => t.piece ?? "piece"), new Set(exemptTerms.map(stem)));
}

/**
 * Function words of the other languages the app writes in (Spanish, French, German, Portuguese, Italian), none of them
 * common in English copy: a piece where they pass this share of the words is not English, and the English stop list
 * would count its function words as content.
 */
const FOREIGN_FUNCTION_WORDS = new Set("de la que el los las y en una por con para del se lo les des et est du au aux une und der das ist nicht mit ich eine uma não il che di sono".split(" "));
const FOREIGN_SHARE = 0.08;

function repeatPairs(units: { text: string; kind: UnitKind; type: Block["type"] }[], pieces: string[], exempt: Set<string>): { later: number; first: number; run: string }[] {
  // piece + run (as stems, so "leaves the decision to you" repeats "leave the decision to you") -> the sentences it
  // occurs in, in order: [unit, sentence, the run as written there]
  const where = new Map<string, [number, number, string][]>();
  const scanned = units.map((u) => (u.kind === "display" || REPEAT_SKIP.has(u.type) ? [] : sentencesOf(blankQuotes(u.text)).map((x) => x.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}][\p{L}\p{N}']*/gu) ?? [])));
  // the stop list is English: a piece in another language would count its function words as content
  const share = new Map<string, [number, number]>();
  scanned.forEach((ss, ui) => ss.flat().forEach((w) => {
    const [foreign, all] = share.get(pieces[ui]) ?? [0, 0];
    share.set(pieces[ui], [foreign + (FOREIGN_FUNCTION_WORDS.has(w) ? 1 : 0), all + 1]);
  }));
  const english = (piece: string) => {
    const [foreign, all] = share.get(piece) ?? [0, 0];
    return all < 20 || foreign / all < FOREIGN_SHARE;
  };
  let sid = 0;
  scanned.forEach((ss, ui) => {
    if (!english(pieces[ui])) return;
    for (const words of ss) {
      sid++;
      const stems = words.map(stem);
      for (let i = 0; i + REPEAT_RUN <= words.length; i++) {
        const run = stems.slice(i, i + REPEAT_RUN);
        const content = run.filter((w, k) => !STOP_WORDS.has(words[i + k]) && !exempt.has(w));
        if (content.length < 2) continue;
        const key = `${pieces[ui]}\u0000${run.join(" ")}`;
        const list = where.get(key) ?? [];
        if (!list.some(([, s]) => s === sid)) list.push([ui, sid, words.slice(i, i + REPEAT_RUN).join(" ")]);
        where.set(key, list);
      }
    }
  });
  // one repeat per later sentence, however many runs it shares with however many earlier ones: the earliest first use
  // is the one it repeats
  const best = new Map<number, { later: number; first: number; firstSid: number; run: string }>();
  for (const occ of where.values()) {
    if (occ.length < 2) continue;
    const [firstUnit, firstSid] = occ[0];
    for (const [ui, s, written] of occ.slice(1)) {
      const seen = best.get(s);
      if (!seen || firstSid < seen.firstSid) best.set(s, { later: ui, first: firstUnit, firstSid, run: written });
    }
  }
  return Array.from(best.entries()).sort(([a], [b]) => a - b).map(([, p]) => ({ later: p.later, first: p.first, run: p.run }));
}

/**
 * "A keyword tool settles neither. … Legiit Keywords settles both.": a sentence that closes on "neither", "nothing" or
 * "none" answered within the next two sentences by the same verb closing on "both", "everything" or "all". A plain
 * comparison ("includes none of the templates … includes all 40, plus the brief builder") and a story ("I had
 * nothing … I had all the work") do not close on the quantifier, and pass.
 */
const SLOGAN_COUPLET_RE = /\b(?!(?:and|but|for|you|with|the|that|this|are|was|were|has|had|have|all|any|can|will|would)\b)(\w{3,}) (?:neither|nothing|none)(?: \w+){0,2}[.!]["”’)]?\s+(?:[^.!?\n]*[.!?]["”’)]?\s+){0,2}?[^.!?\n]*?\b\1 (?:both|everything|all)(?: \w+){0,2}[.!]/gi;
/** Blocks a couplet's halves may sit in: the prose, and a CTA or P.S. that answers it. */
const COUPLET_SKIP = new Set<Block["type"]>(["testimonial", "disclosure", "field", "label", "button"]);

/** Couplets across the texts of each piece, as [the text that answers, the text that opens, the matched lines]. */
export function sloganCoupletPairs(texts: { text: string; type: Block["type"]; kind?: UnitKind; piece?: string }[]): { later: number; first: number; match: string }[] {
  const out: { later: number; first: number; match: string }[] = [];
  const byPiece = new Map<string, number[]>();
  texts.forEach((u, i) => {
    if ((u.kind ?? (DISPLAY_TYPES.has(u.type) ? "display" : "body")) === "display" || COUPLET_SKIP.has(u.type)) return;
    byPiece.set(u.piece ?? "piece", [...(byPiece.get(u.piece ?? "piece") ?? []), i]);
  });
  for (const idx of byPiece.values()) {
    let joined = "";
    const starts: number[] = [];
    for (const i of idx) {
      starts.push(joined.length);
      joined += blankQuotes(clean(texts[i].text)) + "\n\n";
    }
    for (const m of joined.replace(/\n\n/g, "  ").matchAll(new RegExp(SLOGAN_COUPLET_RE.source, SLOGAN_COUPLET_RE.flags))) {
      const at = m.index ?? 0;
      const end = at + m[0].length;
      out.push({ later: idx[Math.max(0, starts.findLastIndex((st) => st < end))], first: idx[Math.max(0, starts.findLastIndex((st) => st <= at))], match: m[0].replace(/\s+/g, " ").slice(0, 160) });
    }
  }
  return out;
}

function sloganCouplets(units: { text: string; kind: UnitKind; type: Block["type"] }[], pieces: string[]): { found: string[]; perText: number[] } {
  const perText = units.map(() => 0);
  const found: string[] = [];
  for (const p of sloganCoupletPairs(units.map((u, i) => ({ ...u, piece: pieces[i] })))) {
    perText[p.later] += 1;
    found.push(p.match);
  }
  return { found, perText };
}

/** Sentences of a text: split after terminal punctuation followed by a space, so "$19.99" and "legiit.com" stay whole. */
function sentencesOf(text: string): string[] {
  return text.replace(/\n+/g, " ").split(/(?<=[.!?…]["”’)]?)\s+/).map((x) => x.trim()).filter(Boolean);
}

/**
 * Self-answered questions, per unit: a question of seven words or fewer answered by the next statement in the same
 * text, or a question that is a whole paragraph answered by the next paragraph of its section. FAQ sections and
 * roles are the buyer's questions and are skipped.
 */
function selfAnsweredQuestions(units: { text: string; kind: UnitKind; sectionId: string; faq: boolean }[]): { found: string[]; perText: number[] } {
  const found: string[] = [];
  const perText = units.map(() => 0);
  units.forEach((u, i) => {
    if (u.faq) return;
    const sents = sentencesOf(u.text);
    for (let k = 0; k + 1 < sents.length; k++) {
      if (selfAnswered(sents[k], sents[k + 1])) {
        found.push(`${sents[k]} ${sents[k + 1]}`);
        perText[i] += 1;
      }
    }
    const next = units[i + 1];
    // a question that is a whole paragraph, answered by the next paragraph (list items are each their own line)
    if (sents.length === 1 && u.kind === "body" && next && next.kind === "body" && !next.faq && next.sectionId === u.sectionId) {
      const a = sentencesOf(next.text)[0] ?? "";
      if (selfAnswered(sents[0], a)) {
        found.push(`${sents[0]} ${a}`);
        perText[i] += 1;
      }
    }
  });
  return { found, perText };
}

// ---------------------------------------------------------------------------------------------------------------
// The standard's examples are studied, never reproduced (CLAUDE.md): six words in a row from one fail the piece

/** Words as the copy guard compares them: lowercase, apostrophes straightened, punctuation dropped. */
function exemplarWords(text: string): string[] {
  return (text.toLowerCase().replace(/[\u2018\u2019\u201B\u2032]/g, "'").match(/[a-z0-9$%][a-z0-9$%']*/g) ?? []).map((w) => w.replace(/'+$/, ""));
}
const EXEMPLAR_RUN = 6;
const EXEMPLAR_COMMON = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "at", "for", "with", "by", "from", "it", "is", "was", "be", "are", "that", "this", "you", "your", "i", "we", "my", "our", "he", "his", "him", "they", "their", "them", "as", "if", "so", "but", "not", "no", "do", "does", "did", "have", "has", "had", "will", "would", "can", "could", "just", "all", "one", "what", "when", "how", "who", "me", "us", "its", "it's", "i'm", "you're"]);
/** The quoted examples a writer reads in docs/04: the Hooks paragraph of Section 3 and Section 11, each at most 60 words. */
export function exemplarSources(): string[] {
  const std = STANDARD_TEXT as unknown as Record<string, unknown>;
  const lead = String(std.LEAD_SELECTION ?? "");
  const texts = [lead.slice(Math.max(0, lead.indexOf("Hooks. Where the opening line"))), typeof std.EXEMPLARS === "string" ? std.EXEMPLARS : ""];
  const out: string[] = [];
  for (const t of texts) {
    // quotes pair in order: a short quoted word ("we.") is a pair of its own, never the start of a long one
    for (const m of t.matchAll(/"([^"\n]*)"/g)) {
      const n = exemplarWords(m[1]).length;
      if (n >= EXEMPLAR_RUN && n <= 60) out.push(m[1]);
    }
  }
  // the whole pieces the writer studies (prompts/exemplars), one sentence at a time
  for (const t of allExemplarTexts()) {
    for (const sentence of t.split(/(?<=[.!?])\s+|\n+/)) {
      const n = exemplarWords(sentence).length;
      if (n >= EXEMPLAR_RUN && n <= 60) out.push(sentence.trim());
    }
  }
  return out;
}
const EXEMPLAR_GRAMS: Map<string, string> = (() => {
  const grams = new Map<string, string>();
  for (const ex of exemplarSources()) {
    const w = exemplarWords(ex);
    for (let i = 0; i + EXEMPLAR_RUN <= w.length; i++) {
      const g = w.slice(i, i + EXEMPLAR_RUN);
      if (g.every((x) => EXEMPLAR_COMMON.has(x))) continue;
      if (!grams.has(g.join(" "))) grams.set(g.join(" "), ex);
    }
  }
  return grams;
})();

/** Each run of six or more words in a row that the text shares with an example in the standard, with the example. */
export function exemplarCopies(text: string): { words: string; exemplar: string }[] {
  const w = exemplarWords(text);
  const out: { words: string; exemplar: string }[] = [];
  let i = 0;
  while (i + EXEMPLAR_RUN <= w.length) {
    const ex = EXEMPLAR_GRAMS.get(w.slice(i, i + EXEMPLAR_RUN).join(" "));
    if (!ex) {
      i++;
      continue;
    }
    let j = i + EXEMPLAR_RUN;
    while (j < w.length && EXEMPLAR_GRAMS.has(w.slice(j - EXEMPLAR_RUN + 1, j + 1).join(" "))) j++;
    out.push({ words: w.slice(i, j).join(" "), exemplar: ex });
    i = j;
  }
  return out;
}

// The opening (§7.1 hooks): four rules over the opening lines of each piece
// ---------------------------------------------------------------------------------------------------------------
//
// Ported from the hook14 measurement (scratchpad hook14/measure.py): the engine's 45 hooks and 124 leads against 842
// human openings from social posts, emails, opt-ins, sales pages and direct mail. The sentence split, the word count,
// the regexes and the exemptions are measure.py's. Python's Unicode \w, \b, \s and \d are spelled out so the port
// fires on the openings the measurement counted (the hook15 calibration runs both on its data and compares).

const PY_W = String.raw`\p{L}\p{N}_`;
const PW = `[${PY_W}]`;
const PB = `(?:(?<=${PW})(?!${PW})|(?<!${PW})(?=${PW}))`;
const PY_S = String.raw`\t-\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000`;
const PS = `[${PY_S}]`;
const PD = String.raw`\p{Nd}`;
const py = (source: string, flags = "") => new RegExp(source, flags + "u");
const PY_SPACE = new Set<string>(["\t", "\n", "\v", "\f", "\r", " ", "\x1c", "\x1d", "\x1e", "\x1f", "\x85", "\xa0", "\u1680", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000"]);
for (let c = 0x2000; c <= 0x200a; c++) PY_SPACE.add(String.fromCharCode(c));

const PY_WS_RUN = py(`${PS}+`, "g");
const PY_STRIP = py(`^${PS}+|${PS}+$`, "g");
const pyStrip = (s: string) => s.replace(PY_STRIP, "");
const ABBR_RE = py(String.raw`${PB}(?:Mr|Mrs|Ms|Dr|St|vs|etc|e\.g|i\.e|U\.S|Inc|Co|No|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.$`);
const OPENING_SPLIT_RE = py(String.raw`(?<=[.!?…])["')\]]*${PS}+(?=["'(\[]?[A-Z0-9$])`);

/** measure.py `sentences`: whitespace collapsed; a split after . ! ? or … before a capital, a digit or $ (closing quotes and brackets go with the split); an abbreviation joins the next part. */
export function openingSentences(text: string): string[] {
  const t = pyStrip((text ?? "").replace(PY_WS_RUN, " "));
  if (!t) return [];
  const out: string[] = [];
  for (const p of t.split(OPENING_SPLIT_RE)) {
    if (out.length && ABBR_RE.test(out[out.length - 1])) out[out.length - 1] += " " + p;
    else out.push(p);
  }
  return out.map(pyStrip).filter(Boolean);
}

/** measure.py `words` and `wc`. */
const PY_WORD_RE = /[A-Za-z0-9$%][A-Za-z0-9'$%.,-]*[A-Za-z0-9%]|[A-Za-z0-9]/g;
const pyWordCount = (s: string) => (s.match(PY_WORD_RE) ?? []).length;

/** measure.py `cap`: line 1 capped at its first three sentences, the unit the line-1 rules read. */
export function openingHook(line1: string, n = 3): string {
  return openingSentences(line1).slice(0, n).join(" ");
}

const IRREG_PAST = new Set(
  "paid built bought sold spent got made picked sorted wrote ran took gave went saw did had sent signed set put found lost left kept told thought knew began chose hit quit cut let felt heard held brought caught taught fought won drove grew threw flew drew ate fell forgot been seen done gone given taken written chosen known grown shown begun read hired".split(" "),
);
const NOT_PAST = new Set("need needs feed seed bleed breed speed proceed exceed succeed embed shed bed red wed ted indeed".split(" "));

function pyStripChars(s: string, chars: string): string {
  let a = 0, b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

function isPast(word: string): boolean {
  const w = pyStripChars((word ?? "").toLowerCase(), ",.;:");
  return IRREG_PAST.has(w) || (w.endsWith("ed") && w.length > 4 && !NOT_PAST.has(w));
}

const FIRST_I_RE = py(`${PB}I${PB}|${PB}I'(?:m|ve|d|ll)${PB}`);
const FIRST_CI_RE = py(`${PB}(?:me|my|mine|myself|we|we're|we've|we'd|we'll|our|ours)${PB}`, "i");
const FIRST_US_RE = py(`${PB}us${PB}`);
const hasFirstPerson = (s: string) => FIRST_I_RE.test(s) || FIRST_CI_RE.test(s) || FIRST_US_RE.test(s);

/** A dated or placed moment: a reader action on record ("You signed up on Wednesday, November 26.") is not the scene. */
const TIME_ANCHOR_RE = py(
  `${PB}(?:yesterday|today|tonight|tomorrow|this (?:morning|afternoon|evening|week|weekend|month|year|past)|` +
    `last (?:night|week|weekend|month|year|spring|summer|fall|autumn|winter|time|quarter)|` +
    `${PD}+${PS}*(?:days?|weeks?|months?|years?|hours?)${PS}+ago|ago|recently|` +
    `(?:in|since|back in|by) (?:19|20)${PD}${PD}|(?:19|20)${PD}${PD}|` +
    `(?:january|february|march|april|june|july|august|september|october|november|december)|` +
    `(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|birthday|this past)${PB}`,
  "i",
);

// ---- reader_scene_opener (R1): the reader's own life narrated back to them
const PAST_WORD = `(?:(?!(?:${[...NOT_PAST].sort().join("|")})${PB})(?:${[...IRREG_PAST].sort().join("|")}|[A-Za-z]{3,}ed))${PB}`;
/** A past-tense verb that takes an object or a complement. */
const PAST_SLOT = `(?:(?:already|just|once|all|probably|still|even|finally)${PS}+)?(?<verb>${PAST_WORD})(?=${PS}+[${PY_W}$"'])`;
/** "Your keyword tool", never "Your data is" or "Your body can be". */
const YOUR_NP = `Your(?: (?!(?:is|are|was|were|has|have|had|can|could|will|would|should|may|might|must|be|been)${PB})[${PY_W}'-]+){1,3}`;
const YOU_OPEN_RE = py(`^(?:You(?:'ve| have| had)?|${YOUR_NP})${PS}+${PAST_SLOT}`);
const SCENE_PRESENT_VERBS = "(?:pay|pays|pick|picks|sort|sorts|buy|buys|spend|spends|send|sends|run|runs|choose|chooses|plan|plans|pull|pulls|hire|hires|brief|briefs|bill|bills|hand|hands|sell|sells|charge|charges)";
const YOU_PRESENT_RE = py(`^(?:You|${YOUR_NP})${PS}+(?:(?:already|just|still|even|probably)${PS}+)?${SCENE_PRESENT_VERBS}${PB}`);
/** "You've heard", "You've been told", "You've got": a belief the reader holds, not a scene. */
const R1_EXEMPT_RE = py(`^You(?:'ve| have)(?: (?:probably|already|all|just|likely|surely|undoubtedly))? (?:got|heard|been told)${PB}`);
const IF_SCENE_VERBS = "(?:pay|paid|pick|picked|sort|sorted|buy|bought|spend|spent|send|sent|run|ran|choose|chose|plan|planned|pull|pulled|hire|hired|brief|briefed|order|ordered|build|built|use|used)";
const IF_SCENE_RE = py(`^If (?:you(?:'ve| have)?${PS}+(?!ever${PB})(?:(?:already|just|still)${PS}+)?${IF_SCENE_VERBS}${PB}|your [${PY_W}' -]{1,30}? (?:is|was|are|were) )`);

const firstSentenceOf = (hook: string) => openingSentences(hook)[0] ?? "";

/**
 * A transaction on the seller's own record ("You bought the Pro plan.", "You left the plan in your cart.", "Your trial
 * ends Friday."): what a thank-you page, an upsell or a cart, onboarding or win-back email opens on, said from the
 * record, the way "You signed up for Slack back on Wednesday" is. Not a scene of the reader's past.
 */
const TRANSACTION_RE = py(
  `^(?:You(?:'ve| have)?(?: just| already)? (?:bought|ordered|purchased|signed up|registered|joined|subscribed|upgraded|downgraded|downloaded|booked|reserved|enrolled|canceled|cancelled|renewed|claimed|redeemed|started your|left${PB}[^.!?]*${PB}in your cart)${PB}|` +
    `Your (?:order|trial|payment|subscription|account|plan|download|booking|seat|spot|ticket|invoice|receipt|card|login|copy|report)${PB})`,
  "i",
);
/** The reader's motive narrated after the action ("to make data-driven decisions", "hoping it would rank"): the scene, not the record. */
const MOTIVE_RE = py(`${PB}(?:to (?!(?:your|the|my|our|this|that|these|those|a|an|it|us|me|them|him|her|you|page|step)${PB})[a-z]+|because|so (?:that|you)|hoping|thinking|expecting|believing|wanting|trying|figuring|assuming)${PB}`, "i");
/** The reader's own transaction with the seller, stated as the record (a confirmation, a reminder, a cart), not as a scene with a motive. */
const transactional = (s1: string) => TRANSACTION_RE.test(s1) && !MOTIVE_RE.test(s1);

function youPastOpen(hook: string): string | null {
  const s1 = firstSentenceOf(hook);
  if (R1_EXEMPT_RE.test(s1) || TIME_ANCHOR_RE.test(s1) || transactional(s1)) return null;
  const m = YOU_OPEN_RE.exec(s1);
  return m && isPast(m.groups?.verb ?? "") ? m[0] : null;
}

/** A sentence that holds a money amount, every one of them the offer's own: the price said to the reader as his terms. */
function offerPriceOnly(s1: string, offerAmounts: string[]): boolean {
  if (!offerAmounts.length) return false;
  const amounts = moneyAmountsIn(s1);
  return amounts.length > 0 && amounts.every((a) => offerAmounts.includes(a));
}

function youPresentSceneOpen(hook: string, offerAmounts: string[] = []): string | null {
  const s1 = firstSentenceOf(hook);
  if (TIME_ANCHOR_RE.test(s1) || transactional(s1) || offerPriceOnly(s1, offerAmounts)) return null;
  return YOU_PRESENT_RE.exec(s1)?.[0] ?? null;
}

function ifSceneOpen(hook: string): string | null {
  const s1 = firstSentenceOf(hook);
  if (TIME_ANCHOR_RE.test(s1) || transactional(s1)) return null;
  return IF_SCENE_RE.exec(s1)?.[0] ?? null;
}

/**
 * R1 on the hook (line 1 capped at three sentences): what matched, or null. `offerAmounts` are the offer's own money
 * amounts as plain numbers: a present-tense first sentence whose amounts are all among them is the price, not a scene.
 */
export function readerSceneOpener(hook: string, opts: { offerAmounts?: string[] } = {}): string | null {
  return youPastOpen(hook) || youPresentSceneOpen(hook, opts.offerAmounts) || ifSceneOpen(hook) || null;
}

// ---- closing_verdict (R2): the verdict that closes line 1
const NEG = "(?:never|didn't|doesn't|hasn't|haven't|won't|can't|couldn't|wasn't|isn't|nothing|nobody|no one|a single|not one)";
const NEG_RE = py(`${PB}${NEG}${PB}`, "i");
const VERDICT_SUBJECT = `(?:and |but |then |so )?(?:it|they|that|this|those ${PW}+|the ${PW}+|each one|a lot of them|most of them|your(?: [${PY_W}']+){1,2}|nobody|nothing)${PB}`;
const VERDICT_CLAUSE_RE = py(`(?:[,.;]${PS}+|${PB}and${PS}+|${PB}then${PS}+|${PB}but${PS}+)(${VERDICT_SUBJECT}[^,.;!?]{0,50}?${PB}${NEG}${PB}[^,.;!?]{0,60})[.!?]?$`, "id");
const VERDICT_SENTENCE_RE = py(`^(${VERDICT_SUBJECT}[^.!?]{0,50}?${PB}${NEG}${PB}.*)$`, "i");
const PRON_START_RE = py(`^(?:and |but |then |so )?(?:it|it's|they|they're|that|that's|this|those|then|nothing|nobody|none|neither|not one)${PB}`, "i");
const ELLIPTIC_RE = py(`${PB}(?:are|is|was|were|did|does|do|can|will|won't|doesn't|didn't)\\.$`, "i");
/** One thing presented as another, in measure.py's order. */
const REFRAME_RES = [
  py(`${PB}(?:feels|looks|sounds|seems) like${PB}[^.]*\\.${PS}+(?:it's|it is|that's|that is)${PB}`, "i"),
  py(`${PB}(?:was|were) never${PB}`, "i"),
  py(`${PB}(?:is|was|it's|that's) (?:how|where|why) [a-z]`, "i"),
  py(`${PB}the (?:most|real|only|biggest|worst) [${PY_W}' ]+ is the one${PB}`, "i"),
  py(`${PB}is half (?:of|the)${PB}|${PB}the missing half${PB}|${PB}only part of${PB}`, "i"),
  py(`,${PS}*not (?:whether|what|how|who|the|a|an)${PB}`, "i"),
  py(`${PB}(?:isn't|is not|wasn't|aren't)${PB}[^.]*[.;,]${PS}*(?:it's|it is|they're|that's)${PB}`, "i"),
];

/** The verdict closes line 1 after a setup: the last of two sentences or more, or a clause after ", and", ", then" or ", but" in the same sentence. */
function negativeVerdictEnd(hook: string): string | null {
  const ss = openingSentences(hook);
  if (!ss.length) return null;
  const last = ss[ss.length - 1];
  if (ss.length >= 2 && VERDICT_SENTENCE_RE.test(last) && pyWordCount(last) <= 14) return last;
  const m = VERDICT_CLAUSE_RE.exec(last);
  if (m && pyWordCount(m[1]) <= 14 && (m.indices?.[1]?.[0] ?? 0) > 0) return m[1];
  return null;
}

/**
 * R2 on the hook: what matched, or null. A line that already gives a number or the speaker states facts ("We pour 40
 * candles a week by hand. Each one is a soy blend that won't tunnel.", "I built the first version in 2019. It didn't
 * sell."), and a transaction on record is the reader's own account: their negative clause is a fact, not a verdict.
 * A reframe or an elliptic twist is the verdict whoever says it. (Measured: 0 of 45 engine hooks have a first person
 * word and 1 has a numeral, so this keeps the rule's catch.)
 */
export function closingVerdict(hook: string): string | null {
  const factual = /\p{Nd}/u.test(hook) || hasFirstPerson(hook) || transactional(firstSentenceOf(hook));
  const v = factual ? null : negativeVerdictEnd(hook);
  if (v) return v;
  const ss = openingSentences(hook);
  const last = ss[ss.length - 1] ?? "";
  const short = ss.length >= 2 && pyWordCount(last) <= 8;
  if (short && PRON_START_RE.test(last) && ((!factual && NEG_RE.test(last)) || REFRAME_RES.some((re) => re.test(hook)))) return last;
  return short && ELLIPTIC_RE.test(last) ? last : null;
}

// ---- slogan_rehook (R3): a "You + benefit verb" tagline with no number and no speaker
const BENEFIT_VERB = "(?:get|win|rank|find|keep|end up(?: with)?|land|grow|make|own|reach|beat|outrank)";
const TAGLINE_RE = py(`^You ${BENEFIT_VERB}${PB}(?!.*${PD})[^.]*${PB}(?:that|who|where|you can|you can't|your [${PY_W}']+ can|your [${PY_W}']+ can't|can't|worth|never)${PB}[^.]*\\.$`);

/** R3 on one sentence. */
export function isSloganRehook(sentence: string): boolean {
  return TAGLINE_RE.test(sentence) && !hasFirstPerson(sentence);
}

// ---- talking_tool (R4): a tool, score, list or export as the subject of a verb of saying, judging or giving
const TOOL_NOUN = "score|scores|rating|ratings|number|numbers|estimate|estimates|graph|graphs|chart|charts|data|list|lists|export|exports|tool|tools|report|reports|dashboard|dashboards|metric|metrics|algorithm|algorithms|app|software|spreadsheet|label|forecast|column|step|platform|filter";
const TOOL_GAP = `(?:${PS}+(?:in|on|from|of)${PS}+(?:[A-Z][${PY_W}-]*|your${PS}+${PW}+|the${PS}+${PW}+))?(?:${PS}+(?:that|which))?(?:${PS}+(?:still|already|never|also|only|just|even|always|often|really|probably))?`;
const SAY_VERB =
  "(?:said|says|told you|tells you|tell you|showed|shows|rated|rates|scored|decided|decides|decide|hides|hid|hide|" +
  "left you|leaves you|leave you|leaves that|leaves the|pointed to|pointed at|promised|promises|claimed|" +
  "picked|picks|chose|chooses|knows|knew|thinks|thought|wants|lied|lies|made it look|makes it look|" +
  "hands you|handed you|hand you|gives you|gave you|give you|sold you|sells you|bills you|billed you|rationed|" +
  "can't tell|cannot tell|can't pick|won't tell|doesn't tell|didn't tell|never looked|has never seen|never saw|" +
  "stops at|stopped at|stop at|looked fine|looked off|makes that call|made that call|make that call|" +
  "judges|judged|settles|warns|warned)";
const TALKING_TOOL_CACHE = new Map<string, RegExp>();

/** R4's pattern: the generic nouns, plus the offer's tool and metric names (the claims ledger's comparative rows) when given. */
export function talkingToolPattern(toolNames: string[] = []): RegExp {
  const key = toolNames.join("\u0000");
  let re = TALKING_TOOL_CACHE.get(key);
  if (!re) {
    const nouns = [TOOL_NOUN, ...toolNames.filter(Boolean).map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"))].join("|");
    re = py(`${PB}(?:${nouns})${PB}(?:'s)?${TOOL_GAP}${PS}+${SAY_VERB}${PB}`, "i");
    if (TALKING_TOOL_CACHE.size >= 64) TALKING_TOOL_CACHE.clear();
    TALKING_TOOL_CACHE.set(key, re);
  }
  return re;
}

export type OpeningTell = "reader_scene_opener" | "closing_verdict" | "slogan_rehook" | "talking_tool" | "unintroduced_product" | "unnamed_thing";
export const OPENING_TELLS: readonly OpeningTell[] = ["reader_scene_opener", "closing_verdict", "slogan_rehook", "talking_tool", "unintroduced_product", "unnamed_thing"];

/**
 * A thing referred to as if the reader already knew it, in the opening, before it is named (rule 40): "the list",
 * "your last list", "those ten pages", "the top ten". The determiner sits right on the noun (an optional everyday
 * adjective between); "your keyword list", "the list Semrush gave you" and "the ten pages that rank for it" name the thing (a naming word or a
 * defining clause) and never match. "The
 * number", "the score", "the report", "the export" and "the tool" belong to the metric, talking-tool and
 * unintroduced-product rules, and "the number" has too many plain uses ("before the number finished printing").
 */
const UNNAMED_RE = /\b(?:the|your|that|this|those|these) (?:(?:last|latest|same|whole|old|new|first|next|current|usual|monthly|weekly) )?(?:lists?|ten pages|top ten)\b(?! of\b)(?!['’]s)(?!\s+(?:that|which|already|ranking|sitting|on page one|on the first page|google|ahrefs|semrush|it gives|your (?:keyword )?tool))/gi;
/**
 * The product's name as the checks look for it in copy, in lower case. A name given with "the", "a", "an" or "your" in
 * front ("the 24-hour website") is looked for without that word, so copy that says "a 24-hour website" or "your
 * 24-hour website" still says the name. When one word would be left ("The System"), the name keeps its first word, or
 * "your system" would count as the name.
 */
export function productNameKey(name: string | null | undefined): string {
  const full = (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  const rest = full.replace(/^(?:the|a|an|your) /, "");
  return rest !== full && rest.includes(" ") ? rest : full;
}

/** Words that name the thing: the offer's own tool names (the caller's), the trade's plain names and the product. */
function namesTheThing(before: string, toolNames: string[], productName: string | null): boolean {
  const t = before.toLowerCase();
  const name = productNameKey(productName);
  if (name && t.includes(name)) return true;
  if (/\bkeyword (?:lists?|tools?|research|export)\b|\bseo tools?\b|\bresearch tools?\b|\b(?:ahrefs|semrush|ubersuggest|moz|google)\b|\bpage one\b|\bfirst page of google\b|\btop (?:ten|10) (?:results?|pages)\b/.test(t)) return true;
  return toolNames.some((n) => n && t.includes(n.toLowerCase()));
}

/**
 * R5 (§7.1 tell 18, rule 38): in the opening, before the product's name has appeared in it, "it" (or "this tool", "the
 * app", "the tool I use") is the actor of a verb of doing, or the product's work is pointed at: the reader is told what
 * "it" does before he is told what it is.
 */
const UNINTRODUCED_RE = /(?:^|[,;:]\s+|\b(?:then|so|and|but|because|when)\s+)(?:it|this (?:tool|app|software|service|product|plan)|the (?:tool|app|software|service|product))\s+(?:reads?|checks?|tells?|gives?|makes?|keeps?|writes?|decides?|picks?|returns?|finds?|shows?|builds?|sends?|hands?|judges?|scores?|skips?|briefs?|runs?|does|takes?|looks?|puts?|pulls?|lists?|ranks?|sorts?|flags?|marks?|grades?|rates?|drafts?|plans?|maps?)\b|\b(?:the|this) (?:tool|app|software|service|product) (?:i|we) (?:use|built|made|run)\b/i;

export interface OpeningMatch {
  tell: OpeningTell;
  /** the line of the opening it is on (0 is line 1) */
  line: number;
  /** what matched, as measure.py returns it */
  match: string;
  /** where the match starts in its line's text, or -1 when the rule read a sentence (find it) */
  at: number;
  /** the rule's first match in the opening, the one the detector counts; the others are more lines for the editor */
  first: boolean;
}

/**
 * measure.py's four rules on one opening, given as its lines from line 1 on (normalized text): R1 and R2 on line 1
 * capped at three sentences, R3 on lines 1-5, R4 on lines 1-3. With `all`, every R3 sentence and every R4 line is
 * returned, not only the first. `offerAmounts` (the offer's own money amounts) reach R1's price exemption.
 */
export function openingMatches(lines: string[], opts: { toolNames?: string[]; all?: boolean; productName?: string | null; offerAmounts?: string[] } = {}): OpeningMatch[] {
  const out: OpeningMatch[] = [];
  const hook = openingHook(lines[0] ?? "");
  const r1 = readerSceneOpener(hook, { offerAmounts: opts.offerAmounts });
  if (r1) out.push({ tell: "reader_scene_opener", line: 0, match: r1, at: -1, first: true });
  const r2 = closingVerdict(hook);
  if (r2) out.push({ tell: "closing_verdict", line: 0, match: r2, at: -1, first: true });
  let taglines = 0;
  lines.slice(0, 5).forEach((ln, i) => {
    for (const s of openingSentences(ln)) {
      if (!isSloganRehook(s) || (taglines > 0 && !opts.all)) continue;
      out.push({ tell: "slogan_rehook", line: i, match: s, at: -1, first: taglines++ === 0 });
    }
  });
  const re = talkingToolPattern(opts.toolNames);
  let tools = 0;
  lines.slice(0, 3).forEach((ln, i) => {
    const m = re.exec(ln);
    if (!m || (tools > 0 && !opts.all)) return;
    out.push({ tell: "talking_tool", line: i, match: m[0], at: m.index, first: tools++ === 0 });
  });
  // a thing leaned on before it is named: the text of the opening before the match must name it
  let unnamed = 0;
  let before = "";
  lines.slice(0, 5).forEach((ln, i) => {
    UNNAMED_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = UNNAMED_RE.exec(ln)) !== null) {
      const soFar = before + " " + ln.slice(0, m.index);
      if (namesTheThing(soFar, opts.toolNames ?? [], opts.productName ?? null)) continue;
      if (unnamed > 0 && !opts.all) break;
      out.push({ tell: "unnamed_thing", line: i, match: m[0], at: m.index, first: unnamed++ === 0 });
    }
    before += " " + ln;
  });
  const name = productNameKey(opts.productName);
  if (name) {
    let seenName = false;
    let pointed = 0;
    lines.slice(0, 5).forEach((ln, i) => {
      if (seenName) return;
      for (const s of openingSentences(ln)) {
        if (s.toLowerCase().includes(name)) {
          seenName = true;
          break;
        }
        const m = UNINTRODUCED_RE.exec(s);
        if (!m || (pointed > 0 && !opts.all)) continue;
        out.push({ tell: "unintroduced_product", line: i, match: m[0].trim(), at: -1, first: pointed++ === 0 });
      }
    });
  }
  return out;
}

/** Block types that are never a line of the opening: a preheadline, a label, a greeting, an email's subject and preview. */
const NOT_AN_OPENING_LINE = new Set<Block["type"]>(["preheadline", "label", "greeting", "subject", "preview"]);
/** A salutation written as a paragraph ("Hi Sam,", "Good morning Sam,", "Hey, quick one.", "Sam,"), skipped like a greeting block. */
const SALUTATION_RE = py(`^(?:(?:hi|hello|hey|dear|greetings|howdy|morning|afternoon|evening|good (?:morning|afternoon|evening|day))${PB}[^.!?]{0,40}[,:!.…]*|\\p{Lu}[\\p{L}'-]+(?: \\p{Lu}[\\p{L}'-]+)?[,:!])$`, "i");
/** Ledger tags and NEEDS SOURCE marks with the space before them (collect.py LEDGER). */
const OPENING_TAG_RE = py(`${PS}*(?:\\[\\[L:[^\\]]*\\]\\]|\\[\\[NEEDS SOURCE\\]\\])`, "g");

/** collect.py `norm_text` once the tags are out: curly quotes straightened, word joiners dropped, whitespace collapsed and stripped; with each character's index in the input. */
function openingNorm(text: string): { text: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  let space = -1;
  for (let i = 0; i < text.length; i++) {
    let c = text[i];
    if (c === "\u2060" || c === "\ufeff") continue;
    if (c === "\u2019" || c === "\u2018") c = "'";
    else if (c === "\u201c" || c === "\u201d") c = '"';
    if (PY_SPACE.has(c)) {
      if (space < 0) space = i;
      continue;
    }
    if (space >= 0 && out) {
      out += " ";
      at.push(space);
    }
    space = -1;
    out += c;
    at.push(i);
  }
  return { text: out, at };
}

/** A unit's text as the opening rules read it: tags out, quotations blanked (their words are the speaker's or the customer's), normalized. A testimonial holds its place and is never read. */
function openingLine(u: Unit): { base: string; text: string; at: number[] } {
  if (u.type === "testimonial") return { base: "", text: "", at: [] };
  const base = (u.raw ?? "").replace(OPENING_TAG_RE, "");
  const scanned = u.kind === "display" && !u.tagged && WHOLE_QUOTE_RE.test(u.text) ? base : blankQuotes(base);
  return { base, ...openingNorm(scanned) };
}

const isOpeningLine = (u: Unit) => u.kind !== "item" && u.type !== "testimonial" && !NOT_AN_OPENING_LINE.has(u.type) && !SALUTATION_RE.test(openingNorm((u.raw ?? "").replace(OPENING_TAG_RE, "")).text);

/**
 * The opening of each piece, as unit indexes from line 1 on: its first five lines in reading order and across
 * sections, from the lead section's first line when the piece has one (a sales letter's or an advertorial's lead,
 * never the headline above it; a social post's lead-in and the lines after it; a webinar presentation's open), else
 * from the piece's first line (an email's first body lines, a landing page's headline and subhead), the way the hooks
 * were measured (line 1 of every engine lead, the first five paragraphs of every human document). A preheadline, a
 * label, a greeting, a salutation, an email's subject and preview, a list's items and a testimonial are not lines. One
 * opening per piece (an email of a sequence, an ad of a set, a webinar's registration page, each reminder and the
 * presentation). A format whose opening is a set of separate assets (Google RSA's headlines) has none.
 */
function openingsOf(units: Unit[], spec: FormatSpec): { piece: string; lines: number[] }[] {
  if (itemShape(spec).kind === "blocks") return [];
  const lead = leadSectionId(spec);
  const byPiece = new Map<string, number[]>();
  units.forEach((u, i) => {
    if (!isOpeningLine(u)) return;
    const p = pieceOf(u, spec);
    byPiece.set(p, [...(byPiece.get(p) ?? []), i]);
  });
  return Array.from(byPiece, ([piece, all]) => {
    const from = Math.max(0, all.findIndex((i) => sectionBaseId(units[i].sectionId) === lead));
    return { piece, lines: all.slice(from, from + 5) };
  });
}

/** The owner's regex rules other than the opening's own, by family: words one of them already counts are never counted again by closing_verdict. */
function ownerRegexRules(spec: FormatSpec): TellRule[] {
  return TELLS.filter((r) => r.owner && r.regex && !(OPENING_TELLS as readonly string[]).includes(r.name) && (!r.families || r.families.includes(spec.family)));
}

/** True when an owner regex rule matches words of `text` between `from` and `to`. */
function claimedByOwnerRule(text: string, from: number, to: number, rules: TellRule[]): boolean {
  for (const r of rules) {
    const re = new RegExp(r.regex!.source, r.regex!.flags.includes("g") ? r.regex!.flags : r.regex!.flags + "g");
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      if (m[0].trim() && at < to && from < at + m[0].length) return true;
    }
  }
  return false;
}

interface OpeningHit {
  tell: OpeningTell;
  /** the unit the match is on, and the opening's line 1 */
  unit: number;
  opening: number;
  piece: string;
  match: string;
  example: string;
  /** the hit the detector counts: the rule's first in its opening */
  counted: boolean;
}

function openingHits(units: Unit[], spec: FormatSpec, toolNames: string[], productName: string | null = null, exempt: Set<string> | null = null): OpeningHit[] {
  const out: OpeningHit[] = [];
  const owned = ownerRegexRules(spec);
  for (const o of openingsOf(units, spec)) {
    const lines = o.lines.map((i) => openingLine(units[i]));
    for (const m of openingMatches(lines.map((l) => l.text), { toolNames, all: true, productName, offerAmounts: offerAmountsOf(exempt) })) {
      const l = lines[m.line];
      // in a piece that opens on the reader (docs/04 Section 9), the reader as the user described him, said back as his
      // state now, is the fact that puts him on the list; every other format reads tell 14 as it always has
      if (m.tell === "reader_scene_opener" && exempt && opensOnReader(spec) && readerWordsOnly(firstSentenceOf(openingHook(l.text)), exempt)) continue;
      const from = m.at >= 0 ? m.at : l.text.indexOf(m.match);
      const example = from < 0 || !m.match.length
        ? trimExamples([m.match])[0]
        : snippet(l.base, l.at[from], l.at[from + m.match.length - 1] + 1 - l.at[from]);
      // a reframe or a teaser that another owner rule already counts is one flaw, counted once (the editor still sees it)
      const twice = m.tell === "closing_verdict" && from >= 0 && claimedByOwnerRule(l.text, from, from + m.match.length, owned);
      out.push({ tell: m.tell, unit: o.lines[m.line], opening: o.lines[0], piece: o.piece, match: m.match, example, counted: m.first && !twice });
    }
  }
  return out;
}

/**
 * The opening tells of a draft for the tell edit: every line the four rules flag, on its block, with the opening's
 * line 1 and whether the hit is the one the detector counts (the rule's first in that opening).
 */
export function openingTellsIn(sections: Section[], spec: FormatSpec, opts: { toolNames?: string[]; productName?: string | null; exemptTerms?: string[] } = {}): { tell: OpeningTell; blockId: string; opening: string; piece: string; match: string; example: string; counted: boolean }[] {
  const units = unitsOf(sections);
  return openingHits(units, spec, opts.toolNames ?? [], opts.productName ?? null, opts.exemptTerms ? exemptSet(opts.exemptTerms) : null).map((h) => ({ tell: h.tell, blockId: units[h.unit].blockId, opening: units[h.opening].blockId, piece: h.piece, match: h.match, example: h.example, counted: h.counted }));
}

/** The nouns after which the word before is a metric's name ("difficulty number", "volume column"). */
const METRIC_HEADS = new Set("score scores rating ratings number numbers estimate estimates metric metrics column columns graph graphs chart charts forecast forecasts".split(" "));
/** A capitalised word that opens its sentence and is joined to the next name ("Ahrefs and Semrush", "Ahrefs, Semrush"). */
const LISTED_NAME_RE = /^(\p{Lu}[\p{L}\p{N}'’.&+-]*)\s*(?:,|&|\band\b|\bor\b)\s*\p{Lu}/u;

/**
 * The tools and metrics the offer's comparative ledger rows name, for R4's noun list: the capitalised names that do
 * not open a sentence (or that open one in a list of names) and the word before a metric noun ("difficulty" in
 * "a difficulty number"). Offer terms (role offer_term: plans compared with plans), dropped rows and the offer's own
 * words are left out.
 */
export function toolNamesFrom(claims: { claim_type: string; claim_text?: string | null; role?: string | null; user_decision?: string | null }[], exemptTerms: string[] = []): string[] {
  const exempt = new Set(exemptTerms.map(stem));
  const out = new Map<string, string>();
  const add = (w: string) => {
    const t = w.replace(/['’]s$/, "").replace(/[.'’&+-]+$/, "");
    if (t.length < 2 || t === "I" || STOP_WORDS.has(t.toLowerCase()) || exempt.has(stem(t)) || out.has(t.toLowerCase())) return;
    out.set(t.toLowerCase(), t);
  };
  for (const c of claims) {
    if (c.claim_type !== "comparative" || c.role === "offer_term" || c.user_decision === "drop" || !c.claim_text) continue;
    for (const s of sentencesOf(clean(c.claim_text))) {
      const toks = Array.from(s.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.&+-]*/gu), (m) => m[0]);
      const listed = LISTED_NAME_RE.exec(s);
      if (listed) add(listed[1]);
      toks.forEach((t, i) => {
        if (i > 0 && /^\p{Lu}/u.test(t)) add(t);
        const next = (toks[i + 1] ?? "").toLowerCase().replace(/[.,;:]+$/, "");
        if (METRIC_HEADS.has(next) && /^\p{Ll}/u.test(t) && t.length >= 4) add(t);
      });
    }
  }
  return Array.from(out.values());
}

// ---------------------------------------------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------------------------------------------

interface Hit {
  rule: TellRule;
  count: number;
  examples: string[];
  groups?: Record<string, string[]>;
}

function snippet(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 30);
  const end = Math.min(text.length, index + length + 50);
  let s = text.slice(start, end).replace(/\s+/g, " ").trim();
  if (start > 0) s = "…" + s;
  if (end < text.length) s = s + "…";
  return s.length > 160 ? s.slice(0, 157) + "…" : s;
}

function scanRegex(rule: TellRule, texts: string[]): Hit {
  const hit: Hit = { rule, count: 0, examples: [] };
  if (!rule.regex) return hit;
  for (const t of texts) {
    const re = new RegExp(rule.regex.source, rule.regex.flags.includes("g") ? rule.regex.flags : rule.regex.flags + "g");
    for (const m of t.matchAll(re)) {
      hit.count += 1;
      if (hit.examples.length < 3) hit.examples.push(snippet(t, m.index ?? 0, m[0].length));
    }
  }
  return hit;
}

function trimExamples(items: string[]): string[] {
  return items.slice(0, 3).map((i) => (i.length > 160 ? i.slice(0, 157) + "…" : i));
}

export interface TellFlagOut {
  tier: Tier;
  tell: string;
  weight: number;
  count: number;
  examples: string[];
  fix: string;
}

/**
 * The piece a unit belongs to, for the owner's stack: the whole draft, or in a multi-item format one item (an email
 * of a sequence) or the asset a fixed section belongs to: the role it is named for (a webinar reminder), else the
 * role sharing its first word (registration_*, presentation_*), else one piece for every fixed section (an RSA ad).
 */
function pieceOf(u: Unit, spec: FormatSpec): string {
  return pieceOfSection(u.sectionId, spec);
}

/** pieceOf for a section id: a suffixed section ("body#2", a cold email's "followup#1") is its own piece in any format. */
export function pieceOfSection(sectionId: string, spec: FormatSpec): string {
  const item = sectionItemIndex(sectionId);
  const base = sectionBaseId(sectionId);
  if (spec.piece_sections?.includes(base)) return `section:${base}#${item}`;
  if (item > 0) return `item:${item}`;
  if (!spec.multi_item) return "piece";
  const roles = spec.multi_item.item_roles ?? [];
  if (roles.includes(base)) return `asset:${base}`;
  const prefix = base.split("_")[0];
  return `asset:${roles.find((r) => r.split("_")[0] === prefix) ?? "fixed"}`;
}

/**
 * Run every rule over the units; returns flags (with allowances and density thresholds applied) and the score.
 * `toolNames` extends the talking-tool rule's nouns with the offer's own (toolNamesFrom); `openings: false` leaves the
 * four opening rules out, for a lone line that is no piece's opening (an idiom, a habit, a suggested rewrite).
 */
/** Words before "number", "score" and the rest that name no metric: everyday numbers, and function words, quantifiers and plain adjectives. */
const NOT_A_METRIC = "phone|account|serial|order|tracking|part|model|card|room|flight|plate|pin|case|ticket|invoice|reference|confirmation|policy|member|customer|house|street|lot|unit|page|issue|version|episode|chapter|table|seat|gate|line|box|lucky|round|even|odd|whole|small|large|big|record|high|low|right|wrong|the|a|an|of|and|or|with|without|by|for|from|in|on|to|at|as|their|your|my|his|her|its|our|these|those|some|any|no|more|most|few|many|each|every|this|that|two|three|four|five|ten|hundred|thousand|several|all|both|same|other|new|old|good|bad|best|worst|first|last|next|one|single|only|real|true|exact|final|total|full|half|same|different|bigger|smaller|higher|lower|better|worse";

/** The measures of the trade that make "number", "score" or "column" a metric's name. */
const METRIC_MODIFIERS = "difficulty|authority|competition|seo|domain|click|clicks|cpc|ctr|intent|relevance|quality|trust|spam|opportunity|potential|visibility|health|performance|engagement|conversion|bounce|density|popularity|citation|readability|serp|kd|da|dr|pa";
/** The trade's own names for its measures, which a cold reader would ask about. */
const METRIC_PHRASES = "search volume|keyword difficulty|domain authority|domain rating|page authority|url rating|trust flow|citation flow|click-through rate|clickthrough rate|conversion rate|bounce rate|cost per click|search intent|keyword intent|traffic potential|keyword density";

/** A word or phrase escaped for a pattern of its own. */
const escapeWord = (w: string) => w.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");

/** The long words and the report words as one pattern, longest phrase first so "in order to" wins over "order". */
export const LONG_WORD_RE: RegExp = new RegExp(`(?<![\\w-])(?:${[...PLAIN_WORDS.map(([w]) => w), ...REPORT_WORDS].sort((a, b) => b.length - a.length).map((w) => escapeWord(w) + (w.includes(" ") ? "" : "(?:s|es|d|ed|ing)?")).join("|")})(?![\\w-])`, "gi");

/**
 * A metric's name (§7.1 tell 22, rule 40): a modifier before a metric noun ("a difficulty number" in the singular after
 * an article or a possessive, so "six numbers" and "his own numbers" stay plain; "volume column", "quality score"), or a
 * metric word the offer's comparative ledger rows name (the lowercase entries of toolNamesFrom: "difficulty", "volume")
 * next to what marks it as a metric ("search volume", "keyword difficulty", "volume column").
 */
export function metricNamePattern(toolNames: string[] = []): RegExp {
  const metric = toolNames.filter((n) => n && n === n.toLowerCase() && /^[a-z][a-z-]+$/.test(n)).map((n) => n.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
  // a metric's name: a measure of the trade before the noun ("a difficulty number", "a quality score"), or the trade's
  // own phrase ("search volume", "keyword difficulty"); never a plain adjective ("the biggest number", "an ugly score")
  const head = `\\b(?:${METRIC_MODIFIERS}) (?:number|score|rating|column|metric|estimate|index|figure|count|data)s?\\b|\\b(?:${METRIC_PHRASES})\\b`;
  const own = metric.length ? `|\\b(?:search|keyword|keywords|traffic|domain|page|backlink|link|ranking)s? (?:${metric.join("|")})\\b|\\b(?:${metric.join("|")}) (?:score|number|column|data|metric|estimate|figure|count|rating)s?\\b` : "";
  return new RegExp(`${head}${own}`, "gi");
}

function detectTells(units: Unit[], spec: FormatSpec, words: number, exemptTerms: string[] = [], opts: { toolNames?: string[]; openings?: boolean; productName?: string | null } = {}): { flags: TellFlagOut[]; score: number; tier0: TellFlagOut[]; owner: number; ownerStack: number } {
  const ov = FORMAT_OVERRIDES[spec.id] ?? {};
  const allTexts = units.map((u) => u.text);
  // the owner's patterns and words skip quotations and testimonials (their words are kept as given)
  const ownerUnits = units.filter((u) => u.type !== "testimonial");
  // a display line that is one quotation with no source is the copy's own words in quote marks: it is scanned
  const ownerTexts = ownerUnits.map((u) => (u.kind === "display" && !u.tagged && WHOLE_QUOTE_RE.test(u.text) ? u.text : blankQuotes(u.text)));
  const ownerOriginals = ownerUnits.map((u) => u.text);
  const exempt = exemptSet(exemptTerms);
  const ownerScan = scanOwnerRules(TELLS.filter((r) => quoteExempt(r) && r.regex && (!r.families || r.families.includes(spec.family))), ownerTexts, exempt, ownerOriginals, ownerUnits.map((u) => u.kind === "display"), ownerUnits.map((u) => u.type), ownerUnits.map((u) => u.kind === "item"));
  const questions = selfAnsweredQuestions(ownerUnits.map((u, i) => ({ ...u, text: ownerTexts[i] })));
  const pieces = ownerUnits.map((u) => pieceOf(u, spec));
  const repeats = REPEAT_FAMILIES.has(spec.family) ? repeatedPhrases(ownerUnits, pieces, exempt) : { found: [], perText: ownerUnits.map(() => 0) };
  const couplets = sloganCouplets(ownerUnits, pieces);
  // a metric's name (§7.1 tell 22): built from the offer's metric words at scan time, per text, so the stack counts it; a quotation keeps its words
  const metricRule = TELLS.find((r) => r.name === "metric_name")!;
  const metricRe = metricNamePattern(opts.toolNames);
  const metricOn = !metricRule.families || metricRule.families.includes(spec.family);
  const metricMatches = ownerUnits.map((u, i) => (!metricOn || u.kind === "display" || u.type === "testimonial" || u.type === "disclosure") ? [] : (blankQuotes(ownerTexts[i]).match(metricRe) ?? []).map((m) => m.trim()));
  const metricPerText = metricMatches.map((m) => m.length);
  // a long word where the short one does (§7.1 tell 23): the plain-words table and the report words, per text, outside quotations
  const longRule = TELLS.find((r) => r.name === "long_word")!;
  const longOn = !longRule.families || longRule.families.includes(spec.family);
  const longMatches = ownerUnits.map((u, i) => (!longOn || u.kind === "display" || u.type === "testimonial" || u.type === "disclosure") ? [] : (blankQuotes(ownerTexts[i]).match(LONG_WORD_RE) ?? []).map((m) => m.toLowerCase()));
  const longPerText = longMatches.map((m) => m.length);
  // the opening's four rules: each counts once per opening (as measured), on the text its first match is in
  const opening = opts.openings === false ? [] : openingHits(units, spec, opts.toolNames ?? [], opts.productName ?? null, exempt);
  const ownerAt = new Map(ownerUnits.map((u, i) => [u, i] as const));
  const openingPerText = new Map<string, number[]>(OPENING_TELLS.map((t) => [t, ownerUnits.map(() => 0)]));
  for (const h of opening) {
    const at = ownerAt.get(units[h.unit]);
    if (h.counted && at !== undefined) openingPerText.get(h.tell)![at] += 1;
  }
  const ownerPerText = new Map<string, number[]>([...Array.from(ownerScan, ([name, o]) => [name, o.perText] as [string, number[]]), ["self_answered_question", questions.perText], ["repeated_phrase", repeats.perText], ["slogan_couplet", couplets.perText], ["metric_name", metricPerText], ["long_word", longPerText], ...openingPerText]);
  const bodyTexts = units.filter((u) => u.kind !== "display").map((u) => u.text);
  const paragraphTexts = units.filter((u) => u.kind === "body" && u.type === "paragraph").map((u) => u.text);
  const hedgeTexts = units.filter((u) => u.kind !== "display" && u.type !== "testimonial" && u.type !== "disclosure").map((u) => u.text);
  const bodyUnits = units.filter((u) => u.kind !== "display");
  const proseText = bodyUnits.map((u) => u.text).join("\n");
  const proseSentences = sentences(proseText);

  const hits: Hit[] = [];
  for (const rule of TELLS) {
    let hit: Hit;
    switch (rule.name) {
      case "hedge":
        hit = scanRegex(rule, hedgeTexts);
        break;
      case "em_dash": {
        const link = new RegExp(LINK_SOURCE, "gi");
        hit = scanRegex(rule, allTexts.map((t) => t.replace(link, (m) => " ".repeat(m.length))));
        break;
      }
      case "self_answered_question":
        hit = { rule, count: questions.found.length, examples: trimExamples(questions.found) };
        break;
      case "repeated_phrase":
        hit = { rule, count: repeats.perText.reduce((a, b) => a + b, 0), examples: trimExamples(repeats.found) };
        break;
      case "slogan_couplet":
        hit = { rule, count: couplets.perText.reduce((a, b) => a + b, 0), examples: trimExamples(couplets.found) };
        break;
      case "copied_exemplar": {
        const found = units.filter((u) => u.type !== "testimonial").flatMap((u) => exemplarCopies(u.text));
        hit = { rule, count: found.length, examples: trimExamples(found.map((f) => f.words)) };
        break;
      }
      case "metric_name":
        hit = { rule, count: metricPerText.reduce((a, b) => a + b, 0), examples: trimExamples(metricMatches.flat()) };
        break;
      case "long_word":
        hit = { rule, count: longPerText.reduce((a, b) => a + b, 0), examples: trimExamples(longMatches.flat()) };
        break;
      case "reader_scene_opener":
      case "closing_verdict":
      case "slogan_rehook":
      case "talking_tool":
      case "unintroduced_product":
      case "unnamed_thing": {
        const counted = opening.filter((h) => h.tell === rule.name && h.counted);
        hit = { rule, count: counted.length, examples: trimExamples(counted.map((h) => h.example)) };
        break;
      }
      case "self_posed_question_header": {
        hit = scanRegex(rule, bodyTexts);
        const qHeads = units.filter((u) => (u.type === "crosshead" || u.type === "deck") && /\?\s*$/.test(u.text)).map((u) => u.text);
        hit.count += qHeads.length;
        hit.examples = trimExamples([...hit.examples, ...qHeads]);
        break;
      }
      case "trailing_participle": {
        const found = trailingParticiples(proseText);
        hit = { rule, count: found.length, examples: trimExamples(found) };
        break;
      }
      case "anaphora_triad": {
        const found = anaphoraTriads(proseSentences);
        hit = { rule, count: found.length, examples: trimExamples(found) };
        break;
      }
      case "unanswered_opener": {
        const found = unansweredOpeners(bodyUnits);
        hit = { rule, count: found.length, examples: trimExamples(found) };
        break;
      }
      case "even_rhythm": {
        const found = evenRhythm(proseSentences, countWords(proseText), DENSITY_PROFILES[spec.id]);
        hit = { rule, count: found ? 1 : 0, examples: found ? [found] : [] };
        break;
      }
      case "repeated_paragraph_opener": {
        const found = repeatedParagraphOpeners(units);
        hit = { rule, count: found.length, examples: trimExamples(found) };
        break;
      }
      case "reader_scene": {
        const found = readerScenes(bodyUnits, spec);
        hit = { rule, count: found.length, examples: trimExamples(found) };
        break;
      }
      case "markdown_list_in_paragraph": {
        const found: string[] = [];
        for (const t of paragraphTexts) {
          let inRun = false;
          for (const line of t.split("\n")) {
            const isList = /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line);
            if (isList && !inRun) found.push(line);
            inRun = isList;
          }
        }
        hit = { rule, count: found.length, examples: trimExamples(found) };
        break;
      }
      default:
        hit = ownerScan.get(rule.name)?.hit ?? scanRegex(rule, rule.scope === "paragraph" ? paragraphTexts : rule.scope === "body" ? bodyTexts : allTexts);
    }
    hits.push(hit);
  }

  const flags: TellFlagOut[] = [];
  const tier0: TellFlagOut[] = [];
  const weightByTier: Record<Tier, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  let owner = 0;
  const ownerNames = new Set(TELLS.filter((t) => t.owner).map((t) => t.name));
  // the owner's Tier 1 hits per piece: two or more in one piece are the stack
  const stackByPiece = new Map<string, number>();
  const push = (f: TellFlagOut) => {
    flags.push(f);
    weightByTier[f.tier] += f.weight * f.count;
    if (f.tier === 0) tier0.push(f);
    if (ownerNames.has(f.tell)) owner += f.count;
  };

  for (const h of hits) {
    const r = h.rule;
    let count = h.count;
    if (count === 0) continue;
    if (ov.exempt?.includes(r.name)) continue;
    if (r.families && !r.families.includes(spec.family)) continue;
    if (r.name === "markdown_heading" && spec.allow_markdown_headings) continue;

    const perText = r.tier === 1 ? ownerPerText.get(r.name) : undefined;
    if (perText) {
      // free hits are per piece ("one buzzword is not a pile" holds for each email of a sequence)
      const byPiece = new Map<string, number>();
      perText.forEach((n, i) => n && byPiece.set(pieces[i], (byPiece.get(pieces[i]) ?? 0) + n));
      count = 0;
      for (const [piece, n] of byPiece) {
        const excess = n - (r.free_hits ?? 0);
        if (excess <= 0) continue;
        count += excess;
        stackByPiece.set(piece, (stackByPiece.get(piece) ?? 0) + excess);
      }
      if (count <= 0) continue;
      push({ tier: r.tier, tell: r.name, weight: r.weight, count, examples: h.examples, fix: fixFor(r.name, spec, r.fix) });
      continue;
    }

    if (r.name === "bold_leadin_bullet" && ov.bold_leadins) count -= ov.bold_leadins;
    if (r.name === "stay_with_me" && ov.keep_watching) count -= ov.keep_watching;
    if (r.free_hits) count -= r.free_hits;
    if (count <= 0) continue;

    const threshold = densityThreshold(r, spec);
    const excess = threshold === undefined ? count : count - densityAllowance(threshold, words);
    if (excess <= 0) continue;
    push({ tier: r.tier, tell: r.name, weight: r.weight, count: excess, examples: h.examples, fix: fixFor(r.name, spec, r.fix) });
  }

  // Tier 3 never scores alone.
  const raw = weightByTier[0] + weightByTier[1] + weightByTier[2] + (weightByTier[1] + weightByTier[2] > 0 ? weightByTier[3] : 0);
  const score = Math.round((raw * 300 / Math.max(words, SCORE_FLOOR_WORDS)) * 100) / 100;
  flags.sort((a, b) => a.tier - b.tier || b.weight * b.count - a.weight * a.count || a.tell.localeCompare(b.tell));
  return { flags, score, tier0, owner, ownerStack: Math.max(0, ...stackByPiece.values()) };
}

// ---------------------------------------------------------------------------------------------------------------
// Format hard gates
// ---------------------------------------------------------------------------------------------------------------

export type GateOp = "<=" | ">=" | "<" | ">" | "==" | "!=";
export interface ParsedGate {
  raw: string;
  scope: string;
  metric: string;
  op: GateOp | null;
  value: number | null;
}

/** Grammar: `scope.metric<op>number` (op in <= >= < > == !=) or `scope.flag` for a boolean metric that must be true. */
export function parseGate(raw: string): ParsedGate | null {
  const m = /^([a-z_]+)\.([a-z_][a-z0-9_]*)\s*(?:(<=|>=|==|!=|<|>)\s*(-?\d+(?:\.\d+)?))?$/.exec(raw.trim());
  if (!m) return null;
  return { raw, scope: m[1], metric: m[2], op: (m[3] as GateOp | undefined) ?? null, value: m[4] !== undefined ? Number(m[4]) : null };
}

interface MetricCtx {
  sections: Section[];      // the item's sections (or all sections for aggregate metrics)
  all: Section[];           // every section of the draft
  spec: FormatSpec;
  /** the product's name, for the metrics that read where it first appears; null when the caller has none */
  productName: string | null;
  /** the ledger rows' types by id, for the metrics that read what a quotation's tag points at; empty when the caller has none */
  claimTypes: Map<string, string>;
  /** the reader's and the sender's names from the offer's marked exempt terms, for the sender and sign-off gates; null when the caller has none */
  people: GatePeople | null;
}
type MetricValue = number | boolean | null;
/** A ledger row as a gate reads it: its id and its type. */
export interface GateClaim {
  id: string;
  claim_type?: string | null;
}
interface MetricDef {
  kind: "item" | "aggregate" | "advisory";
  note: string;
  /**
   * The limit as a person reads it, never an id or a section name: a noun phrase for a count ("form fields"), or a
   * whole sentence for a rule with no number ("A headline is set all in capitals."). `note` is what the writer and the
   * reviewers read.
   */
  plain?: string;
  /** For a share of the piece: the part it measures, said to a person ("The close"). */
  share?: string;
  /** True when the metric is meaningful on raw paragraphs (no block types); analyzeText evaluates only these. */
  text?: boolean;
  compute: (c: MetricCtx) => MetricValue;
}

const URL_RE = /https?:\/\/[^\s)\]]+|www\.[^\s)\]]+|\b[a-z0-9-]+\.(?:com|co|io|net|org|ai|app|me|us)\b(?:\/[^\s)\]]*)?/gi;
const MD_LINK_RE = /\[[^\]\n]+\]\((?:https?:\/\/)?[^)\s]+\)/g;
const LINK_BLOCKS = new Set<Block["type"]>(["cta", "button"]);
const SPOKEN_EXCLUDED = new Set<Block["type"]>(["caption", "label", "disclosure", "subject", "preview", "button", "field", "headline", "deck", "preheadline", "crosshead"]);

function blocks(sections: Section[]): { block: Block; section: Section }[] {
  const out: { block: Block; section: Section }[] = [];
  for (const s of sections) for (const b of s.blocks) out.push({ block: b, section: s });
  return out;
}
function textOf(b: Block): string {
  return [clean(b.text), ...(b.items ?? []).map(clean)].filter(Boolean).join("\n");
}
function wordsIn(bs: { block: Block }[]): number {
  return bs.reduce((n, { block }) => n + countWords(textOf(block)), 0);
}
function urlsIn(text: string): number {
  const md = (text.match(MD_LINK_RE) ?? []).length;
  const rest = text.replace(MD_LINK_RE, " ");
  return md + (rest.match(URL_RE) ?? []).length;
}
function linksIn(sections: Section[]): number {
  let n = 0;
  for (const { block } of blocks(sections)) {
    if (LINK_BLOCKS.has(block.type)) n += 1;
    else n += urlsIn(textOf(block));
  }
  return n;
}
/**
 * Links a reader can follow: a web address or a markdown link in any block's text, and a cta or button block that
 * carries a link target of its own (meta.href, meta.url or meta.link). A line that asks for a reply is not a link.
 */
function realLinksIn(sections: Section[]): number {
  let n = 0;
  for (const { block } of blocks(sections)) {
    const inText = urlsIn(textOf(block));
    const target = LINK_BLOCKS.has(block.type) && [block.meta?.href, block.meta?.url, block.meta?.link].some((v) => typeof v === "string" && v.trim().length > 0);
    n += inText || (target ? 1 : 0);
  }
  return n;
}
/** A section that is a piece of its own whatever its suffix (a cold email's follow-up): measured on its own, never with email one. */
function ownPiece(s: Section, spec: FormatSpec): boolean {
  return !!spec.piece_sections?.includes(sectionBaseId(s.section_id));
}
function maxChars(bs: { block: Block }[]): number | null {
  if (!bs.length) return null;
  return Math.max(...bs.map(({ block }) => clean(block.text).length));
}
function field(b: Block): string | undefined {
  return b.meta?.platform_field;
}
function inBase(s: Section, ...bases: string[]): boolean {
  return bases.includes(sectionBaseId(s.section_id));
}
function headlineBlocks(sections: Section[]) {
  return blocks(sections).filter(({ block }) => block.type === "headline" || field(block) === "headline");
}
function descriptionBlocks(sections: Section[]) {
  return blocks(sections).filter(({ block, section }) => field(block) === "description" || (inBase(section, "description", "descriptions") && (block.type === "paragraph" || block.type === "deck")));
}
function emojiBulletCount(sections: Section[]): number {
  let n = 0;
  for (const { block } of blocks(sections)) {
    for (const i of block.items ?? []) if (CHECK_LINE_RE.test(clean(i)) || EMOJI_LINE_RE.test(clean(i))) n += 1;
    if (!DISPLAY_TYPES.has(block.type)) for (const line of clean(block.text).split("\n")) if (CHECK_LINE_RE.test(line) || EMOJI_LINE_RE.test(line)) n += 1;
  }
  return n;
}
function itemIndexes(sections: Section[]): Set<number> {
  return new Set(sections.map((s) => sectionItemIndex(s.section_id)));
}
function distinctItems(sections: Section[]): number {
  return sections.length ? itemIndexes(sections).size : 0;
}
function normalise(t: string): string {
  return clean(t).toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * What an `item` metric is measured on: each item of the draft, in order, with a section that is a piece of its own
 * (a cold email's follow-up, suffixed or not) as a target after them. Email one is never counted with its follow-ups.
 */
function gateTargets(sections: Section[], spec: FormatSpec): Section[][] {
  const byKey = new Map<string, Section[]>();
  for (const s of sections) {
    const key = ownPiece(s, spec) ? `~${pieceOfSection(s.section_id, spec)}` : String(sectionItemIndex(s.section_id)).padStart(6, "0");
    byKey.set(key, [...(byKey.get(key) ?? []), s]);
  }
  return [...byKey.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, ss]) => ss);
}

// ---- a piece that opens on the reader (docs/04 Section 9: the owner's rule of 2026-12-10 for the cold email)

const AP = "['’]";
const SECOND_PERSON_RE = new RegExp(`\\b(?:you|your|yours|yourself|yourselves|you${AP}(?:re|ve|d|ll))\\b`, "i");
/**
 * The reader named only as one of a kind ("local businesses like yours", "owners like you", "shops such as yours"):
 * the sentence is still about the sender's trade. "Like" as a verb ("I'd like you to see it") is not one.
 */
const ONE_OF_A_KIND_RES = [
  /\b(?!(?:looks|seems|sounds|feels|is|was|does|has)\b)(?:[a-z]+s|people|folks|anyone|someone)\s+(?:just\s+|exactly\s+)?like\s+(?:you|yours)\b/gi,
  /\bsuch\s+as\s+(?:you|yours)\b/gi,
  /\b(?:including|like)\s+yours\b/gi,
];
/** True when the sentence has the reader in it as himself: "you", "your" or "yours", not as one of a kind. */
const namesReader = (s: string) => SECOND_PERSON_RE.test(ONE_OF_A_KIND_RES.reduce((t, re) => t.replace(re, " "), s));
const GREETING_RE = /^(?:(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b[^.!?\n]{0,30}?[,.!:]\s*)/i;
/** A sentence with a greeting in front of it taken off: "Hi, I'm Dana." reads "I'm Dana." A greeting alone reads empty. */
const ungreeted = (s: string) => (/^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))(?:\s+[A-Za-z'’.-]+){0,3}\s*[,.!:]?$/i.test(s.trim()) ? "" : s.replace(GREETING_RE, "").trim());
/** A capitalised word that is a name, never a word set in capitals ("OK"). */
const NAME_WORD = "[A-Z][a-z'’-]+";
const BUSINESS_NOUN = "(?:shop|company|agency|studio|firm|business|team|crew|practice|store|service|startup|outfit|office|consultancy)";
const ROLE_NOUN = "(?:founder|co-?founder|owner|co-?owner|ceo|cto|coo|president|director|head|manager|partner|principal|consultant|designer|developer|freelancer|specialist|expert|strategist|marketer|copywriter|agency)";
const NOT_A_NAME = "(?:Right|Over|Out|Down|Up|In|Around|Near|Nothing|Everything|Everyone|Nobody|Click|Start|Sign|Reply|Look|Come|Still|Not|Only|Just|Stay|Live|Work|Read|Get|See|From|Open|Closed|Here|Ready|Back|Glad|Happy|Sorry|Proud|Excited|Local|Available|Done|Able|Sure|Also|Always|Now|Never|Free|Busy|Hiring|Hello|Hi|Hey|Greetings|Thanks|Cheers|Best|Regards)";
/** Plural people who are not a name at the head of a sentence ("Customers from Tulsa, ..."). */
const NOT_A_SENDER = "(?:People|Customers|Owners|Folks|Shops|Businesses|Clients|Buyers|Users|Families|Drivers|Patients|Diners|Visitors|Callers|Homeowners|Locals|Neighbors|Neighbours|Parents|Most|Many|Some|All|Every|Each)";
/** A role word in any case ("founder", "Founder", "CEO"), for the forms that need the name's capital to stay a name. */
const ROLE_WORD = `(?:${"founder co-founder cofounder owner co-owner ceo cto coo president director manager partner principal consultant designer developer freelancer specialist expert strategist marketer copywriter".split(" ").flatMap((w) => [w, w[0].toUpperCase() + w.slice(1), w.toUpperCase()]).join("|")})`;
/** The sender says who he is: his name, his role or his company. Counted wherever it stands before the sign-off, with or without the reader in the sentence. */
const SELF_INTRO_RES: RegExp[] = [
  new RegExp(`\\b(?:I${AP}m|I am)\\s+${NAME_WORD}`),
  new RegExp(`\\b[Mm]y name(?: is|${AP}s)\\b`),
  new RegExp(`\\b(?:[Tt]his is|[Ii]t${AP}s|[Ii]t is)\\s+${NAME_WORD}(?:\\s+${NAME_WORD})?,?\\s+(?:from|at|with|of)\\b`),
  new RegExp(`^(?!${NOT_A_NAME}\\b)${NAME_WORD}(?:\\s+${NAME_WORD})?\\s+here(?:\\s+again\\b|\\s+(?:from|at|with|of)\\b|\\s*[,.!:;]|$)`),
  // "Chris from Superstar SEO, writing to you ...", "Chris at Acme here"
  new RegExp(`^(?!${NOT_A_NAME}\\b)(?!${NOT_A_SENDER}\\b)${NAME_WORD}(?:\\s+${NAME_WORD})?\\s+(?:from|at|with|of)\\s+${NAME_WORD}(?:\\s+(?:${NAME_WORD}|[A-Z&]{2,}))*\\s*(?:,|[.!:;]|$|\\s+here\\b)`),
  // "Chris Walker, founder of Superstar SEO, here."
  new RegExp(`^(?!${NOT_A_NAME}\\b)(?!${NOT_A_SENDER}\\b)${NAME_WORD}(?:\\s+${NAME_WORD})?,\\s+(?:(?:the|a|an|our|my)\\s+)?(?:[A-Za-z&-]+\\s+){0,2}?${ROLE_WORD}\\s+(?:of|at|for)\\s+[A-Z][^,.!?]{0,60}?(?:,?\\s+here\\b|\\s*[.!]?$)`),
  new RegExp(`\\b(?:I${AP}m|I am)\\s+(?:the|a|an)\\s+(?:[A-Za-z&-]+\\s+){0,3}${ROLE_NOUN}\\b`, "i"),
  new RegExp(`\\bI\\s+(?:run|own|founded|started|lead|head|manage)\\s+(?:${NAME_WORD}|(?:a|an|my|our|the)\\s+(?:[A-Za-z&-]+\\s+){0,4}${BUSINESS_NOUN}\\b)`),
  new RegExp(`\\bI\\s+work\\s+(?:at|for|with)\\s+${NAME_WORD}`),
  new RegExp(`\\b[Ww]e(?:${AP}re| are)\\s+(?:a|an|the)\\s+(?:[A-Za-z&-]+\\s+){0,4}${BUSINESS_NOUN}\\b`),
  // "We're Superstar SEO", "We are Acme Plumbing"
  new RegExp(`\\b[Ww]e(?:${AP}re| are)\\s+(?!${NOT_A_NAME}\\b)${NAME_WORD}`),
  new RegExp(`^At\\s+${NAME_WORD}(?:\\s+(?:${NAME_WORD}|[A-Z&]{2,}))*,?\\s+we\\b`),
];
/** "I'm a roofer in Tulsa.", "We're the people who ...": the sender described, with no reader in the sentence. */
const SELF_DESCRIPTION_RE = new RegExp(`^(?:I${AP}m|I am|We${AP}re|We are)\\s+(?:a|an|the)\\s+[A-Za-z]`);
const TEAM_NOUN = "(?:team|company|shop|crew|agency|studio|firm|business|partner|staff|office|guys|people)";
const FIRST_PERSON = `(?:I|We|(?:My|Our) ${TEAM_NOUN})`;
/** The sender as the subject of a clause after a joining word or a comma, where "we", "my team" and "our team" are lowercase; a lowercase "i" never counts. */
const FIRST_PERSON_JOINED = `(?:I|[Ww]e|(?:[Mm]y|[Oo]ur) ${TEAM_NOUN})`;
const SENDER_ADVERB = "(?:also|only|just|still|now|always|usually|often|mostly|mainly|personally|simply|typically)";
/** A clause whose subject is the sender, with its verb: "I build ...", "..., and we answer ...", "My team designs ...". */
const SENDER_CLAUSE_RE = new RegExp(`(?:^${FIRST_PERSON}|(?:[,;:]\\s+(?:(?:and|but|so|then|because|since|while)\\s+)?|\\s(?:and|but|so|because|since)\\s+)${FIRST_PERSON_JOINED})\\s+(?:${SENDER_ADVERB}\\s+)?([a-z]+)\\b`, "g");
/** Verbs that say what the sender thinks, wants or will do, never what he does for a living. */
const NOT_TRADE_VERBS = new Set("am is are was were be been have has had do does did will would can could may might should must shall don doesn didn won wouldn couldn haven hasn isn aren wasn shouldn know knows think thinks hope hopes want wants need needs mean means guess bet understand understands see sees get gets wonder doubt believe believes feel feels like likes love loves hate wish suppose imagine realize remember expect assume trust promise say says figure reckon apologize thank appreciate".split(" "));
/** Past forms that are also present forms ("I set up", "I cut", "I read"): read as the present here. */
const PRESENT_TOO = new Set("set put read hit quit cut let".split(" "));
/**
 * The sender's record in the perfect tense: a trade verb done to many or for someone ("I've built over 400 sites", "We
 * have helped shops in Tulsa for ten years"). Only trade verbs, and only with what they were done to or for: "I've kept
 * this short." is no credential.
 */
const CREDENTIAL_RE = new RegExp(`(?:^|[,;:]\\s+(?:(?:and|but|so|then|because|since|while)\\s+)?|\\s(?:and|but|so|because|since)\\s+)${FIRST_PERSON_JOINED}(?:${AP}ve|\\s+have|\\s+has)\\s+(?:(?:also|already|now|personally|long|since|just)\\s+)?(?:built|designed|helped|served|worked|run|made|fixed|installed|launched|created|delivered|written|managed|grown|done|shipped|repaired|trained|coached)\\b([^,;:.!?]*)`, "g");
/** Words that end in "s" and are no plural ("this", "always"). */
const NOT_PLURAL = new Set("this his its was has does is us yes less unless always perhaps sometimes thus plus across business".split(" "));
const isPluralWord = (w: string) => w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !NOT_PLURAL.has(w);
function credentialIn(s: string): boolean {
  for (const m of s.matchAll(new RegExp(CREDENTIAL_RE.source, "g"))) {
    const rest = m[1] ?? "";
    if (/\d/.test(rest) || /\b(?:hundreds|dozens|thousands|years|decades|for|with)\b/i.test(rest)) return true;
    if ((rest.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => isPluralWord(w) || w === "business" || w === "businesses")) return true;
  }
  return false;
}
/** A day or a time right after the verb: the clause is a step he will take, not what he does for a living. */
const SCHEDULED_RE = /^\s+(?:(?:[a-z]+\s+){0,3}?)(?:on\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|this week|next week|right away|straight away)\b/i;
/** The sender as the subject of the first words: "I ...", "We ...", "My ...", "Our ...". */
const SENDER_SUBJECT_RE = new RegExp(`^(?:I|I${AP}(?:m|ve|d|ll)|We|We${AP}(?:re|ve|d|ll)|My|Our)\\b`);

const introIn = (s: string) => !!s && SELF_INTRO_RES.some((re) => re.test(s));
function tradeIn(s: string): boolean {
  if (!s || namesReader(s)) return false;
  if (SELF_DESCRIPTION_RE.test(s) || credentialIn(s)) return true;
  for (const m of s.matchAll(new RegExp(SENDER_CLAUSE_RE.source, "g"))) {
    const verb = m[1];
    if (NOT_TRADE_VERBS.has(verb) || verb.endsWith("ing")) continue;
    if (isPast(verb) && !PRESENT_TOO.has(verb)) continue;
    // a step he will take on a day ("Reply yes, and we start Monday."): what happens next, not his trade
    if (SCHEDULED_RE.test(s.slice((m.index ?? 0) + m[0].length))) continue;
    return true;
  }
  return false;
}

/** The people a gate reads by name, from the marked exempt terms (draft/reader_facts.ts); null when the caller passed none. */
interface GatePeople {
  /** the reader's own business or name as the user gave it, as written */
  readerNames: string[];
  /** the words the user used of the reader, stemmed */
  readerWords: Set<string>;
  /** the sender's first name, as written */
  senderFirst: string | null;
  /** the sender's other names and his company, as written */
  senderNames: string[];
  /** what the user asked the sign-off to carry beside the first name */
  signoffAlso: string[];
}
function gatePeopleOf(exemptTerms: Iterable<string> | null | undefined): GatePeople | null {
  const terms = Array.from(exemptTerms ?? []);
  if (!terms.length) return null;
  const of = (mark: string) => terms.filter((t) => t.startsWith(mark)).map((t) => t.slice(mark.length)).filter(Boolean);
  return { readerNames: of(READER_NAME), readerWords: new Set(of(READER_WORD)), senderFirst: of(SENDER_FIRST)[0] ?? null, senderNames: of(SENDER_NAME), signoffAlso: of(SIGNOFF_ALSO) };
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name standing in a sentence as itself: "Rise Bakery", never inside another word. */
const holdsName = (s: string, name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(name)}(?![\\p{L}\\p{N}])`, "u").test(s);
/** Words that open a definite reference to the reader's business: "the bakery", "this business". */
const DEFINITE_RE = /\b(?:the|this|that)\s+((?:[a-z'’-]+\s+){0,2}[a-z'’-]+)/gi;

/**
 * True when the sentence names the reader's own business without "you": by the name the user gave it ("for Rise
 * Bakery"), or as "the" or "this" and a word the user used of him, one of them ("the bakery", not "the business owners").
 */
/** Words that end a noun phrase: "this short for busy owners" names no business. */
const PHRASE_END = new Set("for to of with in on at by from about and or but nor so is are was were be been has have had will would can could should may might do does did that which who than as if when while because".split(" "));

function namesHisBusiness(s: string, people: GatePeople): boolean {
  if (people.readerNames.some((n) => holdsName(s, n))) return true;
  for (const m of s.matchAll(DEFINITE_RE)) {
    const all = m[1].toLowerCase().split(/\s+/);
    const end = all.findIndex((w) => PHRASE_END.has(w));
    const words = end < 0 ? all : all.slice(0, end);
    const at = words.findIndex((w) => people.readerWords.has(stem(w)));
    if (at < 0) continue;
    // one business, not a class of them: "the bakery", never "the bakeries" or "the business owners"
    if (isPluralWord(words[at]) || (at + 1 < words.length && isPluralWord(words[at + 1]))) continue;
    return true;
  }
  return false;
}

/** What follows a name that is also a word when it opens a sentence as the word ("Will you ...", "Mark your ...", "Best of all"). */
const AS_A_WORD_RE = /^\s+(?:you|your|yours|we|i|he|she|they|it|the|a|an|this|that|my|our|his|her|of)\b/i;
/** True when the sentence opens on this one-word name read as a word: "Hope you're well" from a sender named Hope. */
const opensAsWord = (s: string, n: string) => !/\s/.test(n) && new RegExp(`^${escapeRe(n)}(?![\\p{L}\\p{N}])`, "u").test(s) && AS_A_WORD_RE.test(s.slice(n.length));

/**
 * True when the sentence opens on the sender's own name or company ("Superstar SEO builds ...", "Chris builds ..."). A
 * name said to the reader ("Chris, your shop ...") is his, and a name read as a word ("Will you ...") is no name.
 */
function opensOnSenderName(s: string, people: GatePeople): boolean {
  const opens = (n: string) => new RegExp(`^${escapeRe(n)}(?![\\p{L}\\p{N}])(?!['’]s\\b)`, "u").test(s) && !(new RegExp(`^${escapeRe(n)}\\s*,`).test(s) && namesReader(s)) && !opensAsWord(s, n);
  return [people.senderFirst, ...people.senderNames].some((n) => !!n && opens(n));
}

/**
 * True when the sentence names the sender's company or his last name, wherever it stands ("Your site comes from
 * Superstar SEO.", "Acme builds sites."), less a surname that opens the sentence as a word ("Best of all").
 */
function namesSender(s: string, people: GatePeople): boolean {
  const t = s.replace(/^[^\p{L}\p{N}]+/u, "");
  return people.senderNames.some((n) => holdsName(opensAsWord(t, n) ? t.slice(n.length) : t, n));
}

/**
 * Line one of a piece that opens on the reader is about the sender: he introduces himself or his trade, it opens on his
 * own name or company, or he is the subject of a sentence with no reader in it ("I'll keep this short."). With the
 * people on file, a sentence that names the reader's own business is about the reader ("I couldn't find a website for
 * Rise Bakery.").
 */
function lineOneOnSender(s: string, people: GatePeople | null): boolean {
  if (!s) return false;
  if (introIn(s) || tradeIn(s)) return true;
  if (people && opensOnSenderName(s, people)) return true;
  return SENDER_SUBJECT_RE.test(s) && !namesReader(s) && !(people && namesHisBusiness(s, people));
}
/** A sentence as the predicates read it: quotations out (their words are someone else's) and any greeting off the front. */
const prepared = (sentence: string) => ungreeted(blankQuotes(clean(sentence)).replace(/\s+/g, " ").trim());

/** The sender says who he is: "I'm Dana", "My name is", "This is Dana from", "Dana here", "I'm the founder of", "I run a shop", "We are a team", "At Acme, we". */
export function introducesSender(sentence: string): boolean {
  return introIn(prepared(sentence));
}

/** The sender's trade as a sentence of its own: his work in the present tense, his record, or what he is, with no reader in the sentence ("I build websites for local businesses."). */
export function describesSender(sentence: string): boolean {
  return tradeIn(prepared(sentence));
}

/**
 * Line one of a piece that opens on the reader fails when it is about the sender: he introduces himself, describes
 * his trade, or is the subject of a sentence with no reader in it ("I'll keep this short."). The sender as the subject
 * of a sentence about the reader passes ("I couldn't find a website for your business."). `exemptTerms`: the offer's,
 * with the reader's and the sender's names among them, when the caller has them.
 */
export function senderFirst(sentence: string, exemptTerms?: string[]): boolean {
  return lineOneOnSender(prepared(sentence), gatePeopleOf(exemptTerms));
}

const BEFORE_SIGNOFF = (b: Block) => b.type !== "subject" && b.type !== "preview" && b.type !== "signoff";
/** A sentence as the reader meets it: ledger tags off, and no space left where one stood before a period. */
const tidy = (s: string) => clean(s).replace(/\s+([.,;:!?])/g, "$1");
const MASK = "\u0001";
const DOUBLE_QUOTED_RE = /(?<!\d)"[^"\n]{1,600}"|“[^”\n]{1,600}”/g;

interface GateSentence {
  /** the sentence as the reader meets it */
  text: string;
  /** the same with its quotations taken out: the sender's own words */
  plain: string;
  /** its quotations of three words or more */
  quotes: string[];
  /** the ledger ids of the tags it carries, a tag after its period included */
  ids: string[];
}

/**
 * A block's text as sentences for the gates that read who is talking. A quotation of three words or more stays whole
 * inside its sentence, whatever periods it holds, and a ledger tag that follows a sentence's period belongs to it.
 */
function gateSentences(raw: string): GateSentence[] {
  const untagged = raw.replace(new RegExp(LEDGER_TAG.source, "g"), (m) => " ".repeat(m.length)).split(NEEDS_SOURCE_TAG).join(" ".repeat(NEEDS_SOURCE_TAG.length));
  const masked = untagged.replace(new RegExp(DOUBLE_QUOTED_RE.source, "g"), (q) => (countWords(q) < 3 ? q : MASK.repeat(q.length - 1) + (/[.!?…]["”]$/.test(q) ? "." : MASK)));
  const starts = [0, ...Array.from(masked.matchAll(/(?<=[.!?…]["”’)]?)\s+(?=\S)|\n+(?=\S)/g), (m) => (m.index ?? 0) + m[0].length)];
  const out: GateSentence[] = [];
  starts.forEach((from, i) => {
    const to = starts[i + 1] ?? raw.length;
    const text = tidy(raw.slice(from, to));
    if (!countWords(text)) return;
    out.push({
      text,
      plain: masked.slice(from, to).split(MASK).join(" ").replace(/\s+/g, " ").trim(),
      quotes: Array.from(untagged.slice(from, to).matchAll(new RegExp(DOUBLE_QUOTED_RE.source, "g")), (m) => m[0]).filter((q) => countWords(q) >= 3),
      ids: Array.from(raw.slice(from, to).matchAll(new RegExp(LEDGER_TAG.source, "g")), (m) => m[1].toLowerCase()),
    });
  });
  return out;
}
const blockGateSentences = (b: Block) => [b.text ?? "", ...(b.items ?? [])].flatMap(gateSentences);

/**
 * The sentences of one email that are about the sender before its sign-off: every self-introduction and every sentence
 * on his trade with no reader in it; with `emailOne`, also a first sentence the sender is the topic of.
 */
function senderLinesIn(sections: Section[], emailOne: boolean, people: GatePeople | null = null): string[] {
  const out: string[] = [];
  let first = emailOne;
  for (const { block } of blocks(sections)) {
    if (!BEFORE_SIGNOFF(block)) continue;
    for (const s of blockGateSentences(block)) {
      const p = ungreeted(s.plain);
      if (!p) continue;
      const lineOne = first && block.type !== "greeting";
      if (lineOne) first = false;
      if (introIn(p) || tradeIn(p) || (!!people && namesSender(p, people)) || (lineOne && lineOneOnSender(p, people))) out.push(s.text);
    }
  }
  return out;
}

/**
 * The opening rules' fixes for a piece that opens on the reader (docs/04 Section 9). The fixes every other piece reads
 * offer the speaker's own fact in the first person as a way in; here line one is the reader's state now, a fact of his
 * trade or a question, and the sender is never its topic. Each is said as the rule's parameters with no sentence from
 * another trade: the user and the reviser read it as the fix, and a model takes an example line for its pattern.
 */
const READER_FIRST_FIX: Record<string, string> = {
  reader_scene_opener: "Line one says his state now, as the user gave it (the fact that puts him on the list), or a fact true of everyone in his trade, or one question he answers in a word. The sender may say it as what he found when he looked for the reader's business. It is never his history told back to him, and never the sender's name, company, trade or story.",
  closing_verdict: "End line 1 on the fact, not a verdict on it: cut the closing 'It never...', ', and it never...', 'nothing', 'nobody', 'not a single' clause or sentence. Line one stays about the reader: his state now, a fact of his trade, or a question he answers in a word, never the sender's own count or story.",
  slogan_rehook: "Cut the slogan line: say the promise once, as what the reader gets and when, with a ledger fact in the same sentence and 'you' or 'your' in it.",
  talking_tool: "Make a person the subject: a tool shows a number; a person reads it, picks, pays or decides. In this piece that person is the reader or a customer of his, never the sender on his own.",
};

/** A rule's fix as a piece of this format reads it: the rule's own, or the reader-first wording where the format opens on the reader. */
export function fixFor(tell: string, spec: FormatSpec, own: string = TELLS.find((t) => t.name === tell)?.fix ?? ""): string {
  return opensOnReader(spec) ? READER_FIRST_FIX[tell] ?? own : own;
}

/** True when the format's pieces open on the reader: its spec carries the sender gate. */
export function opensOnReader(spec: FormatSpec): boolean {
  return spec.hard_gates.some((g) => parseGate(g)?.metric === "sender_first");
}
/** True when the format quotes and cites no stranger: its spec carries that gate. */
export function quotesNoStranger(spec: FormatSpec): boolean {
  return spec.hard_gates.some((g) => parseGate(g)?.metric === "stranger_quotes");
}

/**
 * Every sentence the sender gate counts, email one first and each follow-up after it; empty for a format without the
 * gate. `exemptTerms`: the offer's, with the reader's and the sender's names among them, as the gate reads them.
 */
export function senderFirstLines(sections: Section[], spec: FormatSpec, exemptTerms?: string[]): string[] {
  if (!opensOnReader(spec)) return [];
  const people = gatePeopleOf(exemptTerms);
  return gateTargets(sections, spec).flatMap((t) => senderLinesIn(t, !t.some((s) => ownPiece(s, spec)), people));
}

/** True when the first sentence of the text is about the sender (a greeting in front of it is skipped). */
export function opensOnSender(text: string, exemptTerms?: string[]): boolean {
  const first = gateSentences(text).map((s) => ungreeted(s.plain)).find(Boolean);
  return !!first && lineOneOnSender(first, gatePeopleOf(exemptTerms));
}

/** A closing word before the name ("Thanks,", "Best,"): no part of the name. */
const VALEDICTION_RE = /^(?:(?:thanks(?: again| so much| a lot)?|thank you|many thanks|cheers|best(?: wishes| regards)?|all the best|regards|kind regards|warm regards|warmly|sincerely|talk soon|speak soon|yours(?: truly)?|take care)\b[\s,.!:;–—-]*)+/i;

/** The words of a sign-off after any closing word ("Thanks, Chris" gives "Chris"). */
function signoffWords(text: string): string[] {
  const t = clean(text).replace(/\s+/g, " ").trim().replace(/^[-–—~\s]+/, "").replace(VALEDICTION_RE, "");
  return (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’&.-]*/gu) ?? []).map((w) => w.replace(/[.'’-]+$/, "")).filter(Boolean);
}

/**
 * True when a line reads as a sign-off: a closing word allowed ("Thanks,"), then a name of one to six words, each
 * capitalised ("of" and "and" aside), the first of them the sender's first name when it is on file (`exemptTerms`).
 */
export function signoffLike(text: string, exemptTerms?: string[]): boolean {
  const words = signoffWords(text);
  if (!words.length || words.length > 6) return false;
  if (!words.every((w) => /^[\p{Lu}\p{N}&]/u.test(w) || /^(?:of|and)$/.test(w))) return false;
  const first = gatePeopleOf(exemptTerms)?.senderFirst;
  return !first || words[0].toLowerCase() === first.toLowerCase();
}

function extrasOf(text: string, people: GatePeople | null): string[] {
  const words = signoffWords(text);
  const also = new Set((people?.signoffAlso ?? []).flatMap((p) => p.toLowerCase().split(/\s+/)));
  if (!people?.senderFirst) return words.slice(1).filter((w) => !also.has(w.toLowerCase()));
  const first = people.senderFirst.toLowerCase();
  return words.filter((w) => w.toLowerCase() !== first && !also.has(w.toLowerCase()));
}

/**
 * The words of a sign-off beyond the sender's first name (docs/04 Section 9): a last name, an initial, a title, a
 * company the user did not ask for. A closing word ("Thanks,") is set aside. With the sender's first name on file
 * (`exemptTerms`, draft/reader_facts.ts) the name is checked against it; without it the first word stands for it.
 */
export function signoffExtras(text: string, exemptTerms?: string[]): string[] {
  return extrasOf(text, gatePeopleOf(exemptTerms));
}

/** The words beyond the first name in the sign-off blocks of one email. */
function signoffExtrasIn(sections: Section[], people: GatePeople | null): number {
  return blocks(sections).filter(({ block }) => block.type === "signoff").reduce((n, { block }) => n + extrasOf(textOf(block), people).length, 0);
}

/** Every sign-off the sign-off gate counts, as written; empty for a format without the gate. */
export function signoffExtraLines(sections: Section[], spec: FormatSpec, exemptTerms?: string[]): string[] {
  if (!spec.hard_gates.some((g) => parseGate(g)?.metric === "signoff_extra")) return [];
  const people = gatePeopleOf(exemptTerms);
  return blocks(sections).filter(({ block }) => block.type === "signoff" && extrasOf(textOf(block), people).length > 0).map(({ block }) => textOf(block));
}

/**
 * The sentences of a text that introduce or describe the sender, wherever they stand in it: a note's example line, a
 * line a reviewer wants kept. `exemptTerms`: the offer's, so a sentence that names his company or his last name counts.
 */
export function senderLinesOf(text: string, exemptTerms?: string[]): string[] {
  const people = gatePeopleOf(exemptTerms);
  return gateSentences(text).filter((s) => {
    const p = ungreeted(s.plain);
    return !!p && (introIn(p) || tradeIn(p) || (!!people && namesSender(p, people)));
  }).map((s) => s.text);
}

/**
 * Line one of a piece that opens on the reader: the first sentence of email one before its sign-off, the greeting
 * skipped, with the block and the section that hold it. Null for a piece with no such sentence.
 */
export function lineOneOf(sections: Section[], spec: FormatSpec): { blockId: string; sectionId: string; text: string } | null {
  return firstLineIn(gateTargets(sections, spec).find((t) => !t.some((s) => ownPiece(s, spec))) ?? []);
}

function firstLineIn(piece: Section[]): { blockId: string; sectionId: string; text: string } | null {
  for (const { block, section } of blocks(piece)) {
    if (!BEFORE_SIGNOFF(block) || block.type === "greeting") continue;
    for (const s of blockGateSentences(block)) if (ungreeted(s.plain)) return { blockId: block.id, sectionId: section.section_id, text: s.text };
  }
  return null;
}

/** The first line of each piece of a draft (email one, then each follow-up), the same way: what an edit never turns toward the sender. */
export function firstLinesOf(sections: Section[], spec: FormatSpec): { blockId: string; sectionId: string; text: string }[] {
  return gateTargets(sections, spec).map(firstLineIn).filter((l): l is { blockId: string; sectionId: string; text: string } => !!l);
}

/**
 * The blocks of email one, before its sign-off, that say the reader's own state as the marked exempt terms hold it
 * ("no website"), with their type. Empty for a format that does not open on the reader, and for an offer whose reader
 * facts hold no such state.
 */
export function readerStateBlocks(sections: Section[], spec: FormatSpec, exemptTerms: string[]): { blockId: string; sectionId: string; type: Block["type"] }[] {
  if (!opensOnReader(spec)) return [];
  const emailOne = gateTargets(sections, spec).find((t) => !t.some((s) => ownPiece(s, spec))) ?? [];
  const out: { blockId: string; sectionId: string; type: Block["type"] }[] = [];
  for (const { block, section } of blocks(emailOne)) {
    if (block.type === "signoff") continue;
    if (keepsReaderState(clean([block.text ?? "", ...(block.items ?? [])].join("\n")), exemptTerms)) out.push({ blockId: block.id, sectionId: section.section_id, type: block.type });
  }
  return out;
}

/** True when the sentence speaks to the reader: it has "you" or "your" in the sender's own words (a quotation's are not his), not as one of a kind ("businesses like yours"). */
export function addressesReader(sentence: string): boolean {
  return namesReader(prepared(sentence));
}

/**
 * True when a line states the reader as the user gave him: it holds his state for this offer ("no website", from the
 * marked exempt terms), or it speaks to him and two of its words or more are words the user used of him. Such a line
 * is supported and is no invented observation (docs/04 Section 9); the test is for the reviewers' guards.
 */
export function statesReaderFact(text: string, exemptTerms: string[]): boolean {
  const exempt = exemptSet(exemptTerms);
  const own = blankQuotes(clean(text));
  if (readerStatesIn(own, exempt).length) return true;
  if (!namesReader(own)) return false;
  const words = new Set((own.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []).filter((w) => !STOP_WORDS.has(w) && !READER_FILLER.has(w)).map(stem));
  let shared = 0;
  for (const w of words) if (exempt.has(READER_WORD + w)) shared++;
  return shared >= 2;
}

/** Words a sender uses to say he looked for the reader's business and what he found there: they add no fact of their own. */
const LOOKED_WORDS = new Set("look looked looking search searched searching find found finding couldn't couldn’t can't can’t cannot could check checked online see saw seen come came nothing none one any got lack lacks lacking missing business hasn't hasn’t doesn't doesn’t don't don’t isn't isn’t".split(" "));

/**
 * True when a line states the reader as the user gave him and adds nothing to it: it passes `statesReaderFact`, it
 * holds no figure, and every other content word is one the user used of him or a word for looking and finding ("I
 * searched for your business and couldn't find a website."). A line with a detail beyond the fact (a page, a post, a
 * place the sender looked, a thing he noticed) is not: that detail is what a fact check flags.
 */
export function readerFactOnly(text: string, exemptTerms: string[]): boolean {
  if (!statesReaderFact(text, exemptTerms)) return false;
  const exempt = exemptSet(exemptTerms);
  const own = blankQuotes(clean(text));
  if (/\d/.test(own)) return false;
  const state = new Set<string>();
  for (const t of exempt) if (t.startsWith(READER_STATE)) for (const w of t.slice(READER_STATE.length).match(/[a-z][a-z'’-]*/g) ?? []) state.add(stem(w));
  const words = (own.toLowerCase().match(/[a-z][a-z'’-]*/g) ?? []).filter((w) => !STOP_WORDS.has(w) && !READER_FILLER.has(w));
  return words.every((w) => exempt.has(READER_WORD + stem(w)) || state.has(stem(w)) || LOOKED_WORDS.has(w) || w === "i" || /^i['’]/.test(w));
}

// ---- a cold email quotes and cites no stranger (docs/04 Section 9)

/** A place strangers talk, named as the source of a line. A thing of the reader's own ("your Yelp page") is taken out first. */
const STRANGER_PLACE_RE = /\b(?:reddit|subreddits?|redditors?|quora|forums?|message boards?|top comment|comment sections?|commenters?|reviewers?|(?:a|an|one|another|that|some)\s+(?:[a-z]+\s+){0,2}(?:threads?|review sites?|facebook groups?|online reviews?))\b/i;
/** Review and social sites, named as a place people talk. */
const PLATFORM = "(?:facebook|yelp|trustpilot|capterra|g2|google reviews?|nextdoor|tiktok|twitter|instagram|linkedin|youtube|tripadvisor|thumbtack|houzz|angi|angie['’]?s list|quora|reddit)";
const READER_OWN_RE = new RegExp(`\\byour\\s+(?:own\\s+)?(?:[A-Za-z]+\\s+){0,2}(?:reddit|subreddit|forum|thread|comments?|reviews?|reviewers?|posts?|page|customers?|clients?|followers?|fans?|regulars?)s?(?:\\s+(?:on|in)\\s+${PLATFORM})?\\b`, "gi");
/** An unnamed person as the source: "one owner wrote", "a customer online said", "as one shop owner put it". "A customer says yes to a shop with photos" is what a customer does, not a source. */
const UNNAMED_SOURCE_RE = /\b(?:one|an?|another|some|a few|several)\s+((?:[A-Za-z-]+\s+){0,3}?)([A-Za-z-]+)\s+(?:(?:online|there|recently|once)\s+)?(?:wrote|said|says|posted|commented|put it|writes|complained|admitted)\b(?!\s+(?:yes|no|to)\b)/i;
const SAYING = "(?:say|says|said|saying|wrote|write|writes|writing|post|posts|posted|posting|complain|complains|complained|complaining|comment|comments|commented|commenting|swear|swears|admit|admits|admitted|warn|warns|warned|rave|raves|raved|agree|agrees|agreed)";
const KEEP_SAYING = "(?:(?:keep|keeps|kept|often|always|all|still|now|also|regularly)\\s+)*";
const CROWD = "(?:someone|somebody|everyone|everybody|people|folks|(?:(?:a|one|another|some|many|most|other|local|small|business|shop|store|real|happy|angry)\\s+)*[a-z]*(?:ers|ors|ists|ians|men|women|owners|customers|clients|buyers|users|members|people|folks|reviewers|commenters|posters|diners|patients|drivers|homeowners|locals|neighbors|neighbours|parents))";
const ONLINE_PLACE = `(?:online|on\\s+(?:${PLATFORM}|social media|the internet|the web|forums?|review sites?)|in\\s+(?:the\\s+)?(?:comments|forums?|groups?|threads?|reviews))`;
/**
 * A review or social site named as the source of what people say: "On Yelp, people say", "Owners on Nextdoor say",
 * "Someone on Facebook wrote", "Trustpilot reviewers say", "Trustpilot is full of". A site named only as a place
 * ("People search Google before they call.", "Customers check Yelp first.") is a plain fact of the market.
 */
const PLATFORM_SOURCE_RES = [
  new RegExp(`\\b(?:on|in|across)\\s+${PLATFORM}\\b\\s*,?\\s+${CROWD}\\s+${KEEP_SAYING}${SAYING}\\b`, "i"),
  new RegExp(`\\b${CROWD}\\s+${ONLINE_PLACE}\\s+${KEEP_SAYING}${SAYING}\\b`, "i"),
  new RegExp(`\\b${PLATFORM}\\s+(?:reviewers?|users?|posts?|comments?|commenters?|threads?|groups?|members?|reviews?)\\s+${KEEP_SAYING}${SAYING}\\b`, "i"),
  new RegExp(`\\b${PLATFORM}\\s+(?:is|are|was|were)\\s+(?:full of|packed with|filled with|loaded with)\\b`, "i"),
];
const PERSON_NOUN_RE = /(?:er|or|ist|ian|ant|ent|man|woman|person|people|guy|client|member|folks?|buyers?|users?)s?$/i;
/** A named person as the source ("Dana Reyes said"): a customer the user supplied, whose line carries its own row. */
const NAMED_SOURCE_RE = new RegExp(`${NAME_WORD}\\s+(?:said|says|wrote|told)\\b`);

/**
 * The sentences of one email that quote or cite a stranger: a forum, a thread, a commenter or a reviewer named as the
 * source; an unnamed owner or customer who "wrote" or "said"; a quotation whose ledger row is audience language; and a
 * quotation of five words or more with no ledger tag, no reader and no named person beside it. The reader's own words,
 * from a fact the user gave about him, and a named customer's result with its row are not strangers.
 */
function strangerLinesIn(sections: Section[], claimTypes: Map<string, string>): string[] {
  const out: string[] = [];
  for (const { block } of blocks(sections)) {
    if (block.type === "signoff") continue;
    for (const s of blockGateSentences(block)) {
      const plain = s.plain.replace(READER_OWN_RE, " ");
      const unnamed = UNNAMED_SOURCE_RE.exec(plain);
      const cited = STRANGER_PLACE_RE.test(plain) || PLATFORM_SOURCE_RES.some((re) => re.test(plain)) || (!!unnamed && (PERSON_NOUN_RE.test(unnamed[2]) || s.quotes.length > 0));
      const audience = s.quotes.length > 0 && s.ids.some((id) => claimTypes.get(id) === "audience_language");
      const bare = s.quotes.some((q) => countWords(q) >= 5) && !s.ids.length && !SECOND_PERSON_RE.test(plain) && !NAMED_SOURCE_RE.test(plain);
      if (cited || audience || bare) out.push(s.text);
    }
  }
  return out;
}

/** Every sentence the stranger gate counts; empty for a format without the gate. `claims` lets it read what a quotation's tag points at. */
export function strangerQuoteLines(sections: Section[], spec: FormatSpec, claims: GateClaim[] = []): string[] {
  if (!quotesNoStranger(spec)) return [];
  return strangerLinesIn(sections, new Map(claims.map((c) => [c.id.toLowerCase(), c.claim_type ?? ""] as const)));
}

/** The sentences of a text that quote or cite a stranger, read as the gate reads a paragraph: a note's example line, a line a reviewer wants kept. */
export function strangerLinesOf(text: string, claims: GateClaim[] = []): string[] {
  const block: Block = { id: "t-1", type: "paragraph", text, items: null, meta: null };
  return strangerLinesIn([{ section_id: "t", title: null, blocks: [block] }], new Map(claims.map((c) => [c.id.toLowerCase(), c.claim_type ?? ""] as const)));
}

const OP_WORDS: Record<GateOp, string> = { "<=": "at most", ">=": "at least", "<": "under", ">": "over", "==": "exactly", "!=": "anything but" };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** The first value of a failed gate that breaks its limit, with its place among the targets (0 is email one or item one). */
function failingValue(g: ParsedGate, values: number[]): { value: number; at: number } | null {
  const at = values.findIndex((v) => compare(v, g.op, g.value) === false);
  return at < 0 ? (values.length ? { value: values[0], at: 0 } : null) : { value: values[at], at };
}

/**
 * A failed hard gate as one plain sentence, for the user and for the writer's correction note: no gate id, no metric
 * name, no operator. The stored report keeps the machine form (`cold_email.words<=100 (actual 110)`); this is how it
 * is said to a person.
 */
export function plainGate(failure: string): string {
  const m = /^(.*?)\s*\(actual ([^)]*)\)\s*$/.exec(failure.replace(/^gate:/, "").trim());
  const g = parseGate(m ? m[1] : failure.replace(/^gate:/, "").trim());
  if (!g) return "The piece misses one of this format's fixed limits.";
  const values = (m?.[2] ?? "").split(",").map((v) => Number(v.trim())).filter((v) => Number.isFinite(v));
  const hit = failingValue(g, values);
  const n = hit?.value ?? null;
  const cold = g.scope === "cold_email";
  const which = cold ? (hit && hit.at > 0 ? "A follow-up" : "Email one") : "The piece";
  const limit = g.value;
  switch (g.metric) {
    case "words":
      if (n !== null && limit !== null && (g.op === "<=" || g.op === "<")) return `${which} runs ${plural(n, "word")}; ${cold ? "a cold email" : "this format"} works at ${limit} or fewer.`;
      break;
    case "subject_words":
      if (n !== null && limit !== null) return `The subject line is ${plural(n, "word")}; ${cold ? "a cold email's subject" : "this format's subject"} is ${limit} or fewer.`;
      break;
    case "subject_chars":
      if (n !== null && limit !== null) return `The subject line is ${n} characters long; it fits in ${limit} or fewer.`;
      break;
    case "email_one_links":
      return `Email one has ${n !== null && n > 1 ? `${n} links` : "a link"} in it; a cold email's first message carries none.`;
    case "links":
      if (n !== null && limit !== null) return `${which === "The piece" ? "One message" : which} carries ${plural(n, "link")}; this format carries ${limit === 0 ? "none" : `${limit} at most`}.`;
      break;
    case "questions":
      if (n !== null && limit !== null) return `${which} asks ${plural(n, "question")}; it asks ${limit === 1 ? "one" : limit} at most.`;
      break;
    case "sender_first":
      return hit && hit.at > 0 ? "A follow-up talks about you before it says anything about the reader." : "The email introduces you before it says anything about the reader.";
    case "stranger_quotes":
      return "The email quotes or cites a stranger (a forum, a commenter, an unnamed owner); a cold email says it in your own words.";
    case "signoff_extra":
      return `The sign-off says more than your first name; ${cold ? "a cold email" : "this piece"} is signed with your first name alone.`;
    case "chars":
      if (n !== null && limit !== null) return `The message is ${n} characters long; this format fits in ${limit} or fewer.`;
      break;
  }
  // every other gate by its plain phrase (GATE_METRICS[...].plain), never by the note the writer and the reviewers read
  const def = GATE_METRICS[g.metric];
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  if (def?.share && n !== null && g.op && limit !== null) return `${def.share} is ${pct(n)} of the piece; this format keeps it ${OP_WORDS[g.op]} ${pct(limit)}.`;
  if (def?.plain && !g.op) return /[.!?]$/.test(def.plain) ? def.plain : `The piece misses one of this format's fixed limits.`;
  if (def?.plain && n !== null && g.op && limit !== null) return `The piece misses one of this format's fixed limits: it has ${Number.isInteger(n) ? n : n.toFixed(2)} ${def.plain}, and the limit is ${OP_WORDS[g.op]} ${limit}.`;
  return "The piece misses one of this format's fixed limits.";
}

/**
 * A failed hard gate as the desk reads it (the copy chief, the reviser, the writer's correction note): the plain
 * sentence of `plainGate`, with the sender in the third person where that sentence speaks to the user. A reviewer who
 * reads the machine form quotes it back in a note, and the note then reaches the user; this is what it reads instead.
 */
export function deskGate(failure: string): string {
  const raw = failure.replace(/^gate:/, "").trim();
  const g = parseGate(raw.replace(/\s*\(actual [^)]*\)\s*$/, ""));
  if (g?.metric === "sender_first") return "A sentence before the sign-off introduces or describes the sender, or line one is about him and not the reader.";
  if (g?.metric === "stranger_quotes") return "A line quotes or cites a stranger (a forum, a thread, a commenter, a reviewer, an unnamed owner or customer).";
  if (g?.metric === "signoff_extra") return "The sign-off says more than the sender's first name (a last name, an initial, a title, or a company the user did not ask for).";
  return plainGate(failure);
}

/** The hard rejects, by what a person sees in the copy: these are the rules the attention list can name. */
const PLAIN_TELL_NAMES: Record<string, string> = {
  assistant_residue: "a note from the writing assistant left in the copy",
  bracket_placeholder: "a blank left in square brackets",
  bold_label_colon: "a bullet that opens on a bold label and a colon",
  markdown_heading: "a heading typed with # marks",
  em_dash: "an em dash",
  emoji: "an emoji",
  hashtag: "a hashtag",
  copied_exemplar: "words copied from a teaching example",
  proof_confession: "a line that says the proof does not exist yet",
};

/** A tell's rule name as a person reads it: a hard reject by what it looks like in the copy, any other rule as its name in words ("weakening_admission" reads "weakening admission"). */
export const plainTell = (name: string) => PLAIN_TELL_NAMES[name] ?? name.replace(/_/g, " ").trim();

/**
 * One of the mechanical report's hard-fail reasons as a plain sentence for the user: no rule id, no tier, no score, no
 * gate id. The stored report keeps the machine form.
 */
export function plainReason(reason: string): string {
  const r = reason.trim();
  if (r.startsWith("gate:")) return plainGate(r);
  const tier0 = /^tier0:([a-z0-9_]+) x(\d+)$/i.exec(r);
  if (tier0) return `The copy still has a hard stop in it: ${plainTell(tier0[1])}${Number(tier0[2]) > 1 ? `, ${tier0[2]} places` : ""}. The Flags tab shows where.`;
  const stack = /^owner_stack: (\d+)/.exec(r);
  if (stack) return `${stack[1]} AI tells from your editing rules are still in the copy. The Flags tab lists each one.`;
  const grade = /^readability: Hemingway Grade (\d+).*?ceiling of Grade (\d+)/.exec(r);
  if (grade) return `The piece reads at Grade ${grade[1]}; this format is written at Grade ${grade[2]} or below, in shorter words and shorter sentences.`;
  if (/^tell_score\b/.test(r)) return "The piece carries too many machine-writing tells for its length. The Flags tab lists each one.";
  return "The copy fails one of the machine checks. The Flags tab shows which.";
}

/** A hard gate as its plain limit, for the material a writer or a reviewer reads: "email one runs 100 words or fewer". Null for a gate with no plain form. */
export function plainLimit(raw: string): string | null {
  const g = parseGate(raw);
  if (!g) return null;
  const cold = g.scope === "cold_email";
  switch (g.metric) {
    case "words": return g.value !== null && (g.op === "<=" || g.op === "<") ? `${cold ? "email one, and each follow-up on its own, runs" : "each piece runs"} ${g.value} words or fewer` : null;
    case "subject_words": return g.value !== null ? `the subject is ${g.value} words or fewer` : null;
    case "email_one_links": return "email one carries no web address (a line that asks for a reply is not a link)";
    case "questions": return g.value !== null ? `each email asks ${g.value === 1 ? "one question" : `${g.value} questions`} at most` : null;
    case "sender_first": return "nothing before the sign-off introduces or describes the sender, and line one is about the reader";
    case "stranger_quotes": return "no line quotes or cites a stranger (a forum, a thread, a commenter, a reviewer, an unnamed owner or customer)";
    case "signoff_extra": return "the sign-off is the sender's first name alone, with a company beside it only when the user's instructions ask for one";
    default: return null;
  }
}

/** Every metric a hard gate may name. `item` metrics run per item (any failing item fails the gate); `aggregate` over the draft; `advisory` ones are model-judged and skipped here. */
export const GATE_METRICS: Record<string, MetricDef> = {
  // size
  chars: { kind: "item", plain: "characters", text: true, note: "characters of all copy, blocks joined by newlines", compute: (c) => blocks(c.sections).map(({ block }) => textOf(block)).filter(Boolean).join("\n").length },
  words: { kind: "item", plain: "words", text: true, note: "words excluding subject and preview blocks", compute: (c) => wordsIn(blocks(c.sections).filter(({ block }) => block.type !== "subject" && block.type !== "preview")) },
  spoken_words: { kind: "item", plain: "spoken words", text: true, note: "words in spoken blocks (no captions, labels, buttons, headings)", compute: (c) => wordsIn(blocks(c.sections).filter(({ block }) => !SPOKEN_EXCLUDED.has(block.type))) },
  spot_words: { kind: "aggregate", plain: "words in the spot", note: "words in the `spot` section", compute: (c) => wordsIn(blocks(c.all.filter((s) => inBase(s, "spot")))) },
  words_outside_recap: { kind: "item", plain: "words outside the order summary", note: "words outside the `recap` section, field blocks excluded", compute: (c) => wordsIn(blocks(c.sections.filter((s) => !inBase(s, "recap"))).filter(({ block }) => block.type !== "field")) },
  sentences: { kind: "item", plain: "sentences", text: true, note: "sentence count over all copy", compute: (c) => sentences(blocks(c.sections).map(({ block }) => textOf(block)).join("\n\n")).length },
  subject_chars: { kind: "item", plain: "characters in the subject line", note: "longest subject block", compute: (c) => maxChars(blocks(c.sections).filter(({ block }) => block.type === "subject")) },
  subject_words: { kind: "item", plain: "words in the subject line", note: "most words in a subject block", compute: (c) => { const s = blocks(c.sections).filter(({ block }) => block.type === "subject"); return s.length ? Math.max(...s.map(({ block }) => countWords(clean(block.text)))) : null; } },
  headline_chars: { kind: "item", plain: "characters in the longest headline", note: "longest headline block (or platform_field=headline)", compute: (c) => maxChars(headlineBlocks(c.sections)) },
  description_chars: { kind: "item", plain: "characters in the longest description", note: "longest description (platform_field=description or paragraphs in `descriptions`)", compute: (c) => maxChars(descriptionBlocks(c.sections)) },
  primary_text_chars: { kind: "item", plain: "characters in the main text above the fold", note: "characters of the first block of each `primary_text` section (the text above the fold)", compute: (c) => {
    const vals: number[] = [];
    for (const s of c.sections) {
      const bs = s.blocks.filter((b) => inBase(s, "primary_text") || field(b) === "primary_text");
      if (bs.length) vals.push(textOf(bs[0]).length);
    }
    return vals.length ? Math.max(...vals) : null;
  } },
  // counts
  links: { kind: "item", plain: "links", text: true, note: "cta and button blocks plus URLs in other text", compute: (c) => linksIn(c.sections) },
  email_one_links: { kind: "aggregate", plain: "links in the first email", text: true, note: "web addresses and linked buttons in email one (the lowest-indexed item, follow-ups left out); a line that asks for a reply is not a link", compute: (c) => {
    const main = c.all.filter((s) => !ownPiece(s, c.spec));
    if (!main.length) return null;
    const idx = Math.min(...itemIndexes(main));
    return realLinksIn(main.filter((s) => sectionItemIndex(s.section_id) === idx));
  } },
  body_urls: { kind: "item", plain: "web addresses in the post itself", text: true, note: "URLs in text outside the `first_comment` section", compute: (c) => blocks(c.sections.filter((s) => !inBase(s, "first_comment"))).reduce((n, { block }) => n + urlsIn(textOf(block)), 0) },
  first_comment_words: {
    kind: "item", plain: "words in the first comment", text: true, note: "words in the `first_comment` section, a link counted as one: the link and the one-line offer, never the terms (rule 16)",
    compute: (c) => blocks(c.sections.filter((s) => inBase(s, "first_comment"))).reduce((n, { block }) => {
      const t = textOf(block);
      return n + countWords(t.replace(new RegExp(LINK_SOURCE, "gi"), " ")) + urlsIn(t);
    }, 0),
  },
  questions: { kind: "item", plain: "questions", text: true, note: "question marks outside subject blocks, each email counted on its own (a follow-up is its own email)", compute: (c) => blocks(c.sections).filter(({ block }) => block.type !== "subject").reduce((n, { block }) => n + (textOf(block).match(/\?/g) ?? []).length, 0) },
  sender_first: { kind: "item", plain: "sentences about you before the sign-off", note: "sentences that introduce or describe the sender before the sign-off, each email counted on its own; in email one, also a first sentence about the sender with no reader in it (docs/04 Section 9)", compute: (c) => senderLinesIn(c.sections, !c.sections.some((s) => ownPiece(s, c.spec)), c.people).length },
  signoff_extra: { kind: "item", note: "words in the sign-off beyond the sender's first name, a closing word such as Thanks set aside; a company only where the user's instructions ask for it (docs/04 Section 9)", plain: "words in the sign-off beyond your first name", compute: (c) => signoffExtrasIn(c.sections, c.people) },
  stranger_quotes: { kind: "item", plain: "lines that quote or cite a stranger", note: "sentences that quote or cite a stranger: a forum, a thread, a commenter, a reviewer, an unnamed owner or customer, or a quotation whose ledger row is audience language (docs/04 Section 9)", compute: (c) => strangerLinesIn(c.sections, c.claimTypes).length },
  cta_count: { kind: "item", plain: "buttons and calls to action", note: "cta and button blocks", compute: (c) => blocks(c.sections).filter(({ block }) => LINK_BLOCKS.has(block.type)).length },
  presentation_ctas: { kind: "aggregate", plain: "calls to action in the presentation", note: "cta and button blocks in `presentation_*` sections", compute: (c) => blocks(c.all.filter((s) => sectionBaseId(s.section_id).startsWith("presentation_"))).filter(({ block }) => LINK_BLOCKS.has(block.type)).length },
  replay_emails: { kind: "aggregate", plain: "replay emails", note: "distinct items among `replay_email` sections", compute: (c) => distinctItems(c.all.filter((s) => inBase(s, "replay_email"))) },
  emails: { kind: "aggregate", plain: "emails", note: "distinct items in the draft", compute: (c) => distinctItems(c.all) },
  variations: { kind: "aggregate", plain: "versions", note: "distinct items in the draft", compute: (c) => distinctItems(c.all) },
  items: { kind: "aggregate", plain: "pieces", note: "distinct items in the draft", compute: (c) => distinctItems(c.all) },
  headline_count: { kind: "aggregate", plain: "headlines", note: "headline blocks", compute: (c) => headlineBlocks(c.all).length },
  description_count: { kind: "aggregate", plain: "descriptions", note: "description blocks", compute: (c) => descriptionBlocks(c.all).length },
  fields: { kind: "item", plain: "form fields", note: "field blocks", compute: (c) => blocks(c.sections).filter(({ block }) => block.type === "field").length },
  bullet_items: { kind: "item", plain: "bullet points", note: "items across bullets blocks", compute: (c) => blocks(c.sections).filter(({ block }) => block.type === "bullets").reduce((n, { block }) => n + (block.items ?? []).length, 0) },
  benefit_bullets: { kind: "item", plain: "bullet points on what the reader gets", note: "bullet items in `bullets` or `benefits` sections", compute: (c) => blocks(c.sections.filter((s) => inBase(s, "bullets", "benefits"))).filter(({ block }) => block.type === "bullets").reduce((n, { block }) => n + (block.items ?? []).length, 0) },
  emoji_bullets: { kind: "item", plain: "bullet points that open on an emoji or a check mark", text: true, note: "bullet items or lines opening with an emoji or check mark", compute: (c) => emojiBulletCount(c.sections) },
  plans: { kind: "aggregate", plain: "plans with a price", note: "price blocks in `plans`/`plan` sections", compute: (c) => blocks(c.all.filter((s) => inBase(s, "plans", "plan"))).filter(({ block }) => block.type === "price").length },
  // shares
  close_share: { kind: "item", plain: "the close's share of the piece", share: "The close", note: "words in `close` sections over all words", compute: (c) => { const total = wordsIn(blocks(c.sections)); return total ? wordsIn(blocks(c.sections.filter((s) => inBase(s, "close")))) / total : null; } },
  product_first_share: { kind: "item", plain: "the share of the piece before the product is named", share: "The part before the product is named", text: true, note: "words before the product's first mention over all words (the discovery before the pitch, Section 9); 1 when the piece is under 200 words or never names the product; needs the product's name", compute: (c) => {
    if (!c.productName) return null;
    const bs = blocks(c.sections).filter(({ block }) => block.type !== "subject" && block.type !== "preview");
    const total = wordsIn(bs);
    if (total < 200) return 1;
    const name = productNameKey(c.productName);
    if (!name) return null;
    let before = 0;
    for (const { block } of bs) {
      const t = textOf(block);
      const i = t.toLowerCase().indexOf(name);
      if (i >= 0) return (before + countWords(clean(t.slice(0, i)))) / total;
      before += countWords(clean(t));
    }
    return 1;
  } },
  price_position_share: { kind: "item", plain: "the share of the piece before the first price", share: "The part before the first price", note: "words before the first price block over all words", compute: (c) => {
    const bs = blocks(c.sections);
    const i = bs.findIndex(({ block }) => block.type === "price");
    if (i < 0) return null;
    const total = wordsIn(bs);
    return total ? wordsIn(bs.slice(0, i)) / total : null;
  } },
  // booleans
  no_markdown_headings: { kind: "item", plain: "A line starts with # marks; this format sets no heading that way.", text: true, note: "no paragraph or bullet text line starts with #", compute: (c) => !blocks(c.sections).some(({ block }) => !DISPLAY_TYPES.has(block.type) && /^\s{0,3}#{1,6}\s+\S/m.test(textOf(block))) },
  no_submit_button: { kind: "item", plain: "A button reads Submit; it should say what the reader gets when he presses it.", note: "no button reads \"Submit\"", compute: (c) => !blocks(c.sections).some(({ block }) => block.type === "button" && /^\W*submit\W*$/i.test(clean(block.text))) },
  no_coupon_field: { kind: "item", plain: "The form asks for a coupon or promo code; this format carries no such field.", note: "no field names a coupon or promo code", compute: (c) => !blocks(c.sections).some(({ block }) => block.type === "field" && /coupon|promo|discount code/i.test(clean(block.text))) },
  has_price: { kind: "item", plain: "The piece states no price; this format states one.", text: true, note: "a currency amount appears", compute: (c) => /[$€£]\s?\d|\d\s?(?:USD|EUR|GBP|dollars)\b/i.test(blocks(c.sections).map(({ block }) => textOf(block)).join("\n")) },
  stop_wording: { kind: "item", plain: "The message does not say how to stop getting messages (the word STOP).", text: true, note: "the word STOP appears (carrier opt-out)", compute: (c) => /\bSTOP\b/.test(blocks(c.sections).map(({ block }) => textOf(block)).join("\n")) },
  no_dollar_off: { kind: "item", plain: "The piece offers a dollar amount off; this format states the price itself.", text: true, note: "no \"$X off\"", compute: (c) => !/[$€£]\s?\d[\d,.]*\s*off\b/i.test(blocks(c.sections).map(({ block }) => textOf(block)).join("\n")) },
  decline_present: { kind: "item", plain: "The piece gives the reader no plain way to say no thanks.", note: "a plain No link: a block in `no_link` or text starting \"No thanks\"", compute: (c) => blocks(c.sections).some(({ block, section }) => (inBase(section, "no_link") && clean(block.text).length > 0) || /^no[,.!]?\s+(?:thanks|thank you)/i.test(clean(block.text))) },
  ftc_label: { kind: "item", plain: "The piece carries no label that says it is an ad.", note: "a label or disclosure block reading Ad, Advertisement or Paid Advertisement", compute: (c) => blocks(c.sections).some(({ block }) => (block.type === "label" || block.type === "disclosure") && /^\W*(?:ad|advertisement|paid advertisement)\W*$/i.test(clean(block.text))) },
  not_only_contact_us: { kind: "item", plain: "Every button asks him to contact you; at least one should say what he gets.", note: "at least one cta or button that is not \"Contact us/sales\"", compute: (c) => { const ctas = blocks(c.sections).filter(({ block }) => LINK_BLOCKS.has(block.type)); return ctas.length ? ctas.some(({ block }) => !/contact (?:us|sales)|talk to sales/i.test(clean(block.text))) : null; } },
  no_duplicate_headlines: { kind: "aggregate", plain: "Two headlines say the same thing.", note: "headline texts are distinct after normalisation", compute: (c) => { const hs = headlineBlocks(c.all).map(({ block }) => normalise(block.text)); return new Set(hs).size === hs.length; } },
  no_all_caps_headlines: { kind: "aggregate", plain: "A headline is set all in capitals.", note: "no headline of two or more words set entirely in capitals", compute: (c) => !headlineBlocks(c.all).some(({ block }) => { const t = clean(block.text); return countWords(t) >= 2 && /[A-Z]/.test(t) && t === t.toUpperCase(); }) },
  no_exclamation_headlines: { kind: "aggregate", plain: "A headline has an exclamation mark, which this platform does not allow.", note: "no exclamation mark in a headline (platform policy)", compute: (c) => !headlineBlocks(c.all).some(({ block }) => clean(block.text).includes("!")) },
  // model-judged; listed so specs may name them, skipped here
  single_idea: { kind: "advisory", plain: "One idea per email, which the copy chief judges.", note: "one idea per email: judged by the editorial reviewer", compute: () => null },
  speaker_by_word: { kind: "advisory", plain: "The speaker is named early, which the copy chief judges.", note: "speaker identified by word 150: judged by the editorial reviewer", compute: () => null },
};

export interface GateOutcome {
  gate: string;
  /** true passed, false failed, null not computable here (advisory or no matching blocks). */
  ok: boolean | null;
  actual: MetricValue[];
  note: string;
}

function compare(actual: MetricValue, op: GateOp | null, value: number | null): boolean | null {
  if (actual === null) return null;
  if (op === null) return actual === true;
  if (typeof actual !== "number" || value === null) return null;
  switch (op) {
    case "<=": return actual <= value;
    case ">=": return actual >= value;
    case "<": return actual < value;
    case ">": return actual > value;
    case "==": return actual === value;
    case "!=": return actual !== value;
  }
}

function fmt(v: MetricValue): string {
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : v.toFixed(2);
  return String(v);
}

/**
 * Evaluate the spec's hard gates. Unknown or advisory gates are reported with ok=null and never fail the draft.
 * With `textOnly`, metrics that need block types (cta, field, price, headline...) are skipped as well.
 */
export function evaluateGates(sections: Section[], spec: FormatSpec, opts: { textOnly?: boolean; productName?: string | null; claims?: GateClaim[]; exemptTerms?: string[] } = {}): { failures: string[]; outcomes: GateOutcome[] } {
  const outcomes: GateOutcome[] = [];
  const failures: string[] = [];
  const items = gateTargets(sections, spec);
  const claimTypes = new Map((opts.claims ?? []).map((c) => [c.id.toLowerCase(), c.claim_type ?? ""] as const));
  // the reader's and the sender's names, from the offer's marked exempt terms (draft/reader_facts.ts)
  const people = gatePeopleOf(opts.exemptTerms);

  for (const raw of spec.hard_gates) {
    const g = parseGate(raw);
    if (!g) {
      outcomes.push({ gate: raw, ok: null, actual: [], note: "unparseable gate" });
      continue;
    }
    const def = GATE_METRICS[g.metric];
    if (!def) {
      outcomes.push({ gate: raw, ok: null, actual: [], note: "unknown metric" });
      continue;
    }
    if (def.kind === "advisory" || (opts.textOnly && !def.text)) {
      outcomes.push({ gate: raw, ok: null, actual: [], note: def.kind === "advisory" ? def.note : "needs block structure; skipped on raw text" });
      continue;
    }
    const targets = def.kind === "aggregate" ? [sections] : items;
    const actual: MetricValue[] = [];
    let ok: boolean | null = null;
    for (const target of targets) {
      const v = def.compute({ sections: target, all: sections, spec, productName: opts.productName ?? null, claimTypes, people });
      actual.push(v);
      const r = compare(v, g.op, g.value);
      if (r === false) ok = false;
      else if (r === true && ok === null) ok = true;
    }
    outcomes.push({ gate: raw, ok, actual, note: def.note });
    if (ok === false) failures.push(`${raw} (actual ${actual.filter((v) => v !== null).map(fmt).join(", ")})`);
  }
  return { failures, outcomes };
}

// ---------------------------------------------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------------------------------------------

/**
 * `toolNames`: the tools and metrics the offer's comparative ledger rows name (toolNamesFrom), added to the talking-tool
 * rule's generic nouns; without them the rule reads the generic nouns alone. `openings: false` leaves the four opening
 * rules out, for a caller that reads the openings itself (the tell edit reads each lead in the lead section's place).
 */
/** The Hemingway grade a piece may not exceed, by family (rule 40): Grade 6 for a piece read on a phone, Grade 8 for a page. */
export const GRADE_CEILING: Record<FormatSpec["family"], number> = { social: 6, email: 6, ad: 6, message: 6, audio: 6, video: 6, page: 8, commerce: 8 };
/** Short pages read on a phone keep Grade 6 whatever their family; a short landing page and a product description Grade 7. */
export const GRADE_CEILING_BY_FORMAT: Partial<Record<FormatSpec["id"], number>> = { optin: 6, order_bump: 6, thank_you: 6, landing_page_short: 7, product_description: 7 };
/** Fewer words than this and the grade is noise. */
export const GRADE_MIN_WORDS = 40;

export function analyzeDraft(sections: Section[], spec: FormatSpec, opts: { textOnly?: boolean; exemptTerms?: string[]; toolNames?: string[]; openings?: boolean; productName?: string | null; claims?: GateClaim[] } = {}): MechanicalReport {
  const units = unitsOf(sections);
  const wordCountAll = draftWordCount({ sections });
  const allText = units.map((u) => u.text).join("\n\n");
  const words = countWords(allText);
  const proseText = units.filter((u) => u.kind !== "display").map((u) => u.text).join("\n\n");

  const { flags, score, tier0, owner, ownerStack } = detectTells(units, spec, words, opts.exemptTerms ?? [], { toolNames: opts.toolNames, openings: opts.openings, productName: opts.productName });
  const gates = evaluateGates(sections, spec, { textOnly: opts.textOnly, productName: opts.productName ?? null, claims: opts.claims, exemptTerms: opts.exemptTerms });

  const cadence_cv = sentenceLengthCV(proseText);
  const cadence_flag = words >= 300 && cadence_cv !== null && cadence_cv < spec.cadence_floor_cv;
  const and_then_count = (allText.match(/\band then\b/gi) ?? []).length;

  const fk_grade = fleschKincaidGrade(proseText);
  const ari_grade = automatedReadabilityIndex(proseText);
  const hard_fail_reasons: string[] = [];
  for (const t of tier0) hard_fail_reasons.push(`tier0:${t.tell} x${t.count}`);
  // the reader is scrolling or skimming, cold (rule 40): a piece above its format's Hemingway grade goes back to the writer
  const ceiling = GRADE_CEILING_BY_FORMAT[spec.id] ?? GRADE_CEILING[spec.family];
  if (ari_grade !== null && words >= GRADE_MIN_WORDS && hemingwayGrade(ari_grade) > ceiling) hard_fail_reasons.push(`readability: Hemingway Grade ${hemingwayGrade(ari_grade)} (index ${ari_grade.toFixed(1)}) is above the ${spec.id} ceiling of Grade ${ceiling} (rule 40: shorter words and shorter sentences, with every fact kept)`);
  // Tier 0 owner tells already fail on their own; the stack is about the Tier 1 patterns and words, per piece
  if (ownerStack >= OWNER_STACK) hard_fail_reasons.push(`owner_stack: ${ownerStack} of the owner's tells or words in one piece (§7.1)`);
  if (score >= TELL_THRESHOLDS.hard_fail) hard_fail_reasons.push(`tell_score ${score} >= ${TELL_THRESHOLDS.hard_fail} per 300 words`);
  for (const g of gates.failures) hard_fail_reasons.push(`gate:${g}`);

  return {
    tell_score_per_300: score,
    flags,
    hard_fail: hard_fail_reasons.length > 0,
    hard_fail_reasons,
    fk_grade,
    ari_grade,
    cadence_cv,
    cadence_flag,
    and_then_count,
    format_gate_failures: gates.failures,
    word_count: wordCountAll,
    owner_tells: owner,
  };
}

/**
 * The owner's tells and words in a short text (an idiom, a habit, an exemplar, a suggested rewrite), em dashes, emojis
 * and hashtags included. The four opening rules read a piece's opening and are left out: a lone line is no opening.
 */
export function ownerTellsIn(text: string, exemptTerms: string[] = [], spec: FormatSpec = FORMATS.email_single): number {
  const { owner } = detectTells(unitsOf(textToSections(text)), spec, countWords(text), exemptTerms, { openings: false });
  return owner;
}

/** Raw text (ledger tags are stripped here) treated as a run of paragraphs; only text-computable gates are evaluated. */
export function analyzeText(text: string, opts: { format: FormatSpec; exemptTerms?: string[]; toolNames?: string[] }): MechanicalReport {
  return analyzeDraft(textToSections(text), opts.format, { textOnly: true, exemptTerms: opts.exemptTerms, toolNames: opts.toolNames });
}

/** Paragraphs split on blank lines become paragraph blocks of one `body` section. */
export function textToSections(text: string): Section[] {
  const paras = clean(text).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  return [{
    section_id: "body",
    title: null,
    blocks: paras.map((p, i) => ({ id: `p${i + 1}`, type: "paragraph" as const, text: p, items: null, meta: null })),
  }];
}
