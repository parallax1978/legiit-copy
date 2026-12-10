/**
 * Fixtures for the cold email track (docs/04 Section 9, the owner's ruling of 2026-12-10).
 *
 * Two runs of the engine for the owner's own offer, as the engine stored them: the first draft and the final of each,
 * the ledger rows they cite, the copy chief's verdicts, the fact check's flags, the tell edit's subject edit, the last
 * mechanical reports and the attention lines the ship step printed. The owner rejected both finals.
 *
 * `APPROVED` is the email he approved, built by hand: the calibration case for this format. Every hard gate passes on
 * it and both rejected finals fail. It is a fixture only: never an exemplar, never prompt text.
 */
import type { Block, DraftOutput, Section } from "../schemas/draft.ts";
import type { EditorialVerdict, FactualOutput, MechanicalReport } from "../schemas/review.ts";
import type { Dossier } from "../schemas/research.ts";
import type { OfferBrief } from "../schemas/brief.ts";
import type { AngleRow, ClaimRow, DraftRow, StepContext } from "../steps/types.ts";
import type { FormatSpec } from "../formats/spec.ts";
import { FORMATS } from "../formats/index.ts";
import { draftWordCount } from "../render.ts";

export const COLD: FormatSpec = FORMATS.cold_email;

export const blk = (id: string, type: Block["type"], text: string, meta: Block["meta"] = null): Block => ({ id, type, text, items: null, meta });
export const sec = (section_id: string, title: string | null, blocks: Block[]): Section => ({ section_id, title, blocks });

/** A draft as the prompts read it. */
export function draftOf(sections: Section[]): DraftOutput {
  return { format: "cold_email", sections, leads: null, chosen_lead_id: null, skim_path: [], ledger_refs_used: [], needs_source: [], word_count: draftWordCount({ sections }) } as DraftOutput;
}
/** Another saved version of a draft: the same blocks, with the text some of them held in that version. */
function version(base: Section[], text: Record<string, string>): Section[] {
  return base.map((s) => ({ ...s, blocks: s.blocks.map((b) => (b.id in text ? { ...b, text: text[b.id] } : b)) }));
}
/** A stored draft row as the steps read it. */
export function draftRow(sections: Section[], version = 1, origin: "system" | "revise" = "system"): DraftRow {
  return { id: `d${version}`, version, blocks: { sections, leads: null, chosen_lead_id: null }, markdown: "", origin } as unknown as DraftRow;
}

// ---- the reader and the sender, as the user gave them (the same for both runs)

export const READER = "Local business owner without a website";
export const SITUATION = "Runs a local business and has no website.";
export const SPEAKER = { name: "Chris M. Walker", role: "CEO & Founder Superstar SEO" };
const SETUP = { reader: READER, leave_out: null, lead_offer: "$399 for brand new website and hosting the $149 per year for hosting and minor site updates.", speaker_name: SPEAKER.name, speaker_role: SPEAKER.role, proof_on_hand: null, refund_policy: null, product_sentence: "$399 Website Design For Local Business Delivered in 24 hours" };

const brief = (product_name: string, one_line: string, priceText: string, urls: string[]): OfferBrief => ({
  product_name,
  one_line,
  deliverables: ["A brand new website", "Hosting", "Minor site updates"],
  price: { plan: "one-time", text: priceText, amount: 399, currency: "USD" },
  terms: null,
  guarantee: { text: null, type: null, days: null, denominated: false },
  audience: { who: READER, situation: SITUATION, verbatim_sources: [] },
  positioning: null,
  proof_available: [],
  competitors: [],
  urls,
  unknowns: [],
  speaker: SPEAKER,
  lead_offer: SETUP.lead_offer,
} as unknown as OfferBrief);

/** A ledger row with the fields the engine reads. `said` is the user's own words the row was written from. */
const row = (id: string, claim_type: string, role: string, claim_text: string, said: string, over: Record<string, unknown> = {}): ClaimRow => ({ id, claim_text, claim_type, role, evidence_grade: null, status: "unverified", user_decision: null, precision: null, evidence: { quote: said, provenance: "user", source_ref: "user_setup" }, flag: null, ...over } as unknown as ClaimRow);
/** A market verbatim the research saved (the page's address is replaced with a placeholder). */
const market = (id: string, where: string, words: string): ClaimRow => row(id, "audience_language", "other", `Market verbatim (${where}): "${words}"`, `"${words}"`, { evidence: { quote: `"${words}"`, source_ref: "https://example.com/do-i-need-a-website" } });

// ---- run 1

export const R1 = {
  local: "aca4bb17-9f2a-4253-9be7-d5bb39eaef18",
  day: "723b3a74-9711-42d2-bf69-3e7ecb96e9ef",
  price: "bd1ce9fc-9038-43b9-9484-644ac512e72a",
  yearly: "064bc829-aa53-4f1d-8fc8-35acb3213734",
  speaker: "c08f5bd7-a50e-404e-8e92-b90f264c0840",
  renewal: "482baaf2-6598-47e4-9610-6c6b736d03c3",
} as const;

export const RUN1_OFFER = { id: "o1", name: "Superstar SEO Web Design", audience: READER, positioning: "A website for a local business, delivered in 24 hours for $399.", setup: SETUP };
export const RUN1_BRIEF = brief("24 Hour Website", "We build a local business its website in 24 hours for $399, then host and update it for $149 a year.", SETUP.lead_offer, ["https://superstarseo.com"]);
/** Run 1's whole ledger, in its stored order. */
export const RUN1_CLAIMS: ClaimRow[] = [
  row(R1.day, "feature", "feature", "24 Hour Website is website design for a local business, delivered in 24 hours.", SETUP.product_sentence),
  row(R1.price, "price_discount", "offer_term", "The website costs $399.", "$399 Website Design For Local Business"),
  row(R1.speaker, "credential", "credential", "From Chris M. Walker, CEO & Founder Superstar SEO.", "Chris M. Walker, CEO & Founder Superstar SEO"),
  row(R1.yearly, "price_discount", "offer_term", "$399 for a brand new website and hosting, then $149 per year for hosting and minor site updates.", SETUP.lead_offer),
  row(R1.renewal, "continuity_trial", "offer_term", "Hosting and minor site updates cost $149 per year after the $399 website.", "$149 per year for hosting and minor site updates", { status: "flagged" }),
  row(R1.local, "feature", "feature", "The offer is for local businesses.", "For local businesses."),
];

/** Run 1, version 1: the first draft. Line one is about the reader; the next sentence introduces the sender. */
export const RUN1_DRAFT1: Section[] = [
  sec("subject", "Subject", [blk("subject-1", "subject", "no website yet")]),
  sec("observation", "Why I'm writing", [
    blk("observation-1", "greeting", "Hi,"),
    blk("observation-2", "paragraph", `I looked your business up online. No website. I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`),
  ]),
  sec("problem_or_case", "What I do", [
    blk("problem_or_case-1", "paragraph", `Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it. I build yours in 24 hours [[L:${R1.day}]] for $399 [[L:${R1.price}]]. Then for $149 a year [[L:${R1.yearly}]] I keep it hosted and make your small updates, so the guy who built your site is still around next year.`),
  ]),
  sec("question", "One easy yes", [blk("question-1", "cta", "Reply yes and I'll send you the details.")]),
  sec("signoff", "Sign-off", [blk("signoff-1", "signoff", "Chris")]),
  sec("followup", "Follow-up", [
    blk("followup-1", "paragraph", "I'll leave it here. When a customer looks you up next year, I want him to find your site still up and still right. If you ever want that, reply yes and I'll get started."),
    blk("followup-2", "signoff", "Chris"),
  ]),
];

/** Run 1, version 6: the final the owner rejected ("the copy is immediately bad and starts by me talking about myself"). */
export const RUN1_FINAL: Section[] = [
  sec("subject", "Subject", [blk("subject-1", "subject", "Your website")]),
  sec("observation", "Why I'm writing", [
    blk("observation-1", "greeting", "Hi,"),
    blk("observation-2", "paragraph", `I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`),
  ]),
  sec("problem_or_case", "What I do", [
    blk("problem_or_case-1", "paragraph", `Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it. I build yours in 24 hours [[L:${R1.day}]] for $399 [[L:${R1.price}]]. Then for $149 a year I keep it hosted and make your small updates, so when a customer looks you up next year, he finds your site still up and still right.`),
  ]),
  sec("question", "One easy yes", [blk("question-1", "cta", "Reply yes and I'll build yours.")]),
  sec("signoff", "Sign-off", [blk("signoff-1", "signoff", "Chris")]),
  sec("followup", "Follow-up", [
    blk("followup-1", "paragraph", `My $399 [[L:${R1.price}]] covers the site and its hosting, and the $149 a year only starts after that.`),
    blk("followup-2", "signoff", "Chris"),
  ]),
];

const R1_RESULT_LINE = `Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it. I build yours in 24 hours [[L:${R1.day}]] for $399 [[L:${R1.price}]]. Then for $149 a year [[L:${R1.yearly}]] I keep it hosted and make your small updates, so when a customer looks you up next year, he finds your site still up and still right.`;
/** Run 1, version 2: after the tell edit, which changed the subject. */
const RUN1_V2 = version(RUN1_DRAFT1, { "subject-1": "Your website", "followup-1": "When a customer looks you up next year, I want him to find your site still up and still right. If you ever want that, reply yes and I'll get started." });
/** Run 1, version 3: the first revision. */
const RUN1_V3 = version(RUN1_V2, { "problem_or_case-1": R1_RESULT_LINE, "question-1": "Reply yes and I'll build yours.", "followup-1": `The $399 [[L:${R1.price}]] already covers your hosting, and the $149 a year [[L:${R1.yearly}]] starts after that. Reply yes and I'll get started on yours.` });
/** Run 1, version 4: the second revision, which took the yearly price's tag off on a note about a link that was never there. */
const RUN1_V4 = version(RUN1_V3, { "problem_or_case-1": R1_RESULT_LINE.replace(` [[L:${R1.yearly}]]`, ""), "followup-1": `The $399 [[L:${R1.price}]] already covers your hosting, and the $149 a year starts after that.` });
/** Run 1, version 5: the third revision, which cut the two sentences about the reader and left the opening on the sender. */
const RUN1_V5 = version(RUN1_FINAL, { "followup-1": `You pay $399 [[L:${R1.price}]] for the site and its hosting, and you start paying $149 a year after that.` });
/** Every saved version of run 1, in order: the first draft, the tell edit, three revisions, the last tell edit. */
export const RUN1_VERSIONS: Section[][] = [RUN1_DRAFT1, RUN1_V2, RUN1_V3, RUN1_V4, RUN1_V5, RUN1_FINAL];

/** Run 1: the fact check's flag on the line that states the reader (attempts 1 to 3), as stored. */
export const RUN1_READER_FACT_FLAG: FactualOutput["flags"][number] = {
  quote: `I looked your business up online. No website. I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`,
  rule: "§8.3 test 10: a narrative claim no ledger row holds",
  issue: "The line says the sender looked the reader's business up and found no website; no row holds that he looked at this business.",
  suggested_rewrite: `I'm Chris, and I build websites for local businesses [[L:${R1.local}]] that don't have one yet.`,
  severity: "medium",
  claim_type: "narrative",
  claim_id: null,
  test: 10,
  fabrication: false,
};

/** The fact check's note on the sign-off in both runs (the user's call; the engine leaves it alone). */
export const SIGNOFF_FLAG: FactualOutput["flags"][number] = {
  quote: "Chris",
  rule: "CAN-SPAM 16 CFR 316 / 15 U.S.C. 7704(a)(5): commercial email must carry a valid physical postal address and a clear way to opt out",
  issue: "The sign-off of this commercial cold email has no postal address for the sender and no opt-out, both required in every commercial email sent.",
  suggested_rewrite: "Chris M. Walker, Superstar SEO, [[NEEDS SOURCE]] postal address. Reply stop and I won't write again.",
  severity: "low",
  claim_type: "ad_identity",
  claim_id: null,
  test: 9,
  fabrication: false,
};

/** Run 1: the tell edit's first edit, as stored. It read the reader's own state in the subject as a weakening admission. */
export const RUN1_SUBJECT_EDIT = { ref: "subject-1", before: "no website yet", after: "Your website", tell: "weakening admission in subject" };

const verdict = (over: Partial<EditorialVerdict>): EditorialVerdict => ({
  verdict: "REVISE",
  reject_gate: null,
  prediction: "unsure",
  prediction_reason: "One reason.",
  argument_readback: { sells: "a website", to: "a local business owner", promise: "customers find a real site", because: "it is live in 24 hours", matches_memo: true },
  skim_readback: "A website for $399.",
  what_works: [],
  one_thing: null,
  secondary_notes: [],
  do_not_touch: [],
  testable_disputes: [],
  calibration: { argument: 2, proof: 2, pacing: 2, offer: 2, specificity: 2, reader_focus: 2, rhythm: 2 },
  sentence_job_audit: { untagged_sentences: [], paragraphs_without_claim_or_proof: [] },
  ...over,
});

/** Run 1, first review, as stored: the self-introduction listed as a strength and under DO NOT TOUCH. */
export const RUN1_EDITORIAL_1: EditorialVerdict = verdict({
  verdict: "REJECT",
  reject_gate: "C",
  prediction: "lose",
  what_works: [
    { quote: "I looked your business up online. No website.", why: "The sender is the one who saw it, and the fact comes from the memo's reader. One fact, said once." },
    { quote: "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it.", why: "It names the market's resident fear (V9, V2) in absolutes, as a general fact, before any pitch." },
    { quote: `I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`, why: "A plain who-and-why. The speaker is named in the first lines, with no resume opener." },
  ],
  one_thing: {
    quote: `Then for $149 a year [[L:${R1.yearly}]] I keep it hosted and make your small updates, so the guy who built your site is still around next year. / When a customer looks you up next year, I want him to find your site still up and still right.`,
    fails: "Gate C. Email one describes the product and ends on the mechanism (the builder is still around). The reader's result appears only in the follow-up, and there it is the sender's wish ('I want him to find'), not a promise in the indicative (rules 8, 20).",
    do: `Move the result out of the follow-up line and into the email one line, as what happens to him, joined to the $149 carrier with 'so'. The 'I' who builds and then keeps it hosted already carries the stay-around reason. Example: "Then for $149 a year I keep it hosted and make your small updates, so when a customer looks you up next year, he finds your site still up and still right."`,
  },
  secondary_notes: [
    { quote: "Reply yes and I'll send you the details.", fails: "Format question slot and rule 18. 'The details' is a yes to nothing specific, so the click's payoff is not said in the promise's terms.", do: `Ask for the one easy yes on the thing itself, the site built for him, with nothing added to the offer. Example: "Reply yes and I'll build yours."` },
  ],
  do_not_touch: [
    "I looked your business up online. No website.",
    "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it.",
    `I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`,
    `I build yours in 24 hours [[L:${R1.day}]] for $399 [[L:${R1.price}]].`,
  ],
});

/** Run 1, second review, as stored: a Gate D reject on the word count that included the follow-up, and a note that blames a ledger tag for the link that was never there. */
export const RUN1_EDITORIAL_2: EditorialVerdict = verdict({
  verdict: "REJECT",
  reject_gate: "D",
  prediction: "beat",
  what_works: [
    { quote: "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it.", why: "It states the market's own fear (V2, V9) as plain fact, not as the reader's history, and it earns the turn." },
    { quote: "so when a customer looks you up next year, he finds your site still up and still right.", why: "The promise is a picture of the result in the reader's own nouns, tied to the mechanism in the same sentence." },
    { quote: "I looked your business up online. No website.", why: "The sender is the one who saw it, the fact comes from the memo's reader, and it is said once in five words." },
  ],
  one_thing: {
    quote: "Reply yes and I'll get started on yours.",
    fails: "Gate D: the mechanical report hard-fails the format gate cold_email.words<=100 (actual 105), and a format hard gate is a hard fail under Section 7. This line repeats email one's CTA and brings nothing new, so it is where the words come from.",
    do: "Cut this line from followup-1. The follow-up then stands on its one new fact (the $399 already covers hosting) and the count drops under 100. Leave every line of email one as written.",
  },
  secondary_notes: [
    {
      quote: `I keep it hosted and make your small updates [[L:${R1.yearly}]]`,
      fails: "Gate D: the mechanical report counts one link in email one (cold_email.email_one_links==0 fails). No URL is visible, so the likeliest source is a ledger tag in bracket form being parsed as a link in the sent text.",
      do: "Make sure the text that ships strips every [[L:...]] tag and carries no URL or auto-linked string. Change no words in the line.",
    },
  ],
  do_not_touch: [
    "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it.",
    "Then for $149 a year I keep it hosted and make your small updates, so when a customer looks you up next year, he finds your site still up and still right.",
    "I looked your business up online. No website.",
    "I'm Chris, and I build websites for local businesses.",
    "I build yours in 24 hours for $399.",
    "The $399 already covers your hosting, and the $149 a year starts after that.",
  ],
});

/** Run 1, last review, as stored: a Gate D reject that quotes a machine gate's id, on a link that was never there. */
export const RUN1_EDITORIAL_3: EditorialVerdict = verdict({
  verdict: "REJECT",
  reject_gate: "D",
  prediction: "lose",
  one_thing: {
    quote: `I looked your business up online. No website. I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`,
    fails: "Gate D: the mechanical report hard-fails cold_email.email_one_links==0 with 1 link counted in email one, and any format hard gate is a hard fail.",
    do: "Strip whatever the sender renders as a link from email one: an auto-linked word, a signature URL, or a ledger tag passed through as markup. Keep every word of the copy and re-run the mechanical check until it counts 0 links.",
  },
  do_not_touch: [
    "Then for $149 a year I keep it hosted and make your small updates, so when a customer looks you up next year, he finds your site still up and still right.",
    "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it.",
    "Reply yes and I'll build yours.",
    `I'm Chris, and I build websites for local businesses [[L:${R1.local}]].`,
  ],
});

const report = (over: Partial<MechanicalReport>): MechanicalReport => ({ tell_score_per_300: 0, flags: [], hard_fail: false, hard_fail_reasons: [], fk_grade: 3, ari_grade: 2.5, cadence_cv: 0.95, cadence_flag: false, and_then_count: 0, format_gate_failures: [], word_count: 100, owner_tells: 0, ...over });

/** Run 1, last mechanical report, as stored: the link gate counted the reply line's button as a link. */
export const RUN1_MECHANICAL_STORED: MechanicalReport = report({ hard_fail: true, hard_fail_reasons: ["gate:cold_email.email_one_links==0 (actual 1)"], format_gate_failures: ["cold_email.email_one_links==0 (actual 1)"], word_count: 96 });
/** Run 1: the pending flag stored for that gate, in the wording of the time. */
export const RUN1_STORED_GATE_FLAG = { source: "mechanical", kind: "format_gate", severity: "high", quote: null, issue: "format hard gate failed: cold_email.email_one_links==0 (actual 1)" };
/** Run 1: the flags left pending on the final draft: that gate flag and the fact check's note on the sign-off. */
export const RUN1_PENDING_STORED = [RUN1_STORED_GATE_FLAG, { source: "factual", kind: "test_9:ad_identity", severity: "low", quote: "Chris", issue: SIGNOFF_FLAG.issue }];
/** Run 1: what the ship step printed for the user. */
export const RUN1_ATTENTION_STORED = [
  "Fix first (tell check): format hard gate failed: cold_email.email_one_links==0 (actual 1)",
  "Check this (copy chief): the last revision worked on this note, and nobody reviewed it again: Gate D: the mechanical report hard-fails cold_email.email_one_links==0 with 1 link counted in email one, and any format hard gate is a hard fail.",
];

// ---- run 2

export const R2 = {
  speaker: "5ea55ca7-6ddd-423f-9bc6-54f9b2d20128",
  top: "75e18830-81f5-47cb-b9bd-b67b88f7b3d2",
  day: "0726926a-c0d6-45b4-bf32-aa68d11ffef5",
  price: "275eaf32-7793-4d13-bc7a-a6c393b94e45",
  yearly: "df5c556e-8427-4824-80c1-eee2d00403d4",
  own: "052e7803-0d11-4bb3-a1ec-1e1d3c0f79ba",
  search: "0d822efb-a78d-46a1-8a71-46fe853b3f2a",
  product: "bc054a2e-7d04-462e-892d-cbb78ec5eb51",
  ongoing: "f8382668-fb2a-4c60-9313-729f41b9458c",
  refund: "ea61bfc4-4c2c-4961-bbb9-40b0a231678a",
} as const;

export const TOP_COMMENT = "I don't do business with companies that don't have a website.";
export const OWN_COMMENT = "You own your website and your email list. You will never own a social media following.";
export const SEARCH_COMMENT = "If you don't have a website, you literally don't exist in AI search.";

export const RUN2_OFFER = { id: "o2", name: "Web Design 2", audience: READER, positioning: null, setup: SETUP };
export const RUN2_BRIEF = brief("Web Design 2", "A $399 website design service for a local business, delivered in 24 hours with a year of hosting and minor changes.", "$399 for the design and a year of hosting plus minor changes", []);
/** Run 2's ledger: its seven product rows in their stored order, and three of the thirty-six market verbatims the research saved. */
export const RUN2_CLAIMS: ClaimRow[] = [
  row(R2.product, "feature", "feature", "$399 website design for a local business, delivered in 24 hours", SETUP.product_sentence, { precision: "24 hours" }),
  row(R2.speaker, "credential", "credential", "Chris M. Walker, CEO & Founder Superstar SEO, signs the copy", "Chris M. Walker, CEO & Founder Superstar SEO"),
  row(R2.yearly, "continuity_trial", "offer_term", "$399 for a brand new website and hosting, then $149 per year for hosting and minor site updates", SETUP.lead_offer, {
    precision: "$399; $149 per year",
    status: "flagged",
    flag: { rule: "Section 8.1 Continuity / trial (ROSCA, California B&P 17602)", issue: "The $149 per year renewal is a continuity term; the sources do not say whether it renews automatically, how it is billed or how the owner cancels.", severity: "medium", suggested_rewrite: "$399 for your new website and its first year of hosting, then $149 a year for hosting and minor site updates." },
  }),
  row(R2.day, "feature", "feature", "A brand new website, already designed, is turned over to the customer fully hosted within 24 hours", "A brand new website already designed, and turned over to the customer fully hosated within 24 hours.", { precision: "within 24 hours" }),
  row(R2.price, "price_discount", "offer_term", "$399 for the design and a year of hosting plus minor changes", "$399 for the design and a year of hosting plus minor changes", { precision: "$399" }),
  row(R2.ongoing, "continuity_trial", "offer_term", "$149 for ongoing hosting and minor updates", "$149 for ongoing hosting and minor updates.", {
    precision: "$149",
    status: "flagged",
    flag: { rule: "Section 8.1 Continuity / trial (ROSCA)", issue: "The source does not state the $149 billing interval, whether it renews automatically or how to cancel.", severity: "medium", suggested_rewrite: "After the first year, hosting and minor updates are $149." },
  }),
  row(R2.refund, "guarantee", "offer_term", "No public refund, guarantee or cancellation terms were found for Web Design 2 or Superstar SEO's website offer, and the brief lists no guarantee. Unknown.", "No public refund, guarantee or cancellation terms were found for Web Design 2 or Superstar SEO's website offer, and the brief lists no guarantee. Unknown.", { evidence: { quote: "No public refund, guarantee or cancellation terms were found.", source_ref: "research" } }),
  market(R2.top, "forum, Reddit commenter in r/smallbusinessowner, quoted by the page as the top comment on a 2026 thread with 151 replies, 2026", TOP_COMMENT),
  market(R2.own, "forum, Reddit commenter, quoted by the page", OWN_COMMENT),
  market(R2.search, "forum, Reddit commenter in the 2026 threads, quoted by the page, 2026", SEARCH_COMMENT),
];

/** Run 2's research, cut to what the renderers read: three verbatims with their ledger rows. */
export const RUN2_DOSSIER: Dossier = {
  verbatims: [
    { id: "V1", text: `"${TOP_COMMENT}"`, source_url: null, source_type: "forum", speaker_role: "customer", tags: ["belief"], desire_cluster: null, intensity_marker: false, duration_marker: false, date: "2026" },
    { id: "V2", text: `"${OWN_COMMENT}"`, source_url: null, source_type: "forum", speaker_role: "owner", tags: ["belief"], desire_cluster: null, intensity_marker: false, duration_marker: false, date: null },
    { id: "V29", text: `"I spent weeks looking for someone to build it and gave up."`, source_url: null, source_type: "forum", speaker_role: "owner", tags: ["frustration"], desire_cluster: "done for you", intensity_marker: false, duration_marker: true, date: null },
  ],
  themes: [{ name: "customers skip a business with no site", tag: "belief", count: 3, verbatim_ids: ["V1"], confidence: "low" }],
  competitor_table: [],
  logo_swap_result: "The 24-hour handover is the one line a competitor cannot sign.",
  awareness_by_segment: [{ traffic: "cold", label: "owners with no site", awareness: "problem_aware", evidence: "They say they know they need one." }],
  sophistication: { stage: "3", evidence: "Builders and agencies both promise a fast site." },
  proof_inventory: [],
  objection_map: [],
  resident_emotion: { emotion: "dread of the online side", evidence: "They put it off.", verbatim_ids: ["V29"] },
  story_inventory: [],
  speaker: { name: SPEAKER.name, role: SPEAKER.role, stake: null, source: null },
  forces: { push: "customers who look them up and find nothing", pull: "a site that is simply there", anxiety: "a designer who disappears", habit: "a Facebook page", dominant: "push" },
  first_week_experience: null,
  refund_history: null,
  unsourced_hypotheses: [],
  sources: [],
} as unknown as Dossier;

/** Run 2's winning angle, as stored: its proof is the feature row, and its lead verbatim is V29. */
export const RUN2_ANGLE: AngleRow = {
  id: "a1",
  kept_as_loser: false,
  candidate: {
    id: "A01",
    core_desire: "Get the website part handled for me so I can stop dreading it and get on with running the business",
    cluster: "done for you",
    k: 8,
    promise: "customers who look you up finding a real business website by this time tomorrow",
    mechanism: "my team designing your whole website for you and handing it over live and hosted within 24 hours, so you never build or set up a thing",
    big_idea: "Your website, done and live by tomorrow",
    lead_verbatim_id: "V29",
    belief_to_displace: "Getting a website means weeks of searching, building it yourself or chasing a designer (V29, V16)",
    proof_asset: "The feature row: a brand new website, already designed, turned over fully hosted within 24 hours",
    proof_ledger_refs: [R2.day],
    search_origin: "unused_fact",
    serves_purpose: false,
    purpose_fit: "none",
  },
} as unknown as AngleRow;

/** Run 2, version 1: the first draft. Line one is about the reader; the next sentence quotes a stranger. */
export const RUN2_DRAFT1: Section[] = [
  sec("subject", null, [blk("subject-1", "subject", "your website")]),
  sec("observation", "Why you", [
    blk("observation-1", "greeting", "Hi,"),
    blk("observation-2", "paragraph", `I looked you up and found no website. The top comment on one Reddit thread was "${TOP_COMMENT}" [[L:${R2.top}]]`),
  ]),
  sec("problem_or_case", "What I do", [
    blk("problem_or_case-1", "paragraph", `My team designs your website and hands it over live within 24 hours [[L:${R2.day}]], so you never build a thing. $399 covers the site, a year online and small changes [[L:${R2.price}]].`),
  ]),
  sec("question", "One easy yes", [blk("question-1", "paragraph", "Want my team to build yours?")]),
  sec("signoff", null, [blk("signoff-1", "signoff", "Chris")]),
  sec("followup", "Follow-up", [
    blk("followup-1", "paragraph", `After the first year, it's $149 a year [[L:${R2.yearly}]], and that keeps your site online with small updates. Reply yes and my team starts on yours.`),
    blk("followup-2", "signoff", "Chris"),
  ]),
];

/** Run 2, version 5: the final the owner called "ai slop" beside the hand-written email. */
export const RUN2_FINAL: Section[] = [
  sec("subject", null, [blk("subject-1", "subject", "your website")]),
  sec("observation", "Why you", [
    blk("observation-1", "greeting", "Hi,"),
    blk("observation-2", "paragraph", `I'm Chris Walker of Superstar SEO [[L:${R2.speaker}]]. A Reddit thread's top comment was "${TOP_COMMENT}" [[L:${R2.top}]]`),
  ]),
  sec("problem_or_case", "What I do", [
    blk("problem_or_case-1", "paragraph", `My team designs your website and puts it live within 24 hours [[L:${R2.day}]], so by this time tomorrow the customers who look you up find a real business website, and you never build a thing. $399 [[L:${R2.price}]], then $149 a year [[L:${R2.yearly}]], small changes included.`),
  ]),
  sec("question", "One easy yes", [blk("question-1", "paragraph", "Want my team to build yours?")]),
  sec("signoff", null, [blk("signoff-1", "signoff", "Chris Walker")]),
  sec("followup", "Follow-up", [
    blk("followup-1", "paragraph", `"${OWN_COMMENT}" [[L:${R2.own}]] Reply yes and my team starts on yours.`),
    blk("followup-2", "signoff", "Chris Walker"),
  ]),
];

const R2_RESULT_LINE = `My team designs your website and puts it live within 24 hours [[L:${R2.day}]], so by this time tomorrow the customers who look you up find a real business website, and you never build a thing. $399 covers the site, a year online and small changes [[L:${R2.price}]]. After that, it's $149 a year [[L:${R2.yearly}]].`;
const R2_INTRO = `I'm Chris Walker of Superstar SEO [[L:${R2.speaker}]].`;
const R2_TOP_LINE = `The top comment on one Reddit thread was "${TOP_COMMENT}" [[L:${R2.top}]]`;
/** Run 2, version 2: the first revision. It replaced the line about the reader with who the sender is and why he writes. */
const RUN2_V2 = version(RUN2_FINAL, {
  "observation-2": `${R2_INTRO} I write to local businesses because of what their customers post online. ${R2_TOP_LINE}`,
  "problem_or_case-1": R2_RESULT_LINE,
  "followup-1": `Another Reddit commenter wrote, "${OWN_COMMENT}" [[L:${R2.own}]] After the first year you pay $149 a year [[L:${R2.yearly}]] to keep your site online with small updates. Reply yes and my team starts on yours.`,
});
/** Run 2, version 3: the second revision. */
const RUN2_V3 = version(RUN2_V2, {
  "observation-2": `${R2_INTRO} I write to local businesses because of one thing customers say online. ${R2_TOP_LINE}`,
  "followup-1": `I read one more Reddit comment I keep thinking about. "${OWN_COMMENT}" [[L:${R2.own}]] Reply yes and my team starts on yours.`,
});
/** Run 2, version 4: the tell edit, which wrote a reason for writing that no row holds. */
const RUN2_V4 = version(RUN2_V3, { "observation-2": `${R2_INTRO} I write to local businesses because of a Reddit thread. Its top comment was "${TOP_COMMENT}" [[L:${R2.top}]]` });
/** Every saved version of run 2, in order: the first draft, two revisions, the tell edit, the last revision. */
export const RUN2_VERSIONS: Section[][] = [RUN2_DRAFT1, RUN2_V2, RUN2_V3, RUN2_V4, RUN2_FINAL];

/** Run 2, first review, as stored: a stranger's comment protected, a tagged verbatim asked for, and the sender's full name asked for. */
export const RUN2_EDITORIAL_1: EditorialVerdict = verdict({
  verdict: "REJECT",
  reject_gate: "A",
  prediction: "lose",
  what_works: [
    { quote: `The top comment on one Reddit thread was "${TOP_COMMENT}" [[L:${R2.top}]]`, why: "It carries the market's push in a customer's own voice, tagged, and it puts the failure on a stranger's habit rather than telling the owner his pain." },
    { quote: "Want my team to build yours?", why: "One easy yes, answerable in a word, asking for interest rather than a meeting." },
    { quote: `$399 covers the site, a year online and small changes [[L:${R2.price}]].`, why: "The offer in one plain line, at ledger precision, with no apology." },
  ],
  one_thing: {
    quote: `My team designs your website and hands it over live within 24 hours [[L:${R2.day}]], so you never build a thing.`,
    fails: "Gate A: the promise slot reads as the deliverable (a site live in 24 hours) plus time avoided. The customers who look him up, which is the memo's promise, never appear, so the readback does not match the memo.",
    do: `Keep the 24-hour carrier and say the result as what happens to him. The customers who look him up find a real business website by this time tomorrow; the saving stays a clause. Rewritten line: "My team designs your website and puts it live within 24 hours [[L:${R2.day}]], so by this time tomorrow the customers who look you up find a real business website, and you never build a thing."`,
  },
  secondary_notes: [
    {
      quote: `After the first year, it's $149 a year [[L:${R2.yearly}]], and that keeps your site online with small updates.`,
      fails: "Format followup rule: the first line should open on a new thing that moves him. Opening on a renewal fee offers no new reason to reply, and it lands on the recurring-charge fear the research holds (V35).",
      do: `Open the follow-up on a new reason customers need to find him, from a tagged verbatim. Keep the $149 sentence second and 'Reply yes' last. Example first line: "I keep coming back to another line from those threads: "${SEARCH_COMMENT}" [[L:${R2.search}]]"`,
    },
    { quote: "Chris", fails: "Rule 19 and the format's who-and-why: a first name alone leaves a cold reader asking which Chris and why he is writing.", do: `Sign with the full name the ledger holds, with no title line. Example: "Chris Walker"` },
  ],
  do_not_touch: [`The top comment on one Reddit thread was "${TOP_COMMENT}" [[L:${R2.top}]]`, "Want my team to build yours?", `$399 covers the site, a year online and small changes [[L:${R2.price}]].`, "your website"],
});

/** Run 2, second review, as stored: the self-introduction protected, example lines about the sender and from a forum, and a note that quotes the machine report. */
export const RUN2_EDITORIAL_2: EditorialVerdict = verdict({
  verdict: "REVISE",
  what_works: [
    { quote: `The top comment on one Reddit thread was "${TOP_COMMENT}"`, why: "A ledgered verbatim that gives the reader the push (customers skip him) as a fact about the market, never as his own history." },
    { quote: "Want my team to build yours?", why: "One question, a one-word yes, asks for interest and not a meeting." },
    { quote: "I'm Chris Walker of Superstar SEO.", why: "Names the speaker and his company in a few words with no resume opener." },
  ],
  one_thing: {
    quote: "My team designs your website and puts it live within 24 hours, so by this time tomorrow the customers who look you up find a real business website, and you never build a thing.",
    fails: "Rule 8 and rule 1: a done-for-you product is promised with what it brings, and this promise stops at the site existing (the deliverable) one step short of the customer the V1 quote says he is losing.",
    do: `Carry the promise one step past the site to the customer who does business with him instead of skipping him, keep the 24 hours and the 'never build a thing' clause, and add no number. Example: "My team designs your website and puts it live within 24 hours, so by this time tomorrow the customers who look you up find a real business and call you, and you never build a thing."`,
  },
  secondary_notes: [
    {
      quote: `Another Reddit commenter wrote, "${OWN_COMMENT}" After the first year you pay $149 a year to keep your site online with small updates.`,
      fails: "Format follow-up musts: its first line opens on a stranger's words instead of the sender's, and the $149 sentence says the first email again.",
      do: `Open on the sender bringing the one new thing, keep the quotation as written, and cut the $149 sentence. Example: "I keep coming back to one more line from Reddit: "${OWN_COMMENT}""`,
    },
    {
      quote: "I write to local businesses because of what their customers post online.",
      fails: "Rule 11: the Reddit commenter is a buyer in general, not this owner's customer, so 'their customers' stretches the verbatim.",
      do: `Say it as customers in general. Example: "I write to local businesses because of what customers post online."`,
    },
    {
      quote: "MECHANICAL REPORT: cold_email.words<=100 (actual 143)",
      fails: "The report counted the follow-up with email one. Email one alone runs about 97 words, so the hard gate is not actually failed.",
      do: "Confirm the count on email one alone after the revision, and keep email one at or under 100 words. The joined price line above frees the words the promise rewrite adds.",
    },
  ],
  do_not_touch: [`The top comment on one Reddit thread was "${TOP_COMMENT}"`, "Want my team to build yours?", "I'm Chris Walker of Superstar SEO.", "Reply yes and my team starts on yours.", "your website"],
});

/** Run 2, last review, as stored: a Gate D reject that quotes a machine gate's id; the last revision then brought the count under the limit. */
export const RUN2_EDITORIAL_3: EditorialVerdict = verdict({
  verdict: "REJECT",
  reject_gate: "D",
  one_thing: {
    quote: `I read one more Reddit comment I keep thinking about. "${OWN_COMMENT}" [[L:${R2.own}]] Reply yes and my team starts on yours.`,
    fails: "Gate D: the mechanical report hard-fails the format gate cold_email.words<=100 at 126 counted words, and that count includes this follow-up. The follow-up also runs past its three-sentence limit.",
    do: `Bring the counted words to 100 or under by cutting setup words, never the quote, the promise or an offer term. Example: Another Reddit commenter wrote, "${OWN_COMMENT}"`,
  },
  do_not_touch: [
    `"${TOP_COMMENT}" [[L:${R2.top}]]`,
    "Want my team to build yours?",
    "Reply yes and my team starts on yours.",
    `"${OWN_COMMENT}" [[L:${R2.own}]]`,
    `I'm Chris Walker of Superstar SEO [[L:${R2.speaker}]].`,
  ],
});

/** Every saved review of both runs, in order. */
export const RUN1_EDITORIALS: EditorialVerdict[] = [RUN1_EDITORIAL_1, RUN1_EDITORIAL_2, RUN1_EDITORIAL_3];
export const RUN2_EDITORIALS: EditorialVerdict[] = [RUN2_EDITORIAL_1, RUN2_EDITORIAL_2, RUN2_EDITORIAL_3];

/** Run 2: the fact check's fabrication flag on the opening (attempt 3), as stored. */
export const RUN2_FABRICATION_FLAG: FactualOutput["flags"][number] = {
  quote: `I'm Chris Walker of Superstar SEO [[L:${R2.speaker}]]. I write to local businesses because of a Reddit thread.`,
  rule: "§8.3 test 10: a narrative claim no ledger row holds",
  issue: "No row holds that the sender writes to local businesses because of a Reddit thread.",
  suggested_rewrite: `I'm Chris Walker of Superstar SEO [[L:${R2.speaker}]].`,
  severity: "fatal",
  claim_type: "narrative",
  claim_id: R2.speaker,
  test: 10,
  fabrication: true,
};

/** Run 2, last mechanical report, as stored: no hard fail. */
export const RUN2_MECHANICAL_STORED: MechanicalReport = report({ word_count: 106 });
/** Run 2: the flags left pending on the final draft, both from the fact check and both the user's call. */
export const RUN2_PENDING_STORED = [
  {
    source: "factual",
    kind: "test_8:feature",
    severity: "medium",
    quote: `My team designs your website and puts it live within 24 hours [[L:${R2.day}]], so by this time tomorrow the customers who look you up`,
    issue: `"By this time tomorrow" starts the 24-hour clock when the reader opens the email, but the row and the offer block promise only that the site is live "within 24 hours" and do not say when the clock starts.`,
  },
  { source: "factual", kind: "test_9:ad_identity", severity: "low", quote: "Chris Walker", issue: "The commercial cold email and its follow-up close with a name only, with no postal address and no way to opt out." },
];
/** Run 2: what the ship step printed for the user, though the final report had no hard fail. */
export const RUN2_ATTENTION_STORED = [
  "Check this (copy chief): the last revision worked on this note, and nobody reviewed it again: Gate D: the mechanical report hard-fails the format gate cold_email.words<=100 at 126 counted words, and that count includes this follow-up. The follow-up also runs past its three-sentence limit.",
];

// ---- the email the owner approved, built by hand (the calibration case; never an exemplar, never prompt text)

export const APPROVED: Section[] = [
  sec("subject", null, [blk("subject-1", "subject", "no website yet")]),
  sec("observation", null, [blk("observation-1", "greeting", "Hi,"), blk("observation-2", "paragraph", "I couldn't find a website for your business.")]),
  sec("problem_or_case", null, [
    blk("problem_or_case-1", "paragraph", "People look a business up before they call. With no site, there is nothing of yours for them to find."),
    blk("problem_or_case-2", "paragraph", `I'll build yours in 24 hours [[L:${R1.day}]] for $399 [[L:${R1.price}]], hosting included. Then $149 a year [[L:${R1.yearly}]] keeps it hosted, and I make your small updates myself.`),
  ]),
  sec("question", null, [blk("question-1", "paragraph", "Reply yes and I'll start on yours.")]),
  sec("signoff", null, [blk("signoff-1", "signoff", "Chris")]),
];

/** The approved email as the reader meets it: no ledger tags. */
export const APPROVED_TEXT = [
  "no website yet",
  "Hi,",
  "I couldn't find a website for your business.",
  "People look a business up before they call. With no site, there is nothing of yours for them to find.",
  "I'll build yours in 24 hours for $399, hosting included. Then $149 a year keeps it hosted, and I make your small updates myself.",
  "Reply yes and I'll start on yours.",
  "Chris",
];

// ---- a step context for either run

type Run = { offer: unknown; brief: OfferBrief; claims: ClaimRow[]; dossier?: Dossier | null; angle?: AngleRow | null };
export const RUN1: Run = { offer: RUN1_OFFER, brief: RUN1_BRIEF, claims: RUN1_CLAIMS, dossier: null, angle: null };
export const RUN2: Run = { offer: RUN2_OFFER, brief: RUN2_BRIEF, claims: RUN2_CLAIMS, dossier: RUN2_DOSSIER, angle: RUN2_ANGLE };

/** A step context for one of the runs: the cold email by default, any other format for the messages that must not change. */
export function runCtx(run: Run, over: Partial<StepContext> = {}): StepContext {
  return {
    db: {} as StepContext["db"],
    generation: { id: "g-cold", workspace_id: "w", options: { length: "standard", skip_offer: true } } as unknown as StepContext["generation"],
    offer: run.offer as StepContext["offer"],
    brief: run.brief,
    claims: run.claims,
    config: null,
    questions: [],
    variant: null,
    dossier: run.dossier ?? null,
    voice: null,
    format: COLD,
    angles: run.angle ? [run.angle] : [],
    winningAngle: run.angle ?? null,
    drafts: [],
    latestDraft: null,
    stepOutputs: {},
    revisionCycles: 0,
    attempt: 1,
    promptVersions: {},
    progress: () => Promise.resolve(),
    partial: null,
    savePartial: () => Promise.resolve(),
    timeBudgetMs: 1,
    startedAt: 0,
    ...over,
  } as StepContext;
}
