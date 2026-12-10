/**
 * The reader as the user gave him (docs/04 Section 9, the owner's ruling of 2026-12-10). A line that states the fact
 * that puts the reader on the list is supported: the detector does not count it as a weakening admission (rule 12 is
 * about the product), the tell edit does not word it away, the fact check does not flag it, the copy chief does not
 * protect a sentence about the sender or a stranger's line in its place, and a revision that loses it keeps the
 * opening as written. An offer whose reader facts do not hold the phrase behaves as before.
 */
import { assert, assertEquals } from "@std/assert";
import { admissionsAdded, admissionsIn, keepsReaderState } from "../draft/admissions.ts";
import { factsText } from "../draft/brief_text.ts";
import { deskFaultsText, deskMechanical, deskRulesText, exemptTermsFor, hasReaderFacts, readerExemptTerms, readerFactsFor, readerFactsOf, readerFactsText, readerPhrasesIn, readsDeskRules } from "../draft/reader_facts.ts";
import { dropNoteProblems, introducesWeakening, noteProblems, postProcessFactual, reconcileRevision, unprotectFaults, type PieceGuards } from "../draft/review.ts";
import { applyEdits, editableUnits, ownerTellCount, type PieceEdit, unitFindings } from "../draft/tell_edit.ts";
import { FORMATS } from "../formats/index.ts";
import type { Section } from "../schemas/draft.ts";
import type { FactualOutput, RevisionOutput } from "../schemas/review.ts";
import { analyzeDraft, analyzeText, evaluateGates, exemptTermsFrom, lineOneOf, offerOwnWords, ownerTellsIn, readerFactOnly, senderFirstLines, statesReaderFact, strangerQuoteLines } from "../tells.ts";
import * as F from "./copy_fixtures.ts";

const EX1 = exemptTermsFor(F.runCtx(F.RUN1));
const EX2 = exemptTermsFor(F.runCtx(F.RUN2));
const G1: PieceGuards = { spec: F.COLD, claims: F.RUN1.claims, exemptTerms: EX1 };
const G2: PieceGuards = { spec: F.COLD, claims: F.RUN2.claims, exemptTerms: EX2 };
/** Another offer: its reader facts say nothing of a website. */
const OTHER = [...exemptTermsFrom("Pull Shot Coffee"), ...readerExemptTerms({ who: ["Home espresso drinkers"], situation: "Buys beans at the supermarket", purpose: null, product: null, answers: [] })];

const READER_LINES = ["Your business has no website yet.", "I couldn't find a website for your business.", "no website yet", "I looked you up and found no website.", "Local business owner without a website"];
const tells = (text: string, exemptTerms: string[]) => analyzeText(text, { format: F.COLD, exemptTerms }).flags.map((f) => `${f.tell} x${f.count}`);

// ---- the facts and the terms

Deno.test("reader facts: who the reader is and his situation come from the offer's setup and the brief, the same for both runs", () => {
  const facts = readerFactsFor(F.runCtx(F.RUN1));
  assertEquals(facts, { who: [F.READER], situation: F.SITUATION, purpose: null, product: null, answers: [] });
  assertEquals(readerFactsFor(F.runCtx(F.RUN2)), facts);
  assert(hasReaderFacts(facts));
  // his state and his words ride the offer's exempt terms as marked terms, beside the literal words of what it sells
  assertEquals(readerExemptTerms(facts), ["reader:website", "readerword:local", "readerword:business", "readerword:owner", "readerword:without", "readerword:website", "readerword:run"]);
  // and the offer's own money amounts, for tell 14's price exemption (tests/copy_followup.test.ts)
  // and the sender's names for the gates of a piece that opens on the reader: his first name, his last, his company
  const sender = ["senderfirst:Chris", "sendername:Walker", "sendername:Superstar SEO"];
  assertEquals(EX1, ["superstar", "design", "hour", "website", ...readerExemptTerms(facts), "amount:399", "amount:149", ...sender]);
  assertEquals(EX2, ["design", ...readerExemptTerms(facts), "amount:399", "amount:149", ...sender]);
  assertEquals(offerOwnWords(EX1), ["superstar", "design", "hour", "website"]);
  assertEquals(offerOwnWords(EX2), ["design"]);
  // an offer whose reader facts hold no such state gets no state term
  assertEquals(OTHER.filter((t) => t.startsWith("reader:")), []);
  assertEquals(hasReaderFacts(readerFactsOf({ offer: { name: "X", setup: {} }, brief: null })), false);
});

Deno.test("reader facts: a reader fact in the purpose counts when the sentence ties it to the people the piece is for; a sentence about the product gives none", () => {
  assertEquals(readerPhrasesIn("Websites for local businesses with no website."), ["no website"]);
  assertEquals(readerPhrasesIn("Write to owners who have no website yet."), ["no website yet"]);
  // rule 12's own case: the admission is about the product, tied to no reader
  assertEquals(readerPhrasesIn("Pull Shot Coffee, a planned espresso bean subscription with no website yet"), []);
  assertEquals(readerPhrasesIn("We have no website yet, so we sell to shops."), []);
  const facts = readerFactsOf({ offer: { name: "Listing Help", setup: { reader: "Restaurant owners" } }, brief: null, purpose: "Write to owners who have no website yet.", questions: [{ question: "Who is on the list?", answer: "Restaurants in Leeds." }, { question: "Unanswered", answer: null }] });
  assertEquals(facts.purpose, "Write to owners who have no website yet.");
  assertEquals(facts.answers, [{ question: "Who is on the list?", answer: "Restaurants in Leeds." }]);
  assertEquals(readerExemptTerms(facts).filter((t) => t.startsWith("reader:")), ["reader:website"]);
  const text = readerFactsText(facts);
  assert(text.includes("Who he is: Restaurant owners") && text.includes("In what the user asked for: Write to owners who have no website yet.") && text.includes("Answered by the user: Who is on the list? Restaurants in Leeds."), text);
});

// ---- H: an admission is about the product, never the reader

Deno.test("reader facts: for this offer the lines that state the reader raise no weakening admission and no owner's tell", () => {
  for (const line of READER_LINES) {
    assertEquals(tells(line, EX1), [], line);
    assertEquals(tells(line, EX2), [], line);
    assertEquals(ownerTellsIn(line, EX1, F.COLD), 0, line);
    assertEquals(admissionsIn(line, EX1), [], line);
    assert(keepsReaderState(line, EX1) && statesReaderFact(line, EX1) && readerFactOnly(line, EX1), line);
  }
});

Deno.test("reader facts: without them, and for an offer whose reader facts do not hold the phrase, every admission reads as before", () => {
  // "I couldn't find a website" is no admission by the rule's own wording; the other four are
  const before: Record<string, string[]> = {
    "Your business has no website yet.": ["no website yet"],
    "I couldn't find a website for your business.": [],
    "no website yet": ["no website yet"],
    "I looked you up and found no website.": ["no website"],
    "Local business owner without a website": ["without a website"],
  };
  for (const line of READER_LINES) {
    const expected = before[line].length ? ["weakening_admission x1"] : [];
    assertEquals(tells(line, []), expected, line);
    assertEquals(tells(line, OTHER), expected, `${line} (another offer)`);
    assertEquals(ownerTellsIn(line, [], F.COLD), before[line].length, line);
    assertEquals(admissionsIn(line), before[line], line);
    assertEquals(keepsReaderState(line, []), false, line);
  }
  // rule 12's own example, a product that is only planned and has no site: it still fires
  const product = "Pull Shot Coffee, a planned espresso bean subscription with no website yet";
  assertEquals(tells(product, []), ["weakening_admission x2"]);
  assertEquals(tells(product, OTHER), ["weakening_admission x2"]);
  assertEquals(admissionsIn(product, OTHER), ["a planned espresso bean subscription", "no website yet"]);
  // and for this offer the part that is about the product ("a planned subscription") is still counted
  assertEquals(tells(product, EX1), ["weakening_admission x1"]);
  assertEquals(admissionsIn(product, EX1), ["a planned espresso bean subscription"]);
  assertEquals(readerFactOnly(product, EX1), false);
  // an admission about the seller is never the reader's state
  assertEquals(admissionsIn("We are new and have no customers yet.", EX1), ["no customers yet"]);
  assertEquals(keepsReaderState("We are new and have no customers yet.", EX1), false);
  // nor is the reader's own lack said of the seller, with his "we", "our" or "my" in the sentence
  for (const line of ["We have no website yet.", "Our studio has no website yet, but your shop can.", "My business is still without a website."]) {
    assertEquals(tells(line, EX1), ["weakening_admission x1"], line);
    assertEquals(admissionsIn(line, EX1).length, 1, line);
    assertEquals(keepsReaderState(line, EX1), false, line);
    assertEquals(statesReaderFact(line, EX1), false, line);
  }
  // the reader's state in the sentence beside one of the seller's still is his
  assertEquals(admissionsIn("We build sites. Your business has no website yet.", EX1), []);
  assertEquals(tells("We build sites. Your business has no website yet.", EX1).filter((t) => t.startsWith("weakening_admission")), []);
});

Deno.test("reader facts: an edit that writes the reader's state adds no admission; one about the seller still does", () => {
  assertEquals(admissionsAdded("Your website", "no website yet", EX1), []);
  assertEquals(admissionsAdded("Your website", "no website yet"), ["no website yet"]);
  assertEquals(admissionsAdded("Your website is live.", "We have no customers yet.", EX1), ["no customers yet"]);
  assertEquals(admissionsAdded("Your business has no website yet.", "We have no website yet.", EX1), ["no website yet"]);
  assertEquals(introducesWeakening("Your business has a website.", "Your business has no website yet.", EX1), false);
  assertEquals(introducesWeakening("Your business has a website.", "Your business has no website yet.", []), true);
});

Deno.test("reader facts: run 1's first draft, run 2's first draft and the approved email raise no weakening admission and no owner's tell", () => {
  for (const [name, sections, run, terms] of [["run 1 draft 1", F.RUN1_DRAFT1, F.RUN1, EX1], ["run 2 draft 1", F.RUN2_DRAFT1, F.RUN2, EX2], ["the approved email", F.APPROVED, F.RUN1, EX1], ["the approved email, run 2's offer", F.APPROVED, F.RUN2, EX2]] as const) {
    const report = analyzeDraft(sections, F.COLD, { exemptTerms: terms, claims: run.claims });
    assertEquals(report.flags.filter((f) => f.tell === "weakening_admission"), [], name);
    assertEquals(report.owner_tells, 0, name);
    assertEquals(ownerTellCount(F.draftOf(sections), F.COLD, terms), 0, name);
    assertEquals(unitFindings(editableUnits(F.draftOf(sections), F.COLD), F.COLD, terms), [], name);
  }
  // without the reader facts the detector read the subject and line one as admissions, which is what run 1's tell edit acted on
  const bare = analyzeDraft(F.RUN1_DRAFT1, F.COLD, { exemptTerms: [] });
  assertEquals(bare.flags.filter((f) => f.tell === "weakening_admission").map((f) => f.count), [2]);
  assertEquals(unitFindings(editableUnits(F.draftOf(F.RUN1_DRAFT1), F.COLD), F.COLD, []).map((f) => [f.ref, f.tell]), [["subject-1", "weakening_admission"], ["observation-2", "weakening_admission"]]);
  assertEquals(ownerTellCount(F.draftOf(F.APPROVED), F.COLD, []), 1);
});

// ---- the tell edit

const edit1 = (sections: Section[], e: { ref: string; before: string; after: string; tell: string }, piece: PieceEdit) => {
  const r = applyEdits(editableUnits(F.draftOf(sections), F.COLD), [e], "email", undefined, undefined, piece);
  return { applied: r.applied.length, reason: (r.rejected[0] as { reason?: string } | undefined)?.reason ?? null, text: r.units.find((u) => u.ref === e.ref)?.text };
};

Deno.test("tell edit: the edit run 1 stored (the subject's reader fact worded away) is refused for this offer", () => {
  const piece: PieceEdit = { exemptTerms: EX1, spec: F.COLD, lineOneRef: lineOneOf(F.RUN1_DRAFT1, F.COLD)?.blockId ?? null };
  assertEquals(piece.lineOneRef, "observation-2");
  const kept = edit1(F.RUN1_DRAFT1, F.RUN1_SUBJECT_EDIT, piece);
  assertEquals([kept.applied, kept.text], [0, "no website yet"]);
  assert(kept.reason?.startsWith(`the words "no website yet" state the reader as the user gave him`), kept.reason ?? "");
  // with no piece guards, or in a format that does not open on the reader, the edit applies as it did in run 1
  assertEquals(edit1(F.RUN1_DRAFT1, F.RUN1_SUBJECT_EDIT, {}), { applied: 1, reason: null, text: "Your website" });
  assertEquals(edit1(F.RUN1_DRAFT1, F.RUN1_SUBJECT_EDIT, { exemptTerms: EX1, spec: FORMATS.email_single, lineOneRef: null }), { applied: 1, reason: null, text: "Your website" });
});

Deno.test("tell edit: line one may be said another way, never worded away, and no edit writes the sender in", () => {
  const piece: PieceEdit = { exemptTerms: EX1, spec: F.COLD, lineOneRef: "observation-2" };
  const cut = edit1(F.RUN1_DRAFT1, { ref: "observation-2", before: "I looked your business up online. No website. ", after: "", tell: "weakening admission" }, piece);
  assertEquals(cut.applied, 0);
  assert(cut.reason?.includes("state the reader as the user gave him") && cut.text?.startsWith("I looked your business up online. No website."), cut.reason ?? "");
  const lost = edit1(F.RUN1_DRAFT1, { ref: "observation-2", before: "I looked your business up online. No website.", after: "I looked your business up online.", tell: "weakening admission" }, piece);
  assertEquals(lost.applied, 0);
  const reworded = edit1(F.RUN1_DRAFT1, { ref: "observation-2", before: "I looked your business up online. No website.", after: "I couldn't find a website for your business.", tell: "fragment" }, piece);
  assertEquals(reworded.applied, 1);
  assert(reworded.text?.startsWith("I couldn't find a website for your business."));

  const approved: PieceEdit = { exemptTerms: EX1, spec: F.COLD, lineOneRef: lineOneOf(F.APPROVED, F.COLD)?.blockId ?? null };
  const named = edit1(F.APPROVED, { ref: "observation-2", before: "I couldn't find a website for your business.", after: "I'm Chris, and I couldn't find a website for your business.", tell: "x" }, approved);
  assertEquals([named.applied, named.text], [0, "I couldn't find a website for your business."]);
  for (const e of [
    { ref: "observation-2", before: "I couldn't find a website for your business.", after: "I build websites. I couldn't find a website for your business.", tell: "x" },
    { ref: "problem_or_case-2", before: "I'll build yours in 24 hours", after: "I build websites for local businesses. I'll build yours in 24 hours", tell: "x" },
  ]) {
    const r = edit1(F.APPROVED, e, approved);
    assertEquals(r.applied, 0, e.after);
    assert(r.reason?.startsWith("the edit says who the sender is or what he does, with no reader in the sentence"), r.reason ?? "");
  }
  // putting the reader's fact back in the subject is no admission for this offer; without the reader facts it is one
  const final: PieceEdit = { exemptTerms: EX1, spec: F.COLD, lineOneRef: "observation-2" };
  assertEquals(edit1(F.RUN1_FINAL, { ref: "subject-1", before: "Your website", after: "no website yet", tell: "x" }, final).applied, 1);
  const bare = edit1(F.RUN1_FINAL, { ref: "subject-1", before: "Your website", after: "no website yet", tell: "x" }, {});
  assertEquals(bare.applied, 0);
  assert(bare.reason?.startsWith("a weakening admission was added"), bare.reason ?? "");
});

// ---- the copy chief's notes

Deno.test("copy chief: a sentence about the sender and a stranger's line are never kept as a strength or under DO NOT TOUCH", () => {
  // run 1, first review: the self-introduction was praised ("A plain who-and-why") and protected
  const intro1 = `I'm Chris, and I build websites for local businesses [[L:${F.R1.local}]].`;
  assert(F.RUN1_EDITORIAL_1.what_works.some((w) => w.quote === intro1) && F.RUN1_EDITORIAL_1.do_not_touch.includes(intro1));
  const one = unprotectFaults(F.RUN1_EDITORIAL_1, G1);
  assertEquals(one.dropped, [intro1]);
  assertEquals(one.verdict.what_works.map((w) => w.quote), ["I looked your business up online. No website.", "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it."]);
  assertEquals(one.verdict.do_not_touch, ["I looked your business up online. No website.", "Hire a designer and he builds the site, then disappears, and when it breaks nobody fixes it.", `I build yours in 24 hours [[L:${F.R1.day}]] for $399 [[L:${F.R1.price}]].`]);
  assertEquals(unprotectFaults(F.RUN1_EDITORIAL_3, G1).dropped, [intro1]);
  // run 2: the Reddit comment and the self-introduction
  const top = `The top comment on one Reddit thread was "${F.TOP_COMMENT}"`;
  assertEquals(unprotectFaults(F.RUN2_EDITORIAL_1, G2).dropped, [`${top} [[L:${F.R2.top}]]`]);
  const two = unprotectFaults(F.RUN2_EDITORIAL_2, G2);
  assertEquals(two.dropped, [top, "I'm Chris Walker of Superstar SEO."]);
  assertEquals(two.verdict.do_not_touch, ["Want my team to build yours?", "Reply yes and my team starts on yours.", "your website"]);
  assertEquals(two.verdict.what_works.map((w) => w.quote), ["Want my team to build yours?"]);
  const three = unprotectFaults(F.RUN2_EDITORIAL_3, G2);
  assertEquals(three.dropped.length, 3);
  assertEquals(three.verdict.do_not_touch, ["Want my team to build yours?", "Reply yes and my team starts on yours."]);
  // the line that states the reader stays protected, and with no guards nothing changes
  assert(one.verdict.do_not_touch.includes("I looked your business up online. No website."));
  for (const v of [...F.RUN1_EDITORIALS, ...F.RUN2_EDITORIALS]) assertEquals(unprotectFaults(v, {}), { verdict: v, dropped: [] });
});

Deno.test("copy chief: a note that asks for the sender, or writes an example about him or from a stranger, is named and dropped", () => {
  for (const v of [...F.RUN1_EDITORIALS, ...F.RUN2_EDITORIALS]) assertEquals(noteProblems(v), [], "with no guards a note reads as before");
  assertEquals(noteProblems(F.RUN1_EDITORIAL_1, G1), []);
  assertEquals(noteProblems(F.RUN1_EDITORIAL_3, G1), []);
  // run 2, first review: a tagged forum line asked for in the follow-up, and the full name asked for in the sign-off
  const p1 = noteProblems(F.RUN2_EDITORIAL_1, G2);
  assertEquals(p1.length, 3);
  assert(p1[0].startsWith("An example line says who the sender is or what he does, with no reader in the sentence"), p1[0]);
  assert(p1[1].startsWith("An example line quotes or cites a stranger"), p1[1]);
  assert(p1[2].startsWith(`A direction asks for the sender's full name, a title, his company, or who he is and why he writes (on "Chris")`), p1[2]);
  const d1 = dropNoteProblems(F.RUN2_EDITORIAL_1, G2);
  assertEquals(d1.secondary_notes, []);
  assertEquals(d1.one_thing, F.RUN2_EDITORIAL_1.one_thing, "the main note asked for neither and stands as written");
  assertEquals(noteProblems(d1, G2), []);
  // run 2, second review: "I keep coming back to one more line from Reddit" and "I write to local businesses because..."
  assertEquals(noteProblems(F.RUN2_EDITORIAL_2, G2).length, 3);
  const d2 = dropNoteProblems(F.RUN2_EDITORIAL_2, G2);
  assertEquals(d2.secondary_notes.map((n) => n.quote), ["MECHANICAL REPORT: cold_email.words<=100 (actual 143)"]);
  // run 2, last review: the main note's example quoted the stranger; the note stays and its direction is said by the desk
  const p3 = noteProblems(F.RUN2_EDITORIAL_3, G2);
  assertEquals(p3.length, 1);
  assert(p3[0].startsWith(`An example line quotes or cites a stranger ("Another Reddit commenter wrote`), p3[0]);
  const d3 = dropNoteProblems(F.RUN2_EDITORIAL_3, G2);
  assertEquals(d3.one_thing?.quote, F.RUN2_EDITORIAL_3.one_thing?.quote);
  assertEquals(d3.one_thing?.do, "Fix what this note names in the line it quotes, in the sender's own plain words, with the reader in the sentence. Nothing before the sign-off says who the sender is or what he does, his first name in the sign-off is all the piece says of him, and no line quotes or cites a stranger.");
  assertEquals(noteProblems(d3, G2), []);
});

// ---- the fact check

const facts = (flags: FactualOutput["flags"]): FactualOutput => ({ flags, consistency_check: { ok: true, mismatches: [] }, needs_source: [] });
const narrative = (quote: string, suggested_rewrite: string | null, over: Partial<FactualOutput["flags"][number]> = {}): FactualOutput["flags"][number] => ({ quote, rule: "§8.3 test 10: a narrative claim no ledger row holds", issue: "No row holds it.", suggested_rewrite, severity: "medium", claim_type: "narrative", claim_id: null, test: 10, fabrication: false, ...over });

Deno.test("fact check: the flag run 1 stored on the line that states the reader is dropped; the sign-off note stays the user's call", () => {
  const out = facts([F.RUN1_READER_FACT_FLAG, F.SIGNOFF_FLAG]);
  const pp = postProcessFactual(out, F.RUN1.claims, EX1, F.COLD);
  assertEquals(pp.output.flags, [F.SIGNOFF_FLAG]);
  assertEquals(pp.dropped, [{ quote: F.RUN1_READER_FACT_FLAG.quote, why: "the line states the reader as the user gave him" }]);
  assertEquals(pp.violations.length, 1);
  assert(pp.violations[0].startsWith(`a flag on the line that states the reader as the user gave him: "I looked your business up online. No website."`), pp.violations[0]);
  // as it ran in production: no reader facts reached the check, and the flag stood with a rewrite that opens on the sender
  const bare = postProcessFactual(out, F.RUN1.claims);
  assertEquals(bare.output.flags.length, 2);
  assertEquals(bare.dropped, []);
  // another format does not open on the reader: the check reads the line as before
  assertEquals(postProcessFactual(out, F.RUN1.claims, EX1, FORMATS.email_single).output.flags.length, 2);
});

Deno.test("fact check: stating the reader is never an invented observation; detail beyond what the user gave still is", () => {
  const kept = (quote: string, rewrite: string | null, over: Partial<FactualOutput["flags"][number]> = {}) => postProcessFactual(facts([narrative(quote, rewrite, over)]), F.RUN1.claims, EX1, F.COLD);
  for (const [quote, rewrite] of [
    ["I couldn't find a website for your business.", "I build websites for local businesses."],
    ["I couldn't find a website for your business.", null],
    ["Your business has no website yet.", "Your business may not have a website yet."],
    ["I looked you up and found no website.", "I'm Chris, and I build websites for local businesses that don't have one yet."],
    ["I looked your business up online. No website.", null],
  ] as const) {
    const pp = kept(quote, rewrite);
    assertEquals(pp.output.flags, [], quote);
    assertEquals(pp.dropped, [{ quote, why: "the line states the reader as the user gave him" }], quote);
  }
  // a named place and a date are detail the user did not give: the flag stands, with a rewrite that keeps the reader's state
  const detail = kept("I saw your post on Facebook last Tuesday and found no website.", "I found no website for your business.");
  assertEquals(detail.output.flags.length, 1);
  assertEquals(detail.violations, []);
  // the same flag with a rewrite that puts the sender in the line's place is refused
  const sender = kept("I saw your post on Facebook last Tuesday and found no website.", "I'm Chris Walker of Superstar SEO.");
  assertEquals(sender.output.flags, []);
  assertEquals(sender.dropped[0].why, "rewrite cuts or rewrites away the line that states the reader as the user gave him");
  // and no rewrite brings a stranger in
  const stranger = kept("People look a business up before they call.", "One Reddit commenter wrote that he skips a business with no site.");
  assertEquals(stranger.output.flags, []);
  assertEquals(stranger.dropped[0].why, "rewrite quotes or cites a stranger where the line did not");
  // an invented fact is the engine's hard stop and is never dropped by this guard
  const invented = postProcessFactual(facts([F.RUN2_FABRICATION_FLAG]), F.RUN2.claims, EX2, F.COLD);
  assertEquals(invented.output.flags.map((f) => f.fabrication), [true]);
  assertEquals(invented.dropped, []);
});

// ---- the revision

const textOf = (s: Section[], id: string) => s.flatMap((x) => x.blocks).find((b) => b.id === id)?.text;
function revision(before: Section[], after: Section[]): RevisionOutput {
  const changes = before.flatMap((s) => s.blocks).filter((b) => textOf(after, b.id) !== b.text).map((b) => ({ block_id: b.id, before: b.text, after: textOf(after, b.id) ?? "", reason: "note", source: "editorial" as const }));
  return { sections: after, changes, untouched_confirmed: [] };
}
const withText = (base: Section[], text: Record<string, string>): Section[] => base.map((s) => ({ ...s, blocks: s.blocks.map((b) => (b.id in text ? { ...b, text: text[b.id] } : b)) }));
const reconcile = (before: Section[], after: Section[], quotes: string[], guards: PieceGuards) => reconcileRevision(before, revision(before, after), quotes, [], undefined, guards);

Deno.test("revision: run 1's third revision cut the two sentences about the reader; the opening now keeps its words", () => {
  const [v4, v5] = [F.RUN1_VERSIONS[3], F.RUN1_VERSIONS[4]];
  assert(textOf(v4, "observation-2")!.startsWith("I looked your business up online. No website.") && textOf(v5, "observation-2")!.startsWith("I'm Chris"));
  // the note quoted the whole opening block, so the change was "asked for"; it still may not lose the reader's fact
  const quotes = [F.RUN1_EDITORIAL_3.one_thing!.quote];
  const kept = reconcile(v4, v5, quotes, G1);
  assertEquals(kept.readerFirstKept, ["observation-2"]);
  assertEquals(textOf(kept.sections, "observation-2"), textOf(v4, "observation-2"));
  assert(kept.reverted.includes("observation-2"));
  // as it ran: with no guards, or in a format that does not open on the reader, the revision's opening is accepted
  for (const g of [{}, { ...G1, spec: FORMATS.email_single }]) {
    const r = reconcile(v4, v5, quotes, g);
    assertEquals(r.readerFirstKept, []);
    assert(r.changed.includes("observation-2"));
    assertEquals(textOf(r.sections, "observation-2"), textOf(v5, "observation-2"));
  }
});

Deno.test("revision: run 2's first revision wrote the sender and a second stranger in; those blocks keep their words and the rest is taken", () => {
  const [v1, v2] = [F.RUN2_VERSIONS[0], F.RUN2_VERSIONS[1]];
  const quotes = v1.flatMap((s) => s.blocks).map((b) => b.text);
  const r = reconcile(v1, v2, quotes, G2);
  assertEquals(r.pieceFaults, [
    { block: "observation-2", lines: ["I'm Chris Walker of Superstar SEO.", "I write to local businesses because of what their customers post online."] },
    { block: "followup-1", lines: [`Another Reddit commenter wrote, "${F.OWN_COMMENT}"`] },
  ]);
  assertEquals(textOf(r.sections, "observation-2"), textOf(v1, "observation-2"));
  assertEquals(textOf(r.sections, "followup-1"), textOf(v1, "followup-1"));
  // the full name it signed with goes back to the first name (docs/04 Section 9: the sign-off is the first name alone)
  assertEquals(r.signoffKept, [{ block: "signoff-1", text: "Chris Walker" }, { block: "followup-2", text: "Chris Walker" }]);
  assertEquals([textOf(r.sections, "signoff-1"), textOf(r.sections, "followup-2")], ["Chris", "Chris"]);
  assertEquals(r.changed, ["problem_or_case-1"]);
  // as it ran
  const bare = reconcile(v1, v2, quotes, {});
  assertEquals([bare.pieceFaults, bare.signoffKept], [[], []]);
  assertEquals(bare.changed, ["observation-2", "problem_or_case-1", "signoff-1", "followup-1", "followup-2"]);
});

Deno.test("revision: the fix each gate asks for is accepted, and a revision that brings a fault in is not", () => {
  // the quotation said in the sender's own words, the reader's line kept
  const own = withText(F.RUN2_DRAFT1, { "observation-2": "I looked you up and found no website. People look a business up before they call." });
  const a = reconcile(F.RUN2_DRAFT1, own, strangerQuoteLines(F.RUN2_DRAFT1, F.COLD, F.RUN2.claims), G2);
  assertEquals([a.reverted, a.pieceFaults, a.changed], [[], [], ["observation-2"]]);
  assertEquals(evaluateGates(a.sections, F.COLD, { claims: F.RUN2.claims }).failures, []);
  // run 1's first draft with its sentence about the sender cut
  const cut = withText(F.RUN1_DRAFT1, { "observation-2": "I looked your business up online. No website." });
  const b = reconcile(F.RUN1_DRAFT1, cut, senderFirstLines(F.RUN1_DRAFT1, F.COLD), G1);
  assertEquals([b.reverted, b.readerFirstKept, b.changed], [[], [], ["observation-2"]]);
  assertEquals(evaluateGates(b.sections, F.COLD, { claims: F.RUN1.claims }).failures, []);

  const body = "People look a business up before they call. With no site, there is nothing of yours for them to find.";
  const stranger = withText(F.APPROVED, { "problem_or_case-1": `One Reddit commenter wrote, "${F.TOP_COMMENT}" [[L:${F.R2.top}]] With no site, there is nothing of yours for them to find.` });
  const c = reconcile(F.APPROVED, stranger, [body], { ...G1, claims: F.RUN2.claims });
  assertEquals(c.pieceFaults, [{ block: "problem_or_case-1", lines: [`One Reddit commenter wrote, "${F.TOP_COMMENT}"`] }]);
  assertEquals(textOf(c.sections, "problem_or_case-1"), body);
  const sender = withText(F.APPROVED, { "problem_or_case-1": `I build websites for local businesses. ${body}` });
  const d = reconcile(F.APPROVED, sender, [body], G1);
  assertEquals(d.pieceFaults, [{ block: "problem_or_case-1", lines: ["I build websites for local businesses."] }]);
  assertEquals(textOf(d.sections, "problem_or_case-1"), body);
  // the reader's fact replaced by the sender's trade: "like yours" names no reader, so the change is a sentence about the sender
  const replaced = withText(F.APPROVED, { "observation-2": "I build websites for businesses like yours." });
  const e = reconcile(F.APPROVED, replaced, ["I couldn't find a website for your business."], G1);
  assertEquals(e.pieceFaults, [{ block: "observation-2", lines: ["I build websites for businesses like yours."] }]);
  assertEquals(textOf(e.sections, "observation-2"), "I couldn't find a website for your business.");
  // the reader's fact replaced by a line about no one: the opening keeps its words
  const lost = withText(F.APPROVED, { "observation-2": "People look a business up before they call." });
  const e2 = reconcile(F.APPROVED, lost, ["I couldn't find a website for your business."], G1);
  assertEquals(e2.readerFirstKept, ["observation-2"]);
  assertEquals(textOf(e2.sections, "observation-2"), "I couldn't find a website for your business.");
  // the same fact said another way is a fair revision
  const reworded = withText(F.APPROVED, { "observation-2": "Your business has no website yet." });
  const f = reconcile(F.APPROVED, reworded, ["I couldn't find a website for your business."], G1);
  assertEquals([f.reverted, f.readerFirstKept, f.changed], [[], [], ["observation-2"]]);
});

// ---- what the desk reads

Deno.test("desk block: the reader as the user gave him, the format's two rules and the reviewer's own job, for the cold email only", () => {
  const block = deskRulesText(F.runCtx(F.RUN1), "copy_chief");
  const paragraphs = block.split("\n\n");
  assertEquals(paragraphs.length, 4);
  assertEquals(paragraphs[0], readerFactsText(readerFactsFor(F.runCtx(F.RUN1))));
  assertEquals(paragraphs[0].split("\n").slice(0, 3), ["THE READER, AS THE USER GAVE HIM (facts the user gave about the reader; they need no ledger row)", `Who he is: ${F.READER}`, `His situation: ${F.SITUATION}`]);
  assert(paragraphs[0].includes("A line that states one of these is supported. It is not an invented observation. It is not a weakening admission: rule 12 is about the product and its examples, never about the reader."));
  assert(paragraphs[0].includes("No note flags it, cuts it or rewrites it away, and no rewrite puts the sender in its place."));
  assert(paragraphs[0].includes("What stays unsupported is detail beyond these lines"));
  assert(paragraphs[1].startsWith("IN THIS PIECE LINE ONE IS ABOUT THE READER (the format's rule, Section 9). The first sentence of email one states the fact that puts him on the list, as the user gave it above."));
  assert(paragraphs[1].includes("The sender signs with his first name alone.") && paragraphs[1].includes("no note asks for a full name, a title, a company, or who the sender is and why he writes"));
  assert(paragraphs[2].startsWith("THIS PIECE QUOTES NO ONE (the format's rule, Section 9)."));
  assert(paragraphs[2].includes("What his market does or says is the sender's own plain sentence. That sentence needs no ledger tag when it holds no number, no name and no share of the market"));
  assert(paragraphs[3].startsWith("For this review: never list a sentence about the sender under what works or DO NOT TOUCH"));
  const own = { fact_check: "For this fact check: flag no line for stating the reader as the user gave him", tell_edit: "For this edit: the words that state the reader's state are a fact on file.", reviser: "For this revision: keep the line that states the reader as the user gave him, whatever a note says about it." } as const;
  for (const [role, start] of Object.entries(own)) {
    const p = deskRulesText(F.runCtx(F.RUN1), role as keyof typeof own).split("\n\n");
    assertEquals(p.slice(0, 3), paragraphs.slice(0, 3), role);
    assert(p[3].startsWith(start), p[3]);
  }
  // with nothing on file about the reader, line one is a fact of his trade or a question, never the sender
  const none = deskRulesText({ format: F.COLD, offer: { name: "X", setup: {} }, brief: null }, "copy_chief");
  assert(none.startsWith("IN THIS PIECE LINE ONE IS ABOUT THE READER") && none.includes("No fact about this reader is on file, so the first sentence of email one is a plain fact of the trade or the situation the offer is for, or one question he answers in a word."), none);
  // every other format's reviewers read no such block
  for (const spec of Object.values(FORMATS)) {
    assertEquals(readsDeskRules(spec), spec.id === "cold_email", spec.id);
    if (spec.id !== "cold_email") for (const role of ["fact_check", "copy_chief", "tell_edit", "reviser"] as const) assertEquals(deskRulesText(F.runCtx(F.RUN1, { format: spec }), role), "", spec.id);
  }
  // prompt text: plain words
  for (const role of ["fact_check", "copy_chief", "tell_edit", "reviser"] as const) assert(!/[—–#]|\p{Extended_Pictographic}/u.test(deskRulesText(F.runCtx(F.RUN1), role)), role);
});

Deno.test("desk block: the sentences the two gates count are quoted to the copy chief and the reviser, and the report's gates are plain sentences", () => {
  const chief = deskFaultsText(F.RUN2_FINAL, F.COLD, F.RUN2.claims, "copy_chief");
  assertEquals(chief, [
    "SENTENCES ABOUT THE SENDER IN THIS DRAFT (the machine check counts each one; each is a fault under the format's rule; none is a strength, and none goes under DO NOT TOUCH):",
    `  - "I'm Chris Walker of Superstar SEO."`,
    "",
    "LINES THAT QUOTE OR CITE A STRANGER IN THIS DRAFT (the machine check counts each one; each is a fault under the format's rule; none is a strength, and none goes under DO NOT TOUCH):",
    `  - "A Reddit thread's top comment was "${F.TOP_COMMENT}""`,
    `  - ""${F.OWN_COMMENT}""`,
    "",
    "A SIGN-OFF LONGER THAN THE SENDER'S FIRST NAME IN THIS DRAFT (the machine check counts each word beyond it; the sign-off is his first name alone, with his company only when the user's instructions ask for it; it is no strength, and it goes under no DO NOT TOUCH):",
    `  - "Chris Walker"`,
  ].join("\n"));
  const reviser = deskFaultsText(F.RUN2_FINAL, F.COLD, F.RUN2.claims, "reviser");
  assert(reviser.includes(`cut it, or say it as what the reader gets, done for his own business, and keep the reader's fact in line one`) && !reviser.includes(`"you" or "your"`) && reviser.includes("say its point as the sender's own plain sentence with no quotation marks, no source and no tag, or cut it"), reviser);
  assertEquals(deskFaultsText(F.APPROVED, F.COLD, F.RUN1.claims, "copy_chief"), "");
  assertEquals(deskFaultsText(F.RUN2_FINAL, FORMATS.email_single, F.RUN2.claims, "copy_chief"), "");
  // the copy chief of run 1 and run 2 read the gate's id in the report and quoted it back; the user then read it
  const gates = evaluateGates(F.RUN2_FINAL, F.COLD, { claims: F.RUN2.claims }).failures;
  const desk = deskMechanical({ hard_fail_reasons: ["tier0:em_dash x1", ...gates.map((g) => `gate:${g}`)], format_gate_failures: gates });
  assertEquals(desk, {
    hard_fail_reasons: ["tier0:em_dash x1", "A sentence before the sign-off introduces or describes the sender, or line one is about him and not the reader", "A line quotes or cites a stranger (a forum, a thread, a commenter, a reviewer, an unnamed owner or customer)", "The sign-off says more than the sender's first name (a last name, an initial, a title, or a company the user did not ask for)"],
    format_gate_failures: ["A sentence before the sign-off introduces or describes the sender, or line one is about him and not the reader", "A line quotes or cites a stranger (a forum, a thread, a commenter, a reviewer, an unnamed owner or customer)", "The sign-off says more than the sender's first name (a last name, an initial, a title, or a company the user did not ask for)"],
  });
  assertEquals(deskMechanical(null), null);
  assertEquals(deskMechanical({ hard_fail_reasons: ["gate:cold_email.words<=100 (actual 126)"], format_gate_failures: ["cold_email.words<=100 (actual 126)"] })?.format_gate_failures, ["Email one runs 126 words; a cold email works at 100 or fewer"]);
});

Deno.test("the facts a cold email writer reads: no stranger's line with a tag to quote it by, and the sender's row is never his introduction", () => {
  const cold = factsText(F.RUN2.claims, F.COLD, EX2);
  assert(!cold.includes("Market verbatim") && !cold.includes(F.R2.top) && !cold.includes(F.R2.own) && !cold.includes(F.R2.search), cold);
  assert(cold.includes(`- [[L:${F.R2.speaker}]] Chris M. Walker, CEO & Founder Superstar SEO, signs the copy (the user's own words; about the sender: his name, title and company are not used before the sign-off, which carries his first name alone; anything else in this line is said only inside a sentence about what the reader gets, never as a sentence about him)`), cold);
  for (const id of [F.R2.product, F.R2.yearly, F.R2.day, F.R2.price]) assert(cold.includes(`[[L:${id}]]`), id);
  // what the writer of run 2 read under a heading that calls every line usable with its tag
  const other = factsText(F.RUN2.claims, FORMATS.email_single, EX2);
  assert(other.includes(`- [[L:${F.R2.top}]] Market verbatim (forum, Reddit commenter in r/smallbusinessowner`) && other.includes(`- [[L:${F.R2.speaker}]] Chris M. Walker, CEO & Founder Superstar SEO, signs the copy (the user's own words)\n`), other);
  // the list every other format reads is the list as it was
  assertEquals(other, factsText(F.RUN2.claims, null, EX2));
  assertEquals(factsText(F.RUN2.claims, FORMATS.sales_letter), factsText(F.RUN2.claims));
  assertEquals(factsText(F.RUN1.claims, FORMATS.email_sequence, EX1), factsText(F.RUN1.claims, null, EX1));
  const run1 = factsText(F.RUN1.claims, F.COLD, EX1);
  assert(run1.includes(`[[L:${F.R1.speaker}]] From Chris M. Walker, CEO & Founder Superstar SEO. (the user's own words; about the sender:`), run1);
});
