/**
 * The reader as the user gave him (docs/04 Section 9, the owner's rule of 2026-12-10 for the cold email): who the
 * offer is for, his situation, a reader fact in what the user asked the piece to do, and the user's answers. A line
 * that states one of these is supported. It needs no ledger row, it is not an invented observation, and it is not a
 * weakening admission, which is about the product.
 *
 * Two readers use this file. The reviewers (the fact checker, the copy chief, the tell edit, the reviser) read the
 * block `readerFactsText` builds, so none of them flags, cuts or rewrites away the line that states the fact. The
 * detector and the edit guards read `exemptTermsFor`: the offer's own words, as before, and beside them the marked
 * terms for the reader's own state and words, and for the offer's own money amounts. An offer whose reader facts hold
 * no such phrase gets no marked reader term.
 *
 * `deskRulesText` is the block those four reviewers read in a piece that opens on the reader or quotes no stranger:
 * the reader facts, the format's two rules said once, and one line for the reviewer's own job. It is built in code
 * and goes into the user message, so it reaches a reviewer on deploy, whichever system text is published.
 */
import { type OfferBrief, parseSetup } from "../schemas/brief.ts";
import type { Section } from "../schemas/draft.ts";
import type { FormatSpec } from "../formats/spec.ts";
import { CACHE_BREAK } from "../prompts/types.ts";
import { deskGate, exemptTermsFrom, type GateClaim, offerAmountTerms, opensOnReader, quotesNoStranger, READER_NAME, readerWordTerms, SENDER_FIRST, SENDER_NAME, senderFirstLines, signoffExtraLines, SIGNOFF_ALSO, strangerQuoteLines } from "../tells.ts";
import { ADMISSION_RE, readerStateTerms } from "./admissions.ts";
import { parseOptions } from "./options.ts";

export interface ReaderFacts {
  /** who the reader is, in the user's words (the offer's setup), and as the brief holds him */
  who: string[];
  /** his situation, as the brief holds it */
  situation: string | null;
  /** what the user asked this piece to do, verbatim: a fact about the reader in it is a fact the user gave */
  purpose: string | null;
  /** the product as the user described it, when the sentence says who it is for */
  product: string | null;
  /** the user's answers to the open questions */
  answers: { question: string; answer: string }[];
}

type OfferLike = { name?: string | null; setup?: unknown; audience?: string | null } | null | undefined;
type QuestionLike = { question: string; answer: string | null };

const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() === b.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A sentence that says who a thing is for: "for local businesses with no website", "to owners who have no site". */
const FOR_WHOM_RE = /\b(?:for|to|who|whose|reach(?:es|ing)?|target(?:s|ing)?)\b/gi;
const SELLER_WORD_RE = /\b(?:we|our|ours|us|my|mine|i)\b/i;

/**
 * The phrases of a text that say what the reader lacks or has not done, when the text ties them to the people the
 * thing is for ("websites for local businesses with no website"). A sentence about the product itself ("a planned
 * subscription with no website yet") ties its admission to no one, so nothing is taken from it: rule 12 still reads it.
 */
export function readerPhrasesIn(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const sentence of squash(text).split(/(?<=[.!?;])\s+/)) {
    for (const m of sentence.matchAll(new RegExp(ADMISSION_RE.source, "gi"))) {
      const before = sentence.slice(0, m.index ?? 0);
      const tie = Array.from(before.matchAll(new RegExp(FOR_WHOM_RE.source, "gi"))).pop();
      if (!tie) continue;
      const between = before.slice(tie.index ?? 0);
      if (/[,;:]/.test(between) || SELLER_WORD_RE.test(between) || between.trim().split(/\s+/).length > 9) continue;
      out.push(m[0]);
    }
  }
  return out;
}

/** The facts the user gave about the reader, from the offer's setup, the brief, the piece's purpose and the answers. */
export function readerFactsOf(input: { offer: OfferLike; brief: OfferBrief | null | undefined; purpose?: string | null; questions?: QuestionLike[] | null }): ReaderFacts {
  const setup = parseSetup(input.offer?.setup);
  const who: string[] = [];
  for (const w of [setup.reader, input.brief?.audience?.who]) {
    const t = squash(w);
    if (t && !who.some((x) => same(x, t))) who.push(t);
  }
  if (!who.length && squash(input.offer?.audience)) who.push(squash(input.offer?.audience));
  const product = squash(setup.product_sentence);
  return {
    who,
    situation: squash(input.brief?.audience?.situation) || null,
    purpose: squash(input.purpose) || null,
    product: product && readerPhrasesIn(product).length ? product : null,
    answers: (input.questions ?? []).filter((q) => squash(q.answer)).map((q) => ({ question: squash(q.question), answer: squash(q.answer) })),
  };
}

/** The same, from what a step holds. */
export function readerFactsFor(ctx: { offer?: OfferLike; brief?: OfferBrief | null; generation?: { options?: unknown } | null; questions?: QuestionLike[] | null }): ReaderFacts {
  return readerFactsOf({ offer: ctx.offer, brief: ctx.brief, purpose: parseOptions(ctx.generation?.options).purpose ?? null, questions: ctx.questions });
}

export function hasReaderFacts(f: ReaderFacts): boolean {
  return f.who.length > 0 || !!f.situation;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

/** What a line that states one of the reader facts is, and is not: the rule every reviewer of the piece reads. */
export const READER_FACTS_RULE =
  `A line that states one of these is supported. It is not an invented observation. It is not a weakening admission: rule 12 is about the product and its examples, never about the reader. It is not his history told back to him (Section 7.1, tell 14): it is his state now. No note flags it, cuts it or rewrites it away, and no rewrite puts the sender in its place. The sender may say it in the first person as what he found when he looked for the reader's business, inside the sentence that states it: that sentence is this fact, not a narrative claim, and it needs no row. What stays unsupported is detail beyond these lines: a named post or page, a number, a date, a place the sender looked, a thing he noticed, or a sentence that is only about his looking.`;

/**
 * The block the fact checker, the copy chief, the tell edit and the reviser read: the reader facts and the rule that
 * a line stating one is supported. Empty when the user gave nothing about the reader.
 */
export function readerFactsText(f: ReaderFacts): string {
  if (!hasReaderFacts(f)) return "";
  return [
    `THE READER, AS THE USER GAVE HIM (facts the user gave about the reader; they need no ledger row)`,
    ...f.who.map((w, i) => `${i === 0 ? "Who he is" : "Who he is, as the brief holds it"}: ${clip(w, 400)}`),
    f.situation ? `His situation: ${clip(f.situation, 400)}` : "",
    f.product ? `In the product as the user described it: ${clip(f.product, 400)}` : "",
    f.purpose ? `In what the user asked for: ${clip(f.purpose, 600)}` : "",
    ...f.answers.slice(0, 12).map((a) => `Answered by the user: ${clip(a.question, 200)} ${clip(a.answer, 300)}`),
    READER_FACTS_RULE,
  ].filter(Boolean).join("\n");
}

/**
 * The marked exempt terms the reader facts give: his state ("reader:website") from who he is, his situation, and the
 * phrases the purpose, the product sentence and the answers tie to the people the offer is for; and the words of who
 * he is and his situation ("readerword:office"), for an opening that says the fact back to him.
 */
export function readerExemptTerms(f: ReaderFacts): string[] {
  const tied = [f.purpose, f.product, ...f.answers.map((a) => a.answer)].flatMap((t) => readerPhrasesIn(t));
  return [...readerStateTerms(...f.who, f.situation, ...tied), ...readerWordTerms(...f.who, f.situation)];
}

type ClaimLike = { role?: string | null; claim_text?: string | null; precision?: string | null; user_decision?: string | null };

/**
 * The offer's own money amounts, as marked exempt terms ("amount:399"): from its price, its terms, its lead offer and
 * its offer-term rows. A first sentence that says only these to the reader ("You pay $399 for the site and its
 * hosting.") is the price as his terms, not his habit told back to him (Section 7.1, tell 14).
 */
export function offerAmountsFor(ctx: { offer?: OfferLike; brief?: OfferBrief | null; claims?: ClaimLike[] | null }): string[] {
  const setup = parseSetup(ctx.offer?.setup);
  const rows = (ctx.claims ?? []).filter((c) => c.role === "offer_term" && c.user_decision !== "drop").flatMap((c) => [c.claim_text, c.precision]);
  return offerAmountTerms(ctx.brief?.price?.text, ctx.brief?.terms, ctx.brief?.lead_offer, setup.lead_offer, setup.product_sentence, ...rows);
}

/** Words of a speaker's role line that say what he is, not whose he is ("CEO & Founder Superstar SEO"): the rest is his company. */
const ROLE_WORDS = new Set("ceo cto coo cfo cmo founder co-founder cofounder owner co-owner president vice director head manager partner principal consultant designer developer freelancer specialist expert strategist marketer copywriter chief officer executive lead vp and of at the for with in a an & by from".split(" "));

/**
 * The sender's company in his role line: the capitalised words left once the role words are out ("Superstar SEO" of
 * "CEO & Founder Superstar SEO"), when they read as a name: two words or more, a word in capitals, or a word of the
 * offer's own name. "Head of Growth" has none.
 */
export function companyOf(role: string | null | undefined, offerName?: string | null): string | null {
  const tokens = squash(role).split(/\s+/).map((t) => t.replace(/^[^\p{L}\p{N}&]+|[^\p{L}\p{N}&]+$/gu, ""));
  const named = new Set((offerName ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  let run: string[] = [];
  const runs: string[][] = [];
  for (const t of [...tokens, ""]) {
    if (t && !ROLE_WORDS.has(t.toLowerCase()) && /^\p{Lu}/u.test(t)) run.push(t);
    else if (run.length) {
      runs.push(run);
      run = [];
    }
  }
  const name = runs.find((r) => r.length >= 2 || r.some((w) => w.length >= 2 && w === w.toUpperCase() && /\p{L}/u.test(w)) || r.some((w) => named.has(w.toLowerCase())));
  return name ? name.join(" ") : null;
}

type SenderCtx = { offer?: OfferLike; brief?: OfferBrief | null; generation?: { options?: unknown } | null };

/**
 * The sender as the gates read him (docs/04 Section 9), as marked exempt terms: his first name, his other names and his
 * company, from the brief's speaker or the setup's, and what the user's instructions for this piece ask the sign-off to
 * carry beside the first name (his company, his last name, his title).
 */
export function senderTerms(ctx: SenderCtx): string[] {
  const setup = parseSetup(ctx.offer?.setup);
  const name = squash(ctx.brief?.speaker?.name ?? setup.speaker_name);
  const role = ctx.brief?.speaker?.role ?? setup.speaker_role ?? null;
  // initials ("M.") are no name of their own
  const parts = name.split(/\s+/).map((w) => w.replace(/[^\p{L}'’-]/gu, "")).filter((w) => w.length > 1);
  const out: string[] = [];
  if (parts[0]) out.push(SENDER_FIRST + parts[0]);
  for (const p of parts.slice(1)) out.push(SENDER_NAME + p);
  const company = companyOf(role, ctx.offer?.name);
  if (company) out.push(SENDER_NAME + company);
  const options = parseOptions(ctx.generation?.options);
  const asked = [options.instructions, options.purpose].filter(Boolean).join(" ");
  // what the user asked the sign-off to carry beside the first name: his company, his last name, his title
  if (/\bsign(?:s|ed|ing)?\b(?!\s+up)|\bsign-?off\b|\bsignature\b/i.test(asked)) {
    if (company && (/\b(?:company|business name|agency name|studio name|brand)\b/i.test(asked) || asked.toLowerCase().includes(company.toLowerCase()))) out.push(SIGNOFF_ALSO + company);
    for (const p of parts.slice(1)) if (/\b(?:full name|last name|surname)\b/i.test(asked) || asked.includes(p)) out.push(SIGNOFF_ALSO + p);
    if (role && /\b(?:title|role|position)\b/i.test(asked)) out.push(SIGNOFF_ALSO + role);
  }
  return out;
}

/** Words that open a sentence and name no one ("Cold email to Dana", "She posted"). */
const SENTENCE_OPENERS = new Set("the a an this that these those she he they we i it her his their our my your cold write email send please hi hello dear to for from about one".split(" "));

/**
 * The names the user gave for the reader or his business in what he asked the piece to do and in his answers ("Cold
 * email to Dana at Rise Bakery." gives "Dana" and "Rise Bakery"), as marked exempt terms: runs of capitalised words,
 * less a sentence's opening word and any run made only of `notTheReader` words (the sender's names, the offer's own).
 */
export function readerNameTerms(f: ReaderFacts, notTheReader: string[] = []): string[] {
  const skip = new Set(notTheReader.map((w) => w.toLowerCase()));
  const out = new Set<string>();
  for (const text of [f.purpose, ...f.answers.map((a) => a.answer)]) {
    for (const sentence of squash(text).split(/(?<=[.!?;:])\s+/)) {
      for (const m of sentence.matchAll(/\p{Lu}[\p{L}\p{N}'’&-]*(?:\s+\p{Lu}[\p{L}\p{N}'’&-]*)*/gu)) {
        let words = m[0].split(/\s+/).map((w) => w.replace(/['’]s$/, ""));
        if (sentence.slice(0, m.index ?? 0).trim() === "") {
          if (words.length < 2 || SENTENCE_OPENERS.has(words[0].toLowerCase())) words = words.slice(1);
        }
        words = words.filter((w) => w !== "I");
        if (!words.length || words.every((w) => skip.has(w.toLowerCase()) || SENTENCE_OPENERS.has(w.toLowerCase()))) continue;
        if (words.length === 1 && words[0].length < 3) continue;
        out.add(READER_NAME + words.join(" "));
      }
    }
  }
  return Array.from(out);
}

/**
 * The exempt terms of an offer for the detector and the guards: the literal words of what it sells (its name and the
 * product's), the reader's own state and words as the user gave them, the offer's own money amounts, and the names the
 * gates of a piece that opens on the reader read: the reader's business as the user named it, and the sender's own.
 */
export function exemptTermsFor(ctx: { offer?: OfferLike; brief?: OfferBrief | null; generation?: { options?: unknown } | null; questions?: QuestionLike[] | null; claims?: ClaimLike[] | null }): string[] {
  const own = exemptTermsFrom(ctx.offer?.name, ctx.brief?.product_name);
  const facts = readerFactsFor(ctx);
  const sender = senderTerms(ctx);
  const ours = [...own, ...(ctx.offer?.name ?? "").split(/\s+/), ...(ctx.brief?.product_name ?? "").split(/\s+/), ...sender.flatMap((t) => t.slice(t.indexOf(":") + 1).split(/\s+/))];
  return [...own, ...readerExemptTerms(facts), ...offerAmountsFor(ctx), ...readerNameTerms(facts, ours), ...sender];
}

// ---- what the desk reads in a piece that opens on the reader or quotes no stranger (docs/04 Section 9)

/** The four reviewers of a draft. */
export type DeskRole = "fact_check" | "copy_chief" | "tell_edit" | "reviser";

/** True when the format carries one of the two rules the desk block states: line one about the reader, or no stranger quoted. */
export function readsDeskRules(spec: FormatSpec | null | undefined): boolean {
  return !!spec && (opensOnReader(spec) || quotesNoStranger(spec));
}

const LINE_ONE_HEAD = `IN THIS PIECE LINE ONE IS ABOUT THE READER (the format's rule, Section 9).`;
const LINE_ONE_WITH_FACT = `The first sentence of email one states the fact that puts him on the list, as the user gave it above.`;
const LINE_ONE_NO_FACT = `No fact about this reader is on file, so the first sentence of email one is a plain fact of the trade or the situation the offer is for, or one question he answers in a word.`;
const LINE_ONE_REST = `A sentence that says the sender's name, his company or his trade before the sign-off is a fault to fix, never a strength and never a line to protect. An opening that is rewritten becomes his state now, a fact of his trade or a question he answers in a word. The sender may say the reader's fact as what he found when he looked for the reader's business, in that one sentence; the opening is never the sender's own story, count or trade. The sender signs with his first name alone. That first name, with the from line, is where this piece meets rule 19 and Gate B's speaker test, so no note asks for a full name, a title, a company, or who the sender is and why he writes.`;

const QUOTES_NO_ONE = `THIS PIECE QUOTES NO ONE (the format's rule, Section 9). No line quotes or cites a forum, a thread, a commenter, a reviewer, or an unnamed owner or customer, with a ledger tag or without one. A line that does is a fault to fix, never a strength and never a line to protect. What his market does or says is the sender's own plain sentence. That sentence needs no ledger tag when it holds no number, no name and no share of the market (no "most", no "nine in ten").`;

/** One reviewer's own job under the two rules: `first` when line one is about the reader, `none` when no stranger is quoted. */
const ROLE_LINES: Record<DeskRole, { first: string; none: string }> = {
  fact_check: {
    first: `For this fact check: flag no line for stating the reader as the user gave him, and write no rewrite that cuts that line or puts the sender in its place. A detail beyond the reader facts (a named post or page, a number, a date, a place the sender looked, a thing he noticed) is still flagged.`,
    none: `No rewrite brings in a quotation or a source. A sentence about his market in the sender's own words, with no number, no name and no share of the market in it, is a plain fact of the reader's work, not an unsupported claim.`,
  },
  copy_chief: {
    first: `For this review: never list a sentence about the sender under what works or DO NOT TOUCH, and write no example line that holds one. When one stands in the draft, the note says to cut it or to say it as what the reader gets, done for his own business; the sender's trade with "like yours" added is still the sender's trade.`,
    none: `Never list a line that quotes or cites a stranger under what works or DO NOT TOUCH, and write no example line that holds one. No note asks for a tag, a source or a quotation beside a plain sentence about his market.`,
  },
  tell_edit: {
    first: `For this edit: the words that state the reader's state are a fact on file. They are not a weakening admission, which is about the product, and not his history told back to him. They stay as written, in the subject line and in line one. No edit writes a sentence about the sender, and no edit puts the sender at the front of line one.`,
    none: `No edit adds a quotation, a source or a tag to a plain sentence about his market.`,
  },
  reviser: {
    first: `For this revision: keep the line that states the reader as the user gave him, whatever a note says about it. A sentence about the sender is cut, or rewritten as what the reader gets, done for his own business; the sender's trade with "like yours" added is still the sender's trade. The desk keeps the opening as written when a revision replaces the reader's fact or puts the sender before it.`,
    none: `A quoted or cited stranger's point is said as the sender's own plain sentence, with no quotation marks, no source and no tag, or it is cut.`,
  },
};

/**
 * The block a reviewer reads in a piece that opens on the reader or quotes no stranger: the reader as the user gave
 * him, the format's rules, and the reviewer's own job under them. Empty for every other format, so their messages
 * stay as they were.
 */
export function deskRulesText(ctx: { format?: FormatSpec | null; offer?: OfferLike; brief?: OfferBrief | null; generation?: { options?: unknown } | null; questions?: QuestionLike[] | null }, role: DeskRole): string {
  const spec = ctx.format;
  if (!spec || !readsDeskRules(spec)) return "";
  const first = opensOnReader(spec);
  const none = quotesNoStranger(spec);
  const facts = readerFactsFor(ctx);
  const lines = ROLE_LINES[role];
  return [
    first ? readerFactsText(facts) : "",
    first ? `${LINE_ONE_HEAD} ${hasReaderFacts(facts) ? LINE_ONE_WITH_FACT : LINE_ONE_NO_FACT} ${LINE_ONE_REST}` : "",
    none ? QUOTES_NO_ONE : "",
    [first ? lines.first : "", none ? lines.none : ""].filter(Boolean).join(" "),
  ].filter(Boolean).join("\n\n");
}

/** A block of stable material placed last before the cache break, so every call of the step reads it from the cache. */
export function beforeBreak(user: string, block: string): string {
  if (!block) return user;
  const i = user.indexOf(CACHE_BREAK);
  if (i < 0) return `${user}\n\n${block}`;
  return `${user.slice(0, i).trimEnd()}\n\n${block}\n\n${user.slice(i)}`;
}

/** One block of a message replaced by another, when the old one stands in it exactly once; otherwise the message as it was. */
export function swapBlock(user: string, old: string, next: string): string {
  if (!old || old === next || user.split(old).length - 1 !== 1) return user;
  return user.replace(old, () => next);
}

/**
 * The sentences the two machine gates count in this draft, as the copy chief and the reviser read them: each one
 * quoted, so a note can name it and a revision can change its block. Empty when the draft holds none.
 */
export function deskFaultsText(sections: Section[], spec: FormatSpec | null | undefined, claims: GateClaim[], role: "copy_chief" | "reviser", exemptTerms?: string[]): string {
  if (!spec || !readsDeskRules(spec)) return "";
  const sender = [...new Set(senderFirstLines(sections, spec, exemptTerms))];
  const stranger = [...new Set(strangerQuoteLines(sections, spec, claims))];
  const signoff = [...new Set(signoffExtraLines(sections, spec, exemptTerms))];
  const quoted = (xs: string[]) => xs.map((x) => `  - "${x}"`).join("\n");
  return [
    sender.length
      ? `SENTENCES ABOUT THE SENDER IN THIS DRAFT (the machine check counts each one; each is a fault under the format's rule${role === "reviser" ? "; cut it, or say it as what the reader gets, done for his own business, and keep the reader's fact in line one" : "; none is a strength, and none goes under DO NOT TOUCH"}):\n${quoted(sender)}`
      : "",
    stranger.length
      ? `LINES THAT QUOTE OR CITE A STRANGER IN THIS DRAFT (the machine check counts each one; each is a fault under the format's rule${role === "reviser" ? "; say its point as the sender's own plain sentence with no quotation marks, no source and no tag, or cut it" : "; none is a strength, and none goes under DO NOT TOUCH"}):\n${quoted(stranger)}`
      : "",
    signoff.length
      ? `A SIGN-OFF LONGER THAN THE SENDER'S FIRST NAME IN THIS DRAFT (the machine check counts each word beyond it; the sign-off is his first name alone, with his company only when the user's instructions ask for it${role === "reviser" ? "; sign with the first name" : "; it is no strength, and it goes under no DO NOT TOUCH"}):\n${quoted(signoff)}`
      : "",
  ].filter(Boolean).join("\n\n");
}

/**
 * The mechanical report as the desk reads it: each failed gate as a plain sentence. The stored report keeps the
 * machine form; a reviewer who reads that form quotes it back in a note, and the note reaches the user.
 */
export function deskMechanical<M extends { hard_fail_reasons: string[]; format_gate_failures: string[] }>(m: M | null): M | null {
  if (!m) return m;
  // the report joins its items with "; ", so a sentence gives up its closing period
  const said = (failure: string) => deskGate(failure).replace(/\.$/, "");
  return { ...m, hard_fail_reasons: m.hard_fail_reasons.map((r) => (r.startsWith("gate:") ? said(r) : r)), format_gate_failures: m.format_gate_failures.map(said) };
}
