/**
 * Pure post-processing for the review half of the pipeline: editorial flags, factual-flag discipline,
 * revision reconciliation (change only referenced blocks, honor DO NOT TOUCH) and the ship summary.
 */
import type { FormatSpec } from "../formats/spec.ts";
import type { Block, Section } from "../schemas/draft.ts";
import type { EditorialVerdict, FactualOutput, MechanicalReport, RevisionOutput, ColdRead } from "../schemas/review.ts";
import type { StepEffects } from "../steps/types.ts";
import { ClaimType, LEDGER_TAG } from "../schemas/common.ts";
import { blockText, blocksQuoted, droppedClaimIds, normalizeQuote, readerText, verifyDoNotTouch, type DoNotTouchResult } from "./ledger.ts";
import { stripNeverTells } from "./never_tells.ts";
import { rowFacts } from "./prompt_text.ts";
import { admissionsAdded, admissionsIn, keepsReaderState, readerStatesIn } from "./admissions.ts";
import { addressesReader, countWords, lineOneOf, opensOnReader, opensOnSender, ownerTellsIn, plainGate, plainReason, plainTell, productNameKey, quotesNoStranger, readerFactOnly, readerStateBlocks, senderFirst, senderLinesOf, sentences, signoffExtras, signoffLike, statesReaderFact, strangerLinesOf, type GateClaim } from "../tells.ts";
import { promiseOverlap, statesPromise } from "./tell_edit.ts";

type Flag = NonNullable<StepEffects["flags"]>[number];

// ---------------------------------------------------------------- editorial

/** Consistency rules the schema cannot express. Returns problems; empty means fine. */
export function validateEditorial(v: EditorialVerdict): string[] {
  const problems: string[] = [];
  if (v.verdict === "REJECT" && !v.reject_gate) problems.push("REJECT must name the gate that failed (reject_gate)");
  if (v.verdict !== "REJECT" && v.reject_gate) problems.push("reject_gate is set but the verdict is not REJECT");
  if (v.verdict !== "APPROVE" && !v.one_thing) problems.push(`${v.verdict} must carry THE ONE THING (one_thing)`);
  if (!v.prediction_reason.trim()) problems.push("prediction needs its one reason");
  if (v.secondary_notes.length > 5) problems.push("at most five secondary notes");
  return problems;
}

/** A direction that sends the user for proof the piece does not have, or asks for a NEEDS SOURCE mark (docs/04 §6). */
const ASKS_FOR_PROOF_RE = /\b(?:ask the user|the user (?:must|should|needs to)|add|collect|gather|supply)\b[^.]{0,30}\b(?:proof|customer results|results on file|testimonials?|case stud(?:y|ies)|reviews|a source)\b|\[\[NEEDS SOURCE\]\]/i;
const QUOTED_RE = /["“]([^"”]{8,})["”]/g;

/**
 * What the guards of a piece read beside the verdict: its format (a piece that opens on the reader carries the sender
 * gate, a piece that quotes no stranger carries that gate), the ledger rows (a quotation's tag says whose words it
 * holds) and the offer's exempt terms, with the reader's own state and words among them (draft/reader_facts.ts).
 */
export interface PieceGuards {
  spec?: FormatSpec | null;
  claims?: LedgerRow[];
  exemptTerms?: string[];
}
/** A ledger row as the guards read it: the gates need its id and type, the tag restore its text and the user's decision. */
export type LedgerRow = GateClaim & { claim_text?: string | null; user_decision?: string | null };

/** A direction that asks for more of the sender than the first name in his sign-off: a full name, a title, his company, who he is or why he writes. */
const ASKS_FOR_SENDER_RE = /\b(?:full name|last name|surname|family name|job title|title line|company name|business name|(?:his|the sender['’]s|the speaker['’]s) (?:title|company|business|role|credentials?|trade)|who (?:he|the sender|the speaker) is(?!\s+(?:writing|talking|speaking|selling)\s+to)|who is writing(?!\s+to)|why (?:he|the sender|the speaker) (?:is writing|writes)|who-and-why|introduc(?:e|es|ing) (?:himself|the sender|the speaker)|introduction of the (?:sender|speaker)|nam(?:e|es|ing) the (?:sender|speaker|company))\b/gi;
/** Words that turn such a phrase into a cut: "drop the company name", "with no title line", "never on who the sender is", "nothing says who the sender is". */
const CUT_BEFORE_RE = /\b(?:cut|cuts|drop|drops|remove|removes|delete|deletes|strip|strips|lose|loses|take out|takes out|without|never|no|not|nothing|none|nobody|no one|nor|instead of|rather than)\b|n['’]t\b/i;

/** True when a direction asks for the sender's full name, a title, his company, who he is or why he writes, and is not a cut of one. */
function asksForSender(todo: string): boolean {
  const own = todo.replace(new RegExp(QUOTED_RE.source, "g"), " "); // an example line is read as copy, not as the direction
  for (const sentence of own.split(/(?<=[.!?])\s+/)) {
    for (const m of sentence.matchAll(new RegExp(ASKS_FOR_SENDER_RE.source, "gi"))) {
      const before = sentence.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
      if (!CUT_BEFORE_RE.test(before)) return true;
    }
  }
  return false;
}

/** The example lines a direction carries: the text after its last "Example" or "Rewritten line" marker, else each quoted piece. */
function exampleLines(todo: string): string[] {
  let from = -1;
  for (const m of todo.matchAll(/\b(?:Example(?: [a-z]+){0,3}|Rewritten line|Rewrite)\s*:\s*/gi)) from = (m.index ?? 0) + m[0].length;
  if (from >= 0) {
    let ex = todo.slice(from).trim();
    // an example set in quotation marks may hold a quotation of its own: the outer pair goes, the inner one stays
    if (/^["“]/.test(ex) && /["”]$/.test(ex) && ex.length > 2) ex = ex.slice(1, -1).trim();
    return ex ? [ex] : [];
  }
  return Array.from(todo.matchAll(new RegExp(QUOTED_RE.source, "g")), (m) => m[1]);
}

type NoteFault = { kind: "proof" | "weak" | "sender" | "stranger"; text: string };

/** "Sign as Chris Walker, Superstar SEO", "sign off with Chris M. Walker": the name a direction spells out for the sign-off. */
const SIGN_AS_RE = /\b(?:[Ss]ign(?:s|ed|ing)?(?:\s+(?:it|off|the email|the note|this|each one))?\s+(?:as|with)|[Ss]ign-?off\s*(?::|reads?|to read|as|with))\s+["“]?(\p{Lu}[\p{L}\p{N}'’&-]*\.?(?:,?[ \t]+(?:(?:of|and|&)[ \t]+)?\p{Lu}[\p{L}\p{N}'’&-]*\.?)*)/gu;
const SHORT_QUOTED_RE = /["“]([^"”\n]{2,60})["”]/g;

/**
 * The sign-offs a note proposes, longer than the sender's first name: a name a direction spells out ("Sign as Chris
 * Walker"), and, on a note about the sign-off itself, its example lines and the names it quotes in its direction or its
 * reason ("Chris Walker" tells him which Chris). The line the note quotes is the copy as it stands, never a proposal.
 */
function signoffsAsked(n: { quote: string; do: string; fails?: string }, examples: string[], exempt: string[]): string[] {
  const asked = Array.from(n.do.matchAll(SIGN_AS_RE), (m) => m[1]);
  if (signoffLike(n.quote, exempt)) {
    const quoted = [n.do, n.fails ?? ""].flatMap((t) => Array.from(t.matchAll(SHORT_QUOTED_RE), (m) => m[1])).filter((q) => signoffLike(q, exempt));
    asked.push(...examples, ...quoted);
  }
  const was = normalizeQuote(n.quote);
  return asked.filter((x) => normalizeQuote(x) !== was && signoffExtras(x, exempt).length > 0);
}

/** One note's faults against the reviewer's rules. The first two hold for every piece; the last two for a piece that opens on the reader, or quotes no stranger (docs/04 Section 9). */
function noteFaults(n: { quote: string; do: string; fails?: string }, g: PieceGuards): NoteFault[] {
  const out: NoteFault[] = [];
  const exempt = g.exemptTerms ?? [];
  if (ASKS_FOR_PROOF_RE.test(n.do)) out.push({ kind: "proof", text: `A direction asks for proof, results or a source the piece does not have (on "${n.quote.slice(0, 60)}"): strengthen the carrier from what the piece already has (the mechanism, the reader's own run, the reason-why, rule 8); never ask the user to add proof.` });
  for (const m of n.do.matchAll(QUOTED_RE)) {
    if (introducesWeakening(n.quote, m[1], exempt) || introducesDecorativeHedge(n.quote, m[1])) {
      out.push({ kind: "weak", text: `An example line sizes the promise down or hedges it ("${m[1].slice(0, 60)}"): write the example at full strength (rules 8, 10 and 20).` });
      break;
    }
  }
  const spec = g.spec ?? null;
  if (!spec) return out;
  const examples = exampleLines(n.do);
  if (opensOnReader(spec)) {
    // an example that is itself a sign-off is held to the sign-off's rule below, not read as a sentence before it
    const line = examples.filter((x) => !signoffLike(x, exempt)).flatMap((x) => senderLinesOf(x, exempt))[0];
    const signed = signoffsAsked(n, examples, exempt)[0];
    if (line) out.push({ kind: "sender", text: `An example line says who the sender is or what he does, with no reader in the sentence ("${line.slice(0, 90)}"): in this piece nothing before the sign-off introduces or describes the sender. Say what he does as what the reader gets, done for his own business (the sender's trade with "like yours" added is still the sender's trade), or drop the note.` });
    else if (asksForSender(n.do)) out.push({ kind: "sender", text: `A direction asks for the sender's full name, a title, his company, or who he is and why he writes (on "${n.quote.slice(0, 60)}"): his first name in the sign-off, with the from line, is where this piece meets rule 19 and Gate B's speaker test. Drop the note.` });
    else if (signed) out.push({ kind: "sender", text: `A note signs the email with more than the sender's first name ("${signed.slice(0, 60)}"): in this piece the sign-off is his first name alone, with his company beside it only when the user's instructions ask for it. Drop the note.` });
  }
  if (quotesNoStranger(spec)) {
    const line = examples.flatMap((x) => strangerLinesOf(x, g.claims ?? []))[0];
    if (line) out.push({ kind: "stranger", text: `An example line quotes or cites a stranger ("${line.slice(0, 90)}"): this piece quotes no one and credits no line to a forum, a thread, a commenter, a reviewer or an unnamed owner. Say what the market does in the sender's own plain sentence, with no tag and no number the ledger does not hold, or drop the note.` });
  }
  return out;
}

/**
 * The copy chief's notes that break the reviewer's rules: a request for proof, or an example line that weakens a
 * promise; and, in a piece that opens on the reader, a note that asks for the sender (his full name, a title, his
 * company, who he is and why he writes) or whose example line introduces him or quotes a stranger.
 */
export function noteProblems(v: EditorialVerdict, g: PieceGuards = {}): string[] {
  return [v.one_thing, ...v.secondary_notes].flatMap((n) => (n ? noteFaults(n, g).map((f) => f.text) : []));
}

/** After the retry, a note that still breaks those rules goes; THE ONE THING keeps its quote and failure with a plain direction. */
export function dropNoteProblems(v: EditorialVerdict, g: PieceGuards = {}): EditorialVerdict {
  const plain = "Strengthen the carrier from what the piece already has (the mechanism, the reader's own run in the trial, the reason-why) and keep the promise at full strength (rule 8).";
  const plainPiece = "Fix what this note names in the line it quotes, in the sender's own plain words, with the reader in the sentence. Nothing before the sign-off says who the sender is or what he does, his first name in the sign-off is all the piece says of him, and no line quotes or cites a stranger.";
  const faults = v.one_thing ? noteFaults(v.one_thing, g) : [];
  return {
    ...v,
    one_thing: v.one_thing && faults.length ? { ...v.one_thing, do: faults.some((f) => f.kind === "proof" || f.kind === "weak") ? plain : plainPiece } : v.one_thing,
    secondary_notes: v.secondary_notes.filter((n) => noteFaults(n, g).length === 0),
  };
}

/**
 * In a piece that opens on the reader, a sentence that introduces or describes the sender is a fault the machine gate
 * fails, and so is a line that quotes or cites a stranger where the format quotes none. Neither is a strength and
 * neither is protected: entries of WHAT WORKS and DO NOT TOUCH that hold one come off the verdict, so the revision is
 * free to fix the line (the desk fails a revision that changes a DO NOT TOUCH line, so a protected fault could never
 * be fixed). `dropped` lists the lines taken off.
 */
export function unprotectFaults(v: EditorialVerdict, g: PieceGuards = {}): { verdict: EditorialVerdict; dropped: string[] } {
  const spec = g.spec ?? null;
  if (!spec || (!opensOnReader(spec) && !quotesNoStranger(spec))) return { verdict: v, dropped: [] };
  const fault = (line: string) => (opensOnReader(spec) && senderLinesOf(line, g.exemptTerms).length > 0) || (quotesNoStranger(spec) && strangerLinesOf(line, g.claims ?? []).length > 0);
  const dropped: string[] = [];
  const keep = (line: string) => {
    if (!fault(line)) return true;
    if (!dropped.includes(line)) dropped.push(line);
    return false;
  };
  const what_works = v.what_works.filter((w) => keep(w.quote));
  const do_not_touch = v.do_not_touch.filter(keep);
  return { verdict: dropped.length ? { ...v, what_works, do_not_touch } : v, dropped };
}

/**
 * THE ONE THING is fatal on REJECT, high otherwise; secondary notes are medium. A note's "do" is a direction (with at
 * most one rewritten line inside it), so it goes in the issue as the fix, never as a one-click replacement: pasting a
 * direction over the quoted line would put the copy chief's note into the copy.
 */
export function editorialFlags(v: EditorialVerdict): Flag[] {
  const out: Flag[] = [];
  const issue = (fails: string, todo: string) => (todo.trim() ? `${fails} Fix: ${stripNeverTells(todo.trim())}` : fails);
  if (v.one_thing) {
    out.push({
      source: "editorial",
      kind: v.reject_gate ? `one_thing:gate_${v.reject_gate}` : "one_thing",
      severity: v.verdict === "REJECT" ? "fatal" : "high",
      quote: v.one_thing.quote,
      rule: v.reject_gate ? `Copy chief, Gate ${v.reject_gate}` : null,
      issue: issue(v.one_thing.fails, v.one_thing.do),
      suggestedRewrite: null,
    });
  }
  for (const n of v.secondary_notes) {
    out.push({ source: "editorial", kind: "secondary", severity: "medium", quote: n.quote, rule: null, issue: issue(n.fails, n.do), suggestedRewrite: null });
  }
  return out;
}

// ---------------------------------------------------------------- factual

/** Decorative hedges, generic disclaimers and legal boilerplate the reviewer may not add (standard §8.2, §8.3). */
export const DECORATIVE_HEDGE_RE = /\b(may|might|could)\b|\bcan help\b|\bhelps? (to )?support\b|\bresults (may |can )?vary\b|\bindividual results\b|\bresults (are )?not typical\b|\bnot guaranteed\b|\bconsult (your|a) (doctor|physician)\b|\bfor (informational|educational) purposes\b|\bnon-?waivable\b|\blegal rights apply\b|\bterms (and conditions )?apply\b|\b(not|non-?) ?refundable\b|\bvoid where prohibited\b|\bsubject to change\b|\bwhere permitted by law\b|\bat (our|its) sole discretion\b|\brestrictions apply\b/i;

/** True when the rewrite introduces a decorative hedge the quoted line did not already carry. */
export function introducesDecorativeHedge(quote: string, rewrite: string | null): boolean {
  if (!rewrite) return false;
  const inRewrite = rewrite.match(new RegExp(DECORATIVE_HEDGE_RE.source, "gi")) ?? [];
  if (inRewrite.length === 0) return false;
  const inQuote = new Set((quote.match(new RegExp(DECORATIVE_HEDGE_RE.source, "gi")) ?? []).map((m) => m.toLowerCase()));
  return inRewrite.some((m) => !inQuote.has(m.toLowerCase()));
}

/** Sizing, conditional voice and weakening details a rewrite may not add to a promise (docs/04 §8.3; rules 10, 12, 20). */
export const WEAKENING_RE = /\b(?:some|a few|sometimes|in some cases|tends? to|likely|possibly|potentially|aims? to)\b|\bI['’]d\b|\b(?:would|can) (?:help|bring|get|give|win|rank|grow|land|save|make)\b/gi;

/** True when the rewrite brings in sizing, a conditional or a weakening admission the quoted line did not carry. */
export function introducesWeakening(quote: string, rewrite: string | null, exemptTerms: string[] = []): boolean {
  if (!rewrite) return false;
  const had = new Set((quote.match(new RegExp(WEAKENING_RE.source, "gi")) ?? []).map((m) => m.toLowerCase()));
  // on a line with a number, a share word can be the row's precision ("some of the 40"), which rule 11 keeps
  const precision = (m: string) => /\d/.test(readerText(quote)) && /^(?:some|a few|sometimes)$/i.test(m);
  if ((rewrite.match(new RegExp(WEAKENING_RE.source, "gi")) ?? []).some((m) => !had.has(m.toLowerCase()) && !precision(m))) return true;
  // the reader's own state, as the user gave it, is no admission (docs/04 Section 9): the marked exempt terms say which
  return admissionsAdded(quote, rewrite, exemptTerms).length > 0;
}

/** Claim types only an invention can carry without a ledger row; any other type with no figure, quote or name is the copy's own argument. */
const INVENTION_TYPES = new Set(["statistic", "results_testimonial", "experience_testimonial", "narrative", "expert_endorsement", "credential", "establishment", "earnings", "track_record"]);

/** Names in the middle of a sentence (a capitalized word after a lowercase word or a comma), the offer's own words aside. */
function namesIn(text: string, exemptTerms: string[]): string[] {
  const names = text.match(/(?<=[a-z,;:]\s)[A-Z][a-z][\w'’-]*(?:\s+[A-Z][a-z][\w'’-]*)*/g) ?? [];
  return names.filter((n) => !exemptTerms.some((e) => n.toLowerCase().includes(e.toLowerCase())));
}

/** The figures and names in a quote that none of the given rows hold: an item invented beside a real tag. */
function unbackedItems(quote: string, rows: string, exemptTerms: string[]): string[] {
  const t = readerText(quote);
  const flat = rows.replace(/,/g, "").toLowerCase();
  const figures = (t.match(/\d[\d,.]*/g) ?? []).map((x) => x.replace(/[,.]+$/, "").replace(/,/g, "")).filter((x) => !flat.includes(x));
  const names = namesIn(t, exemptTerms).filter((n) => !flat.includes(n.toLowerCase()));
  return [...figures, ...names];
}

/** A result or a use attributed to someone ("our customers rank", "agencies using it", "trusted by"): invented when no row holds it, figure or not. */
const ATTRIBUTED_RE = /\b(?:trusted|used|loved|chosen|relied on) by\b|\b(?:our|their|other) (?:customers|clients|users|members|students|buyers)\b|\b(?:customers|clients|users|members|students|buyers|agencies|businesses|owners|teams|brands|sites) (?:using it|who use it|that use it|who tried it|on (?:it|the plan|Pro))\b/i;

/** A line that could hold an invented item: a figure, a quotation, a name, a study, survey or award, a multiple, or a result attributed to someone. */
function inventionShaped(quote: string, exemptTerms: string[]): boolean {
  const t = readerText(quote);
  return /\d|[$€£%]/.test(t) || /["“”]/.test(t) || /\b(?:study|studies|survey|trial|award|certified|according to|testimonial|reviews?|double[sd]?|triple[sd]?|twice|tenfold)\b/i.test(t) || namesIn(t, exemptTerms).length > 0 || ATTRIBUTED_RE.test(t);
}

/** A quote with its sentences about the sender set aside: what is left of a line when the self-introduction in it is not the question. */
function withoutSenderLines(quote: string, exemptTerms: string[] = []): string {
  const sender = senderLinesOf(quote, exemptTerms).map(normalizeQuote).filter(Boolean);
  if (!sender.length) return quote;
  return sentences(readerText(quote)).filter((x) => {
    const n = normalizeQuote(x);
    return !sender.some((l) => l.includes(n) || n.includes(l));
  }).join(" ");
}

/** True when a line holds the fact that puts the reader on the list: his state as the user gave it ("no website"), or a sentence made only of the user's own words for him. */
function holdsReaderFact(quote: string, exemptTerms: string[]): boolean {
  const t = readerText(quote);
  if (readerStatesIn(t, exemptTerms).length) return true;
  return sentences(t).some((x) => readerFactOnly(x, exemptTerms));
}

export interface FactualPostProcess {
  output: FactualOutput;
  dropped: { quote: string; why: string }[];
  /** reviewer-discipline violations worth a retry: hedges added, flags without a rewrite */
  violations: string[];
}

/**
 * Enforce the reviewer's discipline in code:
 * - a flag on a row the user decided to keep is not re-raised (matched by claim_id, or by the ids the quote cites);
 * - a flag with no rewrite is rejected (fabrication excepted: the rewrite may be "cut");
 * - a rewrite that adds "may" / "results vary" / a generic disclaimer is a violation;
 * - a rewrite that brings in one of the owner's tells or words (§7.1) is a violation worth a retry; the flag stays;
 * - a quote citing a row the user dropped is a fabrication (the row is unusable), whatever the model said;
 * - otherwise fabrication is true only for an item the ledger does not hold: a quote that cites an existing usable
 *   ledger row, or a flag mapped to one, is the user's claim, not an invention;
 * - fabrication is fatal; claim_id must point at an existing row or is nulled.
 * In a piece that opens on the reader (docs/04 Section 9), with the reader's own state and words among `exemptTerms`:
 * - a flag that reads the line stating the reader, as the user gave him, as an invented observation is dropped and
 *   the reviewer is told (the reader's description is a fact on file; it needs no ledger row);
 * - a rewrite that loses that line, brings in a sentence about the sender, or brings in a line that quotes or cites a
 *   stranger is a violation: the flag goes, or, for a fabrication, it stays with no rewrite.
 */
export function postProcessFactual(out: FactualOutput, claims: { id: string; user_decision: string | null; claim_text?: string | null; precision?: string | null; claim_type?: string | null }[], exemptTerms: string[] = [], spec?: FormatSpec): FactualPostProcess {
  const readerFirst = !!spec && opensOnReader(spec);
  const quoteNone = !!spec && quotesNoStranger(spec);
  const known = new Map(claims.map((c) => [c.id, c]));
  const droppedIds = droppedClaimIds(claims);
  const dropped: FactualPostProcess["dropped"] = [];
  const violations: string[] = [];
  const flags: FactualOutput["flags"] = [];
  for (const raw of out.flags) {
    const f = { ...raw };
    if (f.claim_id && !known.has(f.claim_id)) f.claim_id = null;
    const cited = Array.from(f.quote.matchAll(LEDGER_TAG)).map((m) => m[1]).filter((id) => known.has(id));
    const citedDropped = cited.filter((id) => droppedIds.has(id));
    const citedUsable = cited.filter((id) => !droppedIds.has(id));
    if (citedDropped.length || (f.claim_id && droppedIds.has(f.claim_id))) {
      f.fabrication = true;
      f.claim_id = f.claim_id ?? citedDropped[0];
      f.rule = /dropped/i.test(f.rule) ? f.rule : `${f.rule}; ledger row dropped by the user (offer_claims.user_decision = drop): unusable`;
    } else if (f.fabrication && (citedUsable.length > 0 || f.claim_id)) {
      // the user's claim when every figure and name in it is held by the rows it cites; an item invented beside a
      // real tag ("Join 4,000 agencies [[L:feature-row]]") stays a fabrication
      const ids = [...citedUsable, ...(f.claim_id ? [f.claim_id] : [])];
      const rows = ids.map((id) => `${known.get(id)?.claim_text ?? ""} ${known.get(id)?.precision ?? ""}`).join(" ");
      // with the rows' text unknown the citation decides, as it always did
      const textKnown = ids.some((id) => typeof known.get(id)?.claim_text === "string");
      // a result attributed to someone stays invented unless a cited row holds an attribution too
      const attributed = ATTRIBUTED_RE.test(readerText(f.quote)) && !ATTRIBUTED_RE.test(rows);
      if (!textKnown || (!unbackedItems(f.quote, rows, exemptTerms).length && !attributed)) f.fabrication = false;
    } else if (f.fabrication && f.test !== 10 && !INVENTION_TYPES.has(f.claim_type) && !inventionShaped(f.quote, exemptTerms)) {
      // a promise of the result, reason-why or the reader's situation with no figure, quote or name invents nothing (docs/04 §8.3 test 10)
      f.fabrication = false;
    }
    // the reader as the user gave him is a fact on file: a line that states it and adds nothing to it is supported,
    // whatever test read it as an invented observation. A sentence about the sender in the same quote is set aside
    // (the sender gate speaks for it); with one there, an invented item stays a fabrication
    if (readerFirst && !citedDropped.length && !(f.claim_id && droppedIds.has(f.claim_id)) && (f.fabrication || f.test === 10 || f.claim_type === "narrative")) {
      const rest = withoutSenderLines(f.quote, exemptTerms);
      const whole = normalizeQuote(rest) === normalizeQuote(f.quote);
      if (rest && readerFactOnly(rest, exemptTerms) && (whole || !f.fabrication)) {
        violations.push(`a flag on the line that states the reader as the user gave him: "${readerText(rest)}". The reader's description is a fact the user gave and needs no ledger row: the line is supported and is no invented observation. Flag only detail beyond it (a named post or page, a number, a date, a place the sender looked, a thing he noticed).`);
        dropped.push({ quote: f.quote, why: "the line states the reader as the user gave him" });
        continue;
      }
    }
    if (f.fabrication) f.severity = "fatal";
    else if (f.severity === "fatal") f.severity = "high"; // only an engine fabrication is fatal; every other flag is the user's decision
    const decided = f.claim_id ? known.get(f.claim_id)?.user_decision : null;
    const keptByCitation = !f.claim_id && citedUsable.length > 0 && citedUsable.every((id) => known.get(id)?.user_decision === "keep");
    if (!f.fabrication && (decided === "keep" || keptByCitation)) {
      dropped.push({ quote: f.quote, why: "user decided to keep this claim" });
      continue;
    }
    if (introducesDecorativeHedge(f.quote, f.suggested_rewrite)) {
      violations.push(`rewrite adds a decorative hedge or disclaimer: "${f.suggested_rewrite}"`);
      dropped.push({ quote: f.quote, why: "rewrite added a decorative hedge" });
      continue;
    }
    if (!f.fabrication && introducesWeakening(f.quote, f.suggested_rewrite, exemptTerms)) {
      violations.push(`rewrite sizes the promise down, puts it in the conditional or adds a weakening detail ("some", "I'd", "planned"); fix only what the rule names and keep the line at full strength: "${f.suggested_rewrite}"`);
      dropped.push({ quote: f.quote, why: "rewrite weakened the promise" });
      continue;
    }
    if (!f.fabrication && (!f.suggested_rewrite || !f.suggested_rewrite.trim())) {
      violations.push(`flag without a rewrite: "${f.quote}"`);
      dropped.push({ quote: f.quote, why: "a flag with no rewrite is rejected" });
      continue;
    }
    // in a piece that opens on the reader, a rewritten line keeps the line that states him and brings in no sentence
    // about the sender; where the format quotes no stranger, it brings in no line that quotes or cites one. A rewrite
    // of the sign-off, or one that names the sender for a compliance rule, is the user's decision: the sender check
    // reads what a sentence says of him, never his name alone
    if (f.suggested_rewrite && (readerFirst || quoteNone)) {
      const rw = f.suggested_rewrite;
      const stated = readerStatesIn(readerText(f.quote), exemptTerms).length > 0;
      const loses = stated ? !keepsReaderState(readerText(rw), exemptTerms) : holdsReaderFact(f.quote, exemptTerms) && !statesReaderFact(rw, exemptTerms);
      const why = readerFirst && loses
        ? "cuts or rewrites away the line that states the reader as the user gave him; that line is supported and stays"
        : readerFirst && !signoffLike(f.quote, exemptTerms) && (senderLinesOf(rw).length > senderLinesOf(f.quote).length || (opensOnSender(rw, exemptTerms) && !opensOnSender(f.quote, exemptTerms)))
        ? "says who the sender is or what he does where the line did not; nothing before the sign-off introduces or describes the sender, and no rewrite puts him in the reader's place"
        : quoteNone && strangerLinesOf(rw, claims).length > strangerLinesOf(f.quote, claims).length
        ? "quotes or cites a stranger where the line did not; this piece quotes no one and credits no line to a forum, a thread, a commenter, a reviewer or an unnamed owner"
        : null;
      if (why) {
        violations.push(`rewrite ${why}: "${rw}". Rewrite only what the rule names, about the reader, or drop the flag.`);
        if (!f.fabrication) {
          dropped.push({ quote: f.quote, why: `rewrite ${why.split(";")[0]}` });
          continue;
        }
        f.suggested_rewrite = null;
      }
    }
    // a rewritten line is new copy: it may not bring in a Section 7.1 tell or word the line did not have
    if (f.suggested_rewrite && ownerTellsIn(stripNeverTells(f.suggested_rewrite), exemptTerms, spec) > ownerTellsIn(f.quote, exemptTerms, spec)) {
      violations.push(`rewrite brings in one of the owner's tells or words (Section 7.1) the line did not have: "${f.suggested_rewrite}"`);
    }
    flags.push(f);
  }
  return { output: { ...out, flags }, dropped, violations };
}

/**
 * Fabrication-level flags for every sentence that cites a ledger row the user dropped. Added in code after the
 * model's review so the rule holds even when the reviewer missed it; sentences an existing fabrication flag already
 * quotes are skipped.
 */
export function droppedReferenceFlags(sections: Section[], claims: { id: string; claim_type: string; user_decision: string | null }[], existing: FactualOutput["flags"] = []): FactualOutput["flags"] {
  const droppedIds = droppedClaimIds(claims);
  if (droppedIds.size === 0) return [];
  const typeOf = new Map(claims.map((c) => [c.id, c.claim_type]));
  const covered: string[] = existing.filter((f) => f.fabrication).map((f) => normalizeQuote(f.quote)).filter(Boolean);
  const isCovered = (nq: string) => covered.some((c) => nq.includes(c) || c.includes(nq));
  const flags: FactualOutput["flags"] = [];
  for (const s of sections) {
    for (const b of s.blocks) {
      for (const text of [b.text, ...(b.items ?? [])]) {
        for (const sentence of text.split(/(?<=[.!?])\s+/)) {
          const ids = Array.from(sentence.matchAll(LEDGER_TAG)).map((m) => m[1]).filter((id) => droppedIds.has(id));
          if (ids.length === 0) continue;
          const q = sentence.trim();
          const nq = normalizeQuote(q);
          if (!nq || isCovered(nq)) continue;
          covered.push(nq);
          const ct = ClaimType.safeParse(typeOf.get(ids[0]));
          flags.push({
            quote: q,
            rule: "ledger row dropped by the user (offer_claims.user_decision = drop): unusable; §8.3 test 10 fabrication guard",
            issue: `cites ledger row ${ids.join(", ")} which the user dropped; the claim has no usable support and must be cut`,
            suggested_rewrite: null,
            severity: "fatal",
            claim_type: ct.success ? ct.data : "other",
            claim_id: ids[0],
            test: 10,
            fabrication: true,
          });
        }
      }
    }
  }
  return flags;
}

export function factualFlags(out: FactualOutput): Flag[] {
  return out.flags.map((f) => ({
    source: "factual" as const,
    kind: f.fabrication ? "fabrication" : `test_${f.test}:${f.claim_type}`,
    severity: f.severity,
    quote: f.quote,
    rule: f.rule,
    issue: f.issue,
    suggestedRewrite: f.suggested_rewrite,
    claimId: f.claim_id,
  }));
}

/** Flags the revise step acts on: not those the user decided to keep. */
/**
 * The factual flags the revision acts on: the engine's own errors only. A fabrication is cut; a line that misquotes
 * the ledger (test 1) or the offer block (test 8) is fixed, and so is a line that says more about what the product or
 * a named competitor does than its row holds (a feature, the mechanism, a comparison; tests 1 and 10), unless the user
 * kept that claim. Every other flag (claim strength, compliance and channel screens) is the user's decision in the
 * Flags panel and never enters the copy on its own (docs/04 §8.3).
 */
/** A line a misquote can be in: a figure, a quotation, a name or an offer term. A promise or a reason-why is never a misquote (§8.3). */
const MISQUOTE_RE = /\d|[$€£%]|["“”]|\b(?:free|trial|guarantee|refund|credits?|deadline|bonus|price|plan|month|year|day|week|cancel)\b/i;
function misquoteShaped(quote: string): boolean {
  const t = readerText(quote);
  return MISQUOTE_RE.test(t) || /(?<=[a-z,;:]\s)[A-Z][a-z]/.test(t);
}

/** What the product or a named competitor does: a line that says more than its row is the engine's invention, never a claim the user makes. */
const DESCRIBED_TYPES = new Set<string>(["comparative", "feature", "mechanism"]);

/**
 * `promise` (the argument's promise stems) keeps a line that carries the promise out of the described fixes: the
 * revision never rewrites the promise on its own, and reason-why logic or the speaker's call, which cite no row, never
 * reach it either (a described fix needs the row it contradicts: a ledger tag in the line, or the flag's claim).
 */
export function pendingFactualFlags(out: FactualOutput | null, claims: { id: string; user_decision: string | null }[], promise?: Set<string>): FactualOutput["flags"] {
  if (!out) return [];
  const keep = new Set(claims.filter((c) => c.user_decision === "keep").map((c) => c.id));
  const described = (f: FactualOutput["flags"][number]) =>
    DESCRIBED_TYPES.has(f.claim_type) && (f.test === 1 || f.test === 10) && (new RegExp(LEDGER_TAG.source).test(f.quote) || !!f.claim_id) && !(promise?.size && statesPromise(readerText(f.quote), promise, { loose: true }));
  return out.flags.filter((f) => f.fabrication || ((((f.test === 1 || f.test === 8) && misquoteShaped(f.quote)) || described(f)) && (!f.claim_id || !keep.has(f.claim_id))));
}

// ---------------------------------------------------------------- revise

export interface BlockDiff {
  changed: string[];
  added: string[];
  removed: string[];
}

export function diffBlocks(before: Section[], after: Section[]): BlockDiff {
  const b = new Map(before.flatMap((s) => s.blocks).map((x) => [x.id, x]));
  const a = new Map(after.flatMap((s) => s.blocks).map((x) => [x.id, x]));
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [id, blk] of a) {
    const prev = b.get(id);
    if (!prev) added.push(id);
    else if (blockText(prev) !== blockText(blk) || prev.type !== blk.type) changed.push(id);
  }
  for (const id of b.keys()) if (!a.has(id)) removed.push(id);
  return { changed, added, removed };
}

/** Quotes every note refers to; blocks containing them are the only ones the reviser may change. */
export function revisionQuotes(input: { editorial: EditorialVerdict | null; factual: FactualOutput["flags"]; mechanical: MechanicalReport | null; coldRead: ColdRead | null }): string[] {
  const q: string[] = [];
  if (input.editorial?.one_thing) q.push(input.editorial.one_thing.quote);
  for (const n of input.editorial?.secondary_notes ?? []) q.push(n.quote);
  for (const f of input.factual) q.push(f.quote);
  for (const t of input.mechanical?.flags ?? []) if (t.tier <= 1) q.push(...t.examples);
  for (const r of input.mechanical?.hard_fail_reasons ?? []) q.push(r);
  if (input.coldRead?.attention_drop_line) q.push(input.coldRead.attention_drop_line);
  for (const r of input.coldRead?.reread ?? []) q.push(r.line);
  return q.filter((x) => normalizeQuote(x).length > 0);
}

export interface Reconciled {
  sections: Section[];
  /** blocks the model changed without any note referencing them, or that gained a weakening admission; restored to the original */
  reverted: string[];
  /** blocks reverted because a sentence no note quotes changed or vanished in them (revise discipline 1): the block and the sentences lost */
  sentencesLost: { block: string; lost: string[] }[];
  /** blocks that held the product's introduction and would have left the piece with no line that names it: kept as written, rule 38 */
  productKept: string[];
  /** blocks a revision gave a weakening admission ("a planned subscription", "hasn't launched yet"): reverted or dropped, rule 12 */
  admissions: string[];
  /** blocks that carried the promise and would have left the piece with no line that states it: kept as written, rule 8 */
  promiseKept: string[];
  /** terms of the lead offer (a price, a bonus, the credits, a deadline) the revision would have left unstated, with the blocks that stated them, kept as written (docs/04 Section 5: every asset states the lead offer) */
  offerKept: { term: string; blocks: string[] }[];
  /** blocks of the opening kept as written because the revision replaced the line that states the reader, or put the sender before it (docs/04 Section 9: a piece that opens on the reader) */
  readerFirstKept: string[];
  /** blocks a revision gave a sentence about the sender, or a line that quotes or cites a stranger, in a piece that carries neither: reverted or dropped, with the lines */
  pieceFaults: { block: string; lines: string[] }[];
  /** sign-offs a revision made longer than the sender's first name in a piece that opens on the reader (a last name, a title, a company the user did not ask for): kept as they were, or the new one dropped, with the text the revision wrote */
  signoffKept: { block: string; text: string }[];
  /** blocks whose revision kept a figure and lost the ledger tag after it, with the tags put back beside the figure */
  tagsKept: { block: string; tags: string[] }[];
  added: string[];
  removed: string[];
  changed: string[];
  doNotTouch: DoNotTouchResult;
}

/**
 * Change only referenced blocks and honor DO NOT TOUCH.
 * - Sections must be the same set (ids); a revision that drops or invents a section fails.
 * - A block changed by the model is kept when a note quotes it or the model declared the change for it; otherwise
 *   it is reverted to the original.
 * - Removed blocks are allowed only when referenced; otherwise restored in place.
 * - DO NOT TOUCH quotes present before must be present after; a violation is returned for the step to fail on.
 */
/** Five words in a row of `a` that `b` also holds: a note's quote that cuts across a sentence still covers it. */
function sharesRun(a: string, b: string, n = 5): boolean {
  const w = a.split(" ");
  for (let i = 0; i + n <= w.length; i++) if (b.includes(w.slice(i, i + n).join(" "))) return true;
  return false;
}

/** The words of a normalized sentence or quote, punctuation off, for matching across a sentence boundary. */
const wordsOf = (t: string) => t.toLowerCase().match(/[a-z0-9$%'’]+/g) ?? [];

/** A quote that starts in the tail of sentence `n` or ends in its head (three words or more) covers it. */
function overlapsEdge(n: string, q: string, min = 3): boolean {
  const a = wordsOf(n);
  const b = wordsOf(q);
  for (let k = Math.min(a.length, b.length); k >= min; k--) {
    if (a.slice(-k).join(" ") === b.slice(0, k).join(" ")) return true;
    if (a.slice(0, k).join(" ") === b.slice(-k).join(" ")) return true;
  }
  return false;
}

/** The share of `orig`'s distinct words that one sentence of `after` holds: a sentence touched lightly (a pronoun made plain) is kept, a sentence replaced or cut in half is not. */
function bestContainment(orig: string, after: string[]): number {
  const w = Array.from(new Set(wordsOf(orig)));
  if (!w.length) return 1;
  let best = 0;
  for (const s of after) {
    const set = new Set(wordsOf(s));
    const shared = w.filter((x) => set.has(x)).length / w.length;
    if (shared > best) best = shared;
  }
  return best;
}

/** How much of an unquoted sentence's distinct words a revised sentence must keep for the sentence to count as returned. */
export const SENTENCE_KEPT_SHARE = 0.75;

/**
 * The sentences of a block that no note quotes and that the revision did not return (revise discipline 1: change only
 * the sentence a note quotes). A sentence is returned when it appears as it was, or when one revised sentence keeps
 * at least SENTENCE_KEPT_SHARE of its words (a pronoun made plain after the sentence before it changed is a light
 * touch; a sentence replaced is not). A fragment under three words is not a sentence.
 */
export function unquotedSentencesLost(before: Section["blocks"][number], after: Section["blocks"][number], quotes: string[]): string[] {
  const qs = quotes.map(normalizeQuote).filter(Boolean);
  const afterText = normalizeQuote(blockText(after));
  const afterSentences = sentences(readerText(blockText(after))).map(normalizeQuote);
  const lost: string[] = [];
  for (const s of sentences(readerText(blockText(before)))) {
    const n = normalizeQuote(s);
    if (!n || countWords(n) < 3) continue;
    if (qs.some((q) => n.includes(q) || q.includes(n) || sharesRun(n, q) || overlapsEdge(n, q))) continue;
    if (afterText.includes(n) || bestContainment(n, afterSentences) >= SENTENCE_KEPT_SHARE) continue;
    lost.push(s.trim());
  }
  return lost;
}

/**
 * The names a product goes by in its copy: the brief's full name and its short form, the part before a " by <brand>"
 * attribution or a parenthesis ("Command Center by Legiit" is "Command Center" in every line but the preheadline).
 * Without the short form, a revision that cut the one line carrying the full name read as cutting the product's
 * introduction, and the desk restored it on every round. A leading "the", "a", "an" or "your" is left off as the
 * detector leaves it off (productNameKey), so "the 24-hour website" is found in "your 24-hour website".
 */
export function productNameForms(productName: string | null | undefined): string[] {
  const full = productNameKey(normalizeQuote(productName ?? ""));
  if (!full) return [];
  const short = full.replace(/\s+by\s+.*$/, "").replace(/\s*\(.*$/, "").trim();
  return short && short !== full ? [full, short] : [full];
}

/** The first block whose text names the product: its introduction (rule 38). */
function productBlock(sections: Section[], productName: string | null | undefined): string | null {
  const forms = productNameForms(productName);
  if (!forms.length) return null;
  for (const s of sections) for (const b of s.blocks) {
    const text = normalizeQuote(blockText(b));
    if (forms.some((f) => text.includes(f))) return b.id;
  }
  return null;
}

/** The figures a lead offer is made of: money, big numbers, percentages, dates, spans. A revision may move them, never lose them. */
const OFFER_TERM = /\$\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+\b|\b\d+(?:\.\d+)?\s?%|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2}\b|\b\d+ (?:days?|weeks?|months?|years?)\b/gi;
const normTerm = (s: string) => s.toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();

/** The lead offer's terms from the brief, minus any figure the user dropped from the ledger (a dropped former price is not restored). */
export function offerTerms(brief: { lead_offer?: string | null; price?: { text?: string | null } | null } | null | undefined, droppedClaimTexts: string[] = []): string[] {
  const source = [brief?.lead_offer ?? "", brief?.price?.text ?? ""].join(" ");
  const dropped = droppedClaimTexts.map(normTerm);
  const out: string[] = [];
  for (const m of source.match(OFFER_TERM) ?? []) {
    const t = m.replace(/\s+/g, " ").trim();
    if (out.some((x) => normTerm(x) === normTerm(t))) continue;
    if (dropped.some((d) => d.includes(normTerm(t)))) continue;
    out.push(t);
  }
  return out;
}

export function statesTerm(text: string, term: string): boolean {
  return normTerm(text).includes(normTerm(term));
}

/** A figure as a ledger row states it: a money amount, a percentage or a count ("$1,200" reads 1200). */
const FIGURE_RE = /[$£€]?\d(?:[\d,]*\d)?(?:\.\d+)?%?/g;
const figureValue = (f: string) => String(Number(f.replace(/[^\d.]/g, "")));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Each ledger tag in a line with the figure it follows in its own clause and the words between the two ("$149 a year [[L:x]]"). */
function figureTags(text: string): { id: string; tag: string; figure: string; gap: string }[] {
  const out: { id: string; tag: string; figure: string; gap: string }[] = [];
  let from = 0;
  for (const m of text.matchAll(new RegExp(LEDGER_TAG.source, "g"))) {
    const clause = text.slice(from, m.index).split(/[.!?](?:\s+|$)/).pop() ?? "";
    from = m.index! + m[0].length;
    const figure = [...clause.matchAll(FIGURE_RE)].pop();
    if (!figure) continue;
    const gap = clause.slice(figure.index! + figure[0].length).replace(/\s+$/, "");
    out.push({ id: m[1].toLowerCase(), tag: m[0], figure: figure[0], gap: gap.length <= 40 ? gap : "" });
  }
  return out;
}

/** True when the figure that ends at `end` already has a tag after it in its own clause. */
function taggedAt(text: string, end: number): boolean {
  const rest = text.slice(end);
  const tag = rest.search(/\[\[L:/);
  if (tag < 0) return false;
  const stop = rest.search(/[.!?](?:\s|$)|[$£€]?\d/);
  return stop < 0 || tag < stop;
}

/** The line with the tag put back after the first untagged mention of the figure, after the same words as before when they are still there; null when the line has none. */
function tagFigure(text: string, figure: string, gap: string, tag: string): string | null {
  for (const m of text.matchAll(new RegExp(`(?<![\\w$£€.,])${escapeRe(figure)}(?![\\d%]|[.,]\\d)`, "g"))) {
    const end = m.index! + m[0].length;
    if (taggedAt(text, end)) continue;
    const rest = text.slice(end);
    let at = gap && rest.startsWith(gap) && !/^[\p{L}\p{N}]/u.test(rest.slice(gap.length)) ? end + gap.length : end;
    // never inside a word: "$149/year" takes the tag after "year"
    while (at < text.length && /[^\s.,;:!?)\]"'”’]/.test(text[at])) at++;
    return `${text.slice(0, at)} ${tag}${text.slice(at)}`;
  }
  return null;
}

/**
 * A ledger tag stays with its figure: when a revision keeps a figure and loses the tag that followed it, and the tag's
 * row (not dropped by the user) states that figure, the tag goes back beside the figure. On the cold email of
 * 2026-12-10 a revision took the yearly price's tag off on a note about something else, and "$149 a year" shipped twice
 * with no ledger id.
 */
export function restoreFigureTags(before: Block, after: Block, claims: LedgerRow[]): { block: Block; tags: string[] } {
  const rows = new Map(claims.map((c) => [c.id.toLowerCase(), c]));
  const now = new Set(Array.from(blockText(after).matchAll(new RegExp(LEDGER_TAG.source, "g")), (m) => m[1].toLowerCase()));
  const lines = [after.text, ...(after.items ?? [])];
  const tags: string[] = [];
  for (const t of [before.text, ...(before.items ?? [])].flatMap((l) => (l ? figureTags(l) : []))) {
    if (now.has(t.id) || tags.includes(t.id)) continue;
    const row = rows.get(t.id);
    if (!row?.claim_text || row.user_decision === "drop") continue;
    if (!(rowFacts(row.claim_text).match(FIGURE_RE) ?? []).some((f) => figureValue(f) === figureValue(t.figure))) continue;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const next = line ? tagFigure(line, t.figure, t.gap, t.tag) : null;
      if (next === null) continue;
      lines[i] = next;
      tags.push(t.id);
      break;
    }
  }
  if (!tags.length) return { block: after, tags };
  const [text, ...items] = lines;
  return { block: { ...after, text: text ?? after.text, items: after.items ? (items as string[]) : after.items }, tags };
}

export function reconcileRevision(before: Section[], revision: RevisionOutput, quotes: string[], doNotTouch: string[], promise?: Set<string>, opts: { productName?: string | null; offerTerms?: string[] } & PieceGuards = {}): Reconciled {
  const exemptTerms = opts.exemptTerms ?? [];
  const readerFirst = !!opts.spec && opensOnReader(opts.spec);
  const quoteNone = !!opts.spec && quotesNoStranger(opts.spec);
  // in a piece that opens on the reader, an edit brings in no sentence about the sender; where the format quotes no
  // stranger, it brings in no line that quotes or cites one (docs/04 Section 9)
  const faultLines = (text: string) => [...(readerFirst ? senderLinesOf(text, exemptTerms) : []), ...(quoteNone ? strangerLinesOf(text, opts.claims ?? []) : [])];
  // the sign-off is the sender's first name, with his company only where the user asked for it (docs/04 Section 9): an
  // edit never makes it longer, whatever note asked
  const signoffKept: Reconciled["signoffKept"] = [];
  const signs = (b: Section["blocks"][number]) => (readerFirst && b.type === "signoff" ? signoffExtras(blockText(b), exemptTerms).length : 0);
  const faultsAdded = (was: string, now: string) => {
    const had = faultLines(was);
    const has = faultLines(now);
    const known = new Set(had.map(normalizeQuote));
    return has.length > had.length ? has.filter((l) => !known.has(normalizeQuote(l))) : [];
  };
  const pieceFaults: Reconciled["pieceFaults"] = [];
  const beforeIds = new Set(before.map((s) => s.section_id));
  const afterIds = new Set(revision.sections.map((s) => s.section_id));
  const missing = [...beforeIds].filter((id) => !afterIds.has(id));
  const invented = [...afterIds].filter((id) => !beforeIds.has(id));
  if (missing.length || invented.length) {
    throw new Error(`revision changed the section set (missing: ${missing.join(", ") || "none"}; new: ${invented.join(", ") || "none"})`);
  }
  const referenced = blocksQuoted(before, quotes);
  for (const c of revision.changes) referenced.add(c.block_id);
  // the promise stays (rule 8): when the revision would leave no block that states it, the blocks that carried it keep
  // their words, whatever note asked to change or cut them
  const carried = new Set<string>();
  const promiseKept: string[] = [];
  const blocksOf = (secs: Section[]) => secs.flatMap((x) => x.blocks);
  if (promise?.size) {
    const held = Math.max(0, ...blocksOf(before).filter((b) => statesPromise(blockText(b), promise)).map((b) => promiseOverlap(blockText(b), promise)));
    const statesIt = (b: Section["blocks"][number]) => statesPromise(blockText(b), promise) && promiseOverlap(blockText(b), promise) >= held;
    if (held > 0 && !blocksOf(revision.sections).some(statesIt)) {
      for (const b of blocksOf(before)) if (statesPromise(blockText(b), promise, { loose: true })) carried.add(b.id);
    }
  }

  // the product's introduction stays (rule 38): when the revision would leave no block that names the product, the
  // block that introduced it keeps its words, whatever note asked to change or cut it
  const productKept: string[] = [];
  const intro = productBlock(before, opts.productName);
  if (intro && !productBlock(revision.sections, opts.productName)) carried.add(intro);

  // the lead offer's terms stay (docs/04 Section 5): when the revision would leave no block stating a term the draft
  // stated, the blocks that stated it keep their words; a note that cuts a term from the opening moves it, never loses it
  const offerKept: { term: string; blocks: string[] }[] = [];
  const offerBlocks = new Set<string>();
  for (const term of opts.offerTerms ?? []) {
    const holders = blocksOf(before).filter((b) => statesTerm(blockText(b), term)).map((b) => b.id);
    if (!holders.length || blocksOf(revision.sections).some((b) => statesTerm(blockText(b), term))) continue;
    offerKept.push({ term, blocks: holders });
    for (const id of holders) {
      carried.add(id);
      offerBlocks.add(id);
    }
  }

  const diff = diffBlocks(before, revision.sections);
  const reverted: string[] = [];
  const admissions: string[] = [];
  const sentencesLost: Reconciled["sentencesLost"] = [];
  const bySection = new Map(revision.sections.map((s) => [s.section_id, s]));
  // a new block that brings a weakening admission is dropped (rule 12): an edit cuts one, never writes one
  const keepNew = (b: Section["blocks"][number]) => {
    if (signs(b)) {
      signoffKept.push({ block: b.id, text: blockText(b) });
      return false;
    }
    const lines = faultLines(blockText(b));
    if (lines.length) {
      pieceFaults.push({ block: b.id, lines });
      return false;
    }
    if (!admissionsIn(blockText(b), exemptTerms).length) return true;
    admissions.push(b.id);
    return false;
  };

  const sections: Section[] = before.map((orig) => {
    const rev = bySection.get(orig.section_id)!;
    // restore unreferenced removals in their original position
    const revIds = new Set(rev.blocks.map((b) => b.id));
    const blocks: Section["blocks"] = [];
    let cursor = 0;
    for (const ob of orig.blocks) {
      if (revIds.has(ob.id)) {
        // emit any new blocks the model inserted before this one
        while (cursor < rev.blocks.length && rev.blocks[cursor].id !== ob.id) {
          const nb = rev.blocks[cursor++];
          if (keepNew(nb)) blocks.push(nb);
        }
        const rb = rev.blocks[cursor++];
        if (diff.changed.includes(ob.id) && carried.has(ob.id)) {
          reverted.push(ob.id);
          if (ob.id === intro) productKept.push(ob.id);
          else if (!offerBlocks.has(ob.id)) promiseKept.push(ob.id);
          blocks.push(ob);
        } else if (diff.changed.includes(ob.id) && !referenced.has(ob.id)) {
          reverted.push(ob.id);
          blocks.push(ob);
        } else if (diff.changed.includes(ob.id) && admissionsAdded(blockText(ob), blockText(rb), exemptTerms).length) {
          // a fix that writes "planned" or "hasn't launched yet" into the line is reverted, whatever note asked for it
          reverted.push(ob.id);
          admissions.push(ob.id);
          blocks.push(ob);
        } else if (diff.changed.includes(ob.id) && signs(rb) > signs(ob)) {
          // a fix that signs with a last name, a title or a company the user did not ask for is reverted
          reverted.push(ob.id);
          signoffKept.push({ block: ob.id, text: blockText(rb) });
          blocks.push(ob);
        } else if (diff.changed.includes(ob.id) && faultsAdded(blockText(ob), blockText(rb)).length) {
          // a fix that writes the sender, or a stranger's words, into the line is reverted, whatever note asked for it
          reverted.push(ob.id);
          pieceFaults.push({ block: ob.id, lines: faultsAdded(blockText(ob), blockText(rb)) });
          blocks.push(ob);
        } else if (diff.changed.includes(ob.id) && unquotedSentencesLost(ob, rb, quotes).length) {
          // a rewrite that reached past the quoted sentence into the rest of the block is reverted whole (discipline 1)
          reverted.push(ob.id);
          sentencesLost.push({ block: ob.id, lost: unquotedSentencesLost(ob, rb, quotes) });
          blocks.push(ob);
        } else blocks.push(rb);
      } else if (!referenced.has(ob.id) || carried.has(ob.id)) {
        reverted.push(ob.id);
        if (carried.has(ob.id) && ob.id === intro) productKept.push(ob.id);
        else if (carried.has(ob.id) && !offerBlocks.has(ob.id)) promiseKept.push(ob.id);
        blocks.push(ob);
      }
    }
    while (cursor < rev.blocks.length) {
      const nb = rev.blocks[cursor++];
      if (keepNew(nb)) blocks.push(nb);
    }
    return { section_id: orig.section_id, title: rev.title ?? orig.title, blocks };
  });

  // line one stays about the reader (docs/04 Section 9): when the revision replaced the line that states the fact
  // that puts him on the list, or put the sender before it, the opening keeps its words, whatever note asked
  const readerFirstKept: string[] = [];
  if (readerFirst && opts.spec) {
    const aboutReader = (t: string) => addressesReader(t) || statesReaderFact(t, exemptTerms);
    const was = lineOneOf(before, opts.spec);
    const now = lineOneOf(sections, opts.spec);
    const restore = new Set<string>();
    if (was && !senderFirst(was.text, exemptTerms) && (!now || senderFirst(now.text, exemptTerms) || (aboutReader(was.text) && !aboutReader(now.text)))) {
      restore.add(was.sectionId);
      if (now && now.sectionId !== was.sectionId) restore.add(now.sectionId);
      readerFirstKept.push(was.blockId);
    }
    // his state itself ("no website"), said in the body before the revision, is still said in it after
    const body = (secs: Section[]) => readerStateBlocks(secs, opts.spec!, exemptTerms).filter((b) => b.type !== "subject" && b.type !== "preview");
    const held = body(before);
    if (held.length && !body(sections).length) {
      for (const h of held) {
        restore.add(h.sectionId);
        if (!readerFirstKept.includes(h.blockId)) readerFirstKept.push(h.blockId);
      }
    }
    for (let i = 0; i < sections.length; i++) {
      if (!restore.has(sections[i].section_id)) continue;
      const orig = before[i];
      const changedHere = diffBlocks([orig], [sections[i]]);
      for (const id of [...changedHere.changed, ...changedHere.removed]) if (!reverted.includes(id)) reverted.push(id);
      sections[i] = { ...sections[i], blocks: orig.blocks };
    }
  }

  // a ledger tag stays with its figure: a revised block that still says the figure gets back the tag it lost
  const tagsKept: Reconciled["tagsKept"] = [];
  if (opts.claims?.length) {
    const was = new Map(before.flatMap((s) => s.blocks).map((b) => [b.id, b]));
    for (let i = 0; i < sections.length; i++) {
      let restored = false;
      const blocks = sections[i].blocks.map((b) => {
        const ob = was.get(b.id);
        if (!ob || blockText(ob) === blockText(b)) return b;
        const r = restoreFigureTags(ob, b, opts.claims!);
        if (!r.tags.length) return b;
        tagsKept.push({ block: b.id, tags: r.tags });
        restored = true;
        return r.block;
      });
      if (restored) sections[i] = { ...sections[i], blocks };
    }
  }

  const finalDiff = diffBlocks(before, sections);
  const dnt = verifyDoNotTouch(doNotTouch, before, sections);
  return { sections, reverted, sentencesLost, productKept, admissions, promiseKept, offerKept, readerFirstKept, pieceFaults, signoffKept, tagsKept, added: finalDiff.added, removed: finalDiff.removed, changed: finalDiff.changed, doNotTouch: dnt };
}

// ---------------------------------------------------------------- ship

export interface AttentionInput {
  editorial: EditorialVerdict | null;
  factual: FactualOutput | null;
  mechanical: MechanicalReport | null;
  pendingFlags: { source: string; severity: string; quote: string | null; issue: string | null; kind?: string | null }[];
  needsSource: string[];
  openQuestions: string[];
  /** the copy shipped after a final revision that applied the last review's notes and was checked, not reviewed again */
  finalPass?: boolean;
}

/**
 * The desk's own wording, which the user never reads in the attention list: gate letters and ids, rule, section and
 * test numbers, the machine report, the memo, the ledger, and row, verbatim and block ids. The stored verdicts, flags
 * and reports keep all of it.
 */
const DESK_WORDING_RE = /\bGate [A-D]\b|\b(?:rules?|sections?|tests?) \d|§|\bmechanical (?:report|check|pass|step|flags?)\b|\bhard[- ]fail|\b(?:format|hard) (?:hard |format )?gates?\b|\b[a-z_]+\.[a-z_]+\s?(?:<=|>=|==|<|>)\s?\d|\bmemo\b|\bledger\b|\bdo not touch\b|\[\[|\bL:[0-9a-f]{4,}|\brow [0-9a-f]{6,}|\bV\d+\b|\b(?:tier|weight) \d|\b[a-z]+_[a-z_]+\b|\b[a-z]+-\d+\b|\breadback\b|\bdossier\b|\bverbatims?\b|\b(?:no|the|a|that|this|its|which|each|one|any|two|both) rows?\b|\brows? (?:holds?|says?|states?|carr(?:y|ies)|supports?|gives?)\b|\boffer block\b/i;

/** A reference a reviewer puts in brackets after a sentence: "(rule 8)", "(rules 8, 20)", "(Section 7.1)", "(V9, V2)". */
const BRACKETED_REF_RE = /\s*\((?:(?:rules?|sections?|tests?) \d[^()]*|§[^()]*|docs\/04[^()]*|V\d+(?:,\s*V\d+)*)\)/gi;

/**
 * A reviewer's sentence as the user reads it: ledger tags off, a gate or rule label in front of it off, bracketed
 * references off. Null when the desk's wording is still in it; the caller then says the thing in its own plain words.
 */
export function plainNote(text: string | null | undefined): string | null {
  let t = readerText(text ?? "");
  t = t.replace(/^\s*Gate [A-D]\s*[:.]\s*/i, "");
  t = t.replace(/^\s*(?:Rules?|Sections?|Tests?) \d+(?:\.\d+)?(?:(?:,| and|, and) (?:(?:rules?|sections?|tests?) )?\d+(?:\.\d+)?)*\s*:\s*/i, "");
  t = t.replace(BRACKETED_REF_RE, "").replace(/\s{2,}/g, " ").replace(/\s+([.,;:!?])/g, "$1").trim();
  if (!t || DESK_WORDING_RE.test(t)) return null;
  return /^[a-z]/.test(t) ? t[0].toUpperCase() + t.slice(1) : t;
}

/**
 * A copy chief note that only repeats a machine check (a count, a limit, the tell score). The checks speak for
 * themselves in the attention list, from the report of the copy that ships: a note about a limit the shipped copy no
 * longer breaks is stale, and one it still breaks is listed once, by the check.
 */
const MACHINE_CHECK_NOTE_RE = /\bmechanical (?:report|check|pass)\b|\bhard[- ]fail|\b(?:format|hard) (?:hard |format )?gates?\b|\b[a-z_]+\.[a-z_]+\s?(?:<=|>=|==)\s?\d|\bcounted words\b|\bword count\b|\btell score\b/i;
const machineCheckNote = (fails: string | null | undefined, quote: string | null | undefined) => MACHINE_CHECK_NOTE_RE.test(fails ?? "") || /^\s*MECHANICAL REPORT\b/i.test(quote ?? "");

/**
 * What the copy chief's stop means, in the list's own words, built from the verdict's fields (the gate it stopped at
 * and the line it quotes). The note itself is written for the reviser, in the desk's wording, and is never printed in
 * the list, cleaned or not: the Review tab has it.
 */
const CHIEF_SAYS: Record<string, string> = {
  A: "The piece does not yet make the one argument it was built on.",
  B: "The opening does not yet earn the read.",
  C: "A claim or the promise in the piece does not yet stand as written.",
  D: "The voice still reads as machine-written in places.",
};
const chiefSays = (g: string | null | undefined, lineShown = true) => `${(g && CHIEF_SAYS[g]) || (lineShown ? "The copy chief left a note on this line." : "The copy chief left a note on one line of the piece.")} The Review tab has the note in full.`;
const factSays = (invented: boolean) =>
  invented
    ? "This line states something that is not among the facts on file for this offer: a number, a name, a quote, a study or an event."
    : "The fact check has a question about this line. The Flags tab has it, with a rewritten line you can take or leave.";
const capital = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** A stored machine-check flag as a plain sentence. A flag written before the plain wording carries the raw gate, or the rule name with its tier and weight. */
function plainMechanical(issue: string, kind: string | null | undefined): string {
  const t = issue.trim();
  const gate = /^format hard gate failed:\s*(.+)$/i.exec(t);
  if (gate) return plainGate(gate[1]);
  const tell = /^([a-z0-9_]+): (\d+) occurrences? \(tier \d, weight \d+\)\. Fix: ([\s\S]+)$/.exec(t);
  const fallback = kind && kind !== "format_gate" ? `${capital(plainTell(kind))}. The Flags tab shows where.` : kind === "format_gate" ? "The piece misses one of this format's fixed limits." : "The copy fails one of the machine checks. The Flags tab shows which.";
  if (tell) {
    const fix = plainNote(tell[3]);
    return fix ? `${capital(plainTell(tell[1]))}: ${tell[2]} place${tell[2] === "1" ? "" : "s"}. ${fix}` : `${capital(plainTell(tell[1]))}: ${tell[2]} place${tell[2] === "1" ? "" : "s"}. The Flags tab shows where.`;
  }
  return plainNote(t) ?? fallback;
}

/**
 * What the user must look at before shipping: unresolved fatal and high flags, as plain sentences. No line carries a
 * gate letter or id, a rule or section number, or the desk's names for its own papers. The copy chief's note is said
 * in the list's own words, built from the gate and the quoted line, and a note that only repeats a machine check is
 * left to the check; a fact check or tell sentence is shown when it reads plainly and said in the list's own words
 * when it does not. NEEDS SOURCE lines and open questions have their own sections of the piece.
 */
export function userAttention(input: AttentionInput): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (s: string) => {
    const k = s.trim();
    if (k && !seen.has(k.toLowerCase())) {
      seen.add(k.toLowerCase());
      out.push(k);
    }
  };
  const who: Record<string, string> = { editorial: "copy chief", factual: "fact check", mechanical: "tell check", cold_read: "blind reader" };
  const gate: Record<string, string> = { A: "the argument", B: "the lead", C: "the claims", D: "the voice" };
  // the line a note is on, as the reader meets it (no ledger tag); a note on the machine report quotes no line
  const line = (q: string | null | undefined) => {
    const t = readerText(q ?? "").trim();
    return t && !/^MECHANICAL REPORT\b/i.test(t) ? ` (line: "${t}")` : "";
  };
  // the fact check's flags are the user's call (docs/04 §8.3), except an invented fact, which is the engine's to fix
  for (const f of input.pendingFlags) {
    if (f.severity !== "fatal" && f.severity !== "high") continue;
    if (f.source === "editorial") {
      const fails = (f.issue ?? "").split(/\s+Fix: /)[0];
      if (machineCheckNote(fails, f.quote)) continue;
      const g = /^one_thing:gate_([A-D])$/.exec(f.kind ?? "")?.[1] ?? /^Gate ([A-D])\b/.exec(fails.trim())?.[1] ?? null;
      push(`Fix first (copy chief): ${chiefSays(g, !!line(f.quote))}${line(f.quote)}`);
    } else if (f.source === "factual") {
      const invented = f.kind === "fabrication";
      push(`${invented ? "Fix first (fact check, invented fact)" : "Your call (fact check)"}: ${plainNote(f.issue) ?? factSays(invented)}${line(f.quote)}`);
    } else if (f.source === "mechanical") {
      push(`Fix first (${f.kind === "format_gate" ? "format check" : "tell check"}): ${plainMechanical(f.issue ?? "", f.kind)}${line(f.quote)}`);
    } else {
      push(`Fix first (${who[f.source] ?? f.source}): ${plainNote(f.issue) ?? "A reviewer stopped on this line. The Flags tab has the note."}${line(f.quote)}`);
    }
  }
  // the owner's stack is a piece-level verdict: its flags are medium one by one, so it is listed whatever else is pending
  for (const r of input.mechanical?.hard_fail_reasons ?? []) if (/^owner_stack: \d+/.test(r)) push(`Fix first (tell check): ${plainReason(r)}`);
  // the promise check is a note: the copy is shipped, and the user sees that no sentence says the promise
  for (const f of input.mechanical?.flags ?? []) if (f.tell === "promise_unstated") push(`Worth fixing (promise check): ${f.fix.replace(BRACKETED_REF_RE, "")}`);
  // the last review's main note went into the final revision, which no reviewer read again: said whatever is pending.
  // A note that only repeated a machine check is left out: the report of the copy that ships speaks for it
  if (input.finalPass && input.editorial && input.editorial.verdict !== "APPROVE" && input.editorial.one_thing) {
    const n = input.editorial.one_thing;
    if (!machineCheckNote(n.fails, n.quote)) push(`Check this (copy chief): the last revision worked on this note, and nobody reviewed it again: ${chiefSays(input.editorial.reject_gate, false)}`);
  }
  if (input.pendingFlags.length === 0) {
    if (!input.finalPass && input.editorial && input.editorial.verdict !== "APPROVE" && input.editorial.one_thing) {
      // A rejection at a gate blocks; a "revise" note after the last revision pass is advice, not a blocker.
      const n = input.editorial.one_thing;
      const g = input.editorial.reject_gate;
      const label = input.editorial.verdict === "REJECT" ? "Fix first" : "Worth fixing";
      if (!machineCheckNote(n.fails, n.quote)) push(`${label} (copy chief${g ? `, ${gate[g] ?? g}` : ""}): ${chiefSays(g, !!line(n.quote))}${line(n.quote)}`);
    }
    for (const f of input.factual?.flags ?? []) if (f.severity === "fatal" || f.severity === "high") push(`${f.fabrication ? "Fix first (fact check, invented fact)" : "Your call (fact check)"}: ${plainNote(f.issue) ?? factSays(f.fabrication)}${line(f.quote)}`);
    for (const r of input.mechanical?.hard_fail_reasons ?? []) push(`Fix first (${r.startsWith("gate:") ? "format check" : "tell check"}): ${plainReason(r)}`);
  }
  // Lines that need a source and the offer's open questions are shown in their own sections of the piece
  // (and the questions on the offer page); listing them here again made every piece look blocked.
  return out;
}
