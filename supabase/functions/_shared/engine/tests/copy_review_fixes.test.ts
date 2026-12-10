/**
 * The cold email track's review, fixed (docs/04 Section 9, the owner's rule of 2026-12-10). A line that states the
 * reader with the sender in it is no weakening admission, and the seller's own lack still is one. The sender's trade
 * with "like yours" added is still about him. A line one that names the reader's business by name is about the reader.
 * The sender's credentials, his company and his own introductions count wherever they stand before the sign-off, and
 * the sign-off is his first name. Tell 14 holds outside the cold email, every format's gates read as plain sentences,
 * and a plain fact of the market is no stranger's line.
 */
import { assert, assertEquals } from "@std/assert";
import { admissionsIn, keepsReaderState } from "../draft/admissions.ts";
import { factsText, whoAndWhatText } from "../draft/brief_text.ts";
import { deskFaultsText, deskRulesText, exemptTermsFor } from "../draft/reader_facts.ts";
import { noteProblems, plainNote, postProcessFactual, reconcileRevision, type PieceGuards } from "../draft/review.ts";
import { applyEdits, editableUnits, type PieceEdit } from "../draft/tell_edit.ts";
import { READER_FIRST_EDIT } from "../prompts/tell_edit.v19.ts";
import { explainGate } from "../steps/draft.ts";
import { FORMATS } from "../formats/index.ts";
import type { Section } from "../schemas/draft.ts";
import type { EditorialVerdict, FactualOutput, RevisionOutput } from "../schemas/review.ts";
import { analyzeDraft, analyzeText, describesSender, evaluateGates, fixFor, introducesSender, parseGate, plainGate, plainReason, senderFirst, senderFirstLines, senderLinesOf, signoffExtraLines, signoffExtras, signoffLike, strangerLinesOf, strangerQuoteLines } from "../tells.ts";
import * as F from "./copy_fixtures.ts";

const EX1 = exemptTermsFor(F.runCtx(F.RUN1));
const EX2 = exemptTermsFor(F.runCtx(F.RUN2));
const G1: PieceGuards = { spec: F.COLD, claims: F.RUN1.claims, exemptTerms: EX1 };
const SENDER_GATE = "cold_email.sender_first==0";
const SIGNOFF_GATE = "cold_email.signoff_extra==0";

const withText = (base: Section[], text: Record<string, string>): Section[] => base.map((s) => ({ ...s, blocks: s.blocks.map((b) => (b.id in text ? { ...b, text: text[b.id] } : b)) }));
const textOf = (s: Section[], id: string) => s.flatMap((x) => x.blocks).find((b) => b.id === id)?.text;
/** The approved email with its line one, or any other block, said another way. */
const approvedWith = (text: Record<string, string>) => withText(F.APPROVED, text);
const failed = (sections: Section[], exemptTerms?: string[]) => evaluateGates(sections, F.COLD, { claims: F.RUN1.claims, exemptTerms }).failures.map((f) => f.replace(/\s*\(actual.*$/, ""));
function revision(before: Section[], after: Section[]): RevisionOutput {
  const changes = before.flatMap((s) => s.blocks).filter((b) => textOf(after, b.id) !== b.text).map((b) => ({ block_id: b.id, before: b.text, after: textOf(after, b.id) ?? "", reason: "note", source: "editorial" as const }));
  return { sections: after, changes, untouched_confirmed: [] };
}

/** A cold email to one prospect business the user named in the purpose, with the offer's reader and speaker. */
const BAKERY = F.runCtx(F.RUN1, {
  generation: { id: "g", workspace_id: "w", options: { purpose: "Cold email to Dana at Rise Bakery. She posted last week that her shop is hiring a second baker." } } as never,
  offer: { id: "o", name: "Bakery Sites", audience: "Owner of a busy bakery", setup: { reader: "Owner of a busy bakery", speaker_name: "Chris M. Walker", speaker_role: "CEO & Founder Superstar SEO" } } as never,
  brief: null,
});
const EXB = exemptTermsFor(BAKERY);

// ---- weakening admissions: the reader's state with the seller in the sentence, and the seller's own lack

Deno.test("admissions: a line that states the reader is no admission when the sender is in the sentence, and the seller's own lack still is", () => {
  for (const line of ["Your shop has no website, and my team fixes that in 24 hours.", "We found no website for your business.", "My search turned up no website for your business.", "With no website, customers can't find you, so my team builds yours in 24 hours."]) {
    const r = analyzeDraft(approvedWith({ "observation-2": line }), F.COLD, { exemptTerms: EX2, claims: F.RUN2.claims });
    assertEquals(r.flags.filter((f) => f.tell === "weakening_admission"), [], line);
    assertEquals(r.owner_tells, 0, line);
    assert(keepsReaderState(line, EX2), line);
    assertEquals(admissionsIn(line, EX2), [], line);
  }
  // the seller's own lack, said with "I", "we", his studio or his company, is still rule 12's admission
  const own: [string, string[]][] = [
    ["We have no website yet.", EX2],
    ["We're new, with no website yet.", EX2],
    ["I have no website yet myself, but I'll build yours in 24 hours.", EX2],
    ["The studio has no website yet, but yours goes live in 24 hours.", EX2],
    ["Superstar SEO is new, with no website yet.", EX1],
    // run 2's offer is not named for the company, so the sender's names on file say who the seller is
    ["Superstar SEO is new, with no website yet.", EX2],
    ["Superstar SEO has no website yet.", EX2],
  ];
  for (const [line, ex] of own) {
    assertEquals(analyzeText(line, { format: F.COLD, exemptTerms: ex }).flags.map((f) => f.tell), ["weakening_admission"], line);
    assert(!keepsReaderState(line, ex), line);
  }
  // a line that says the seller's site is not live matches no admission phrase, and it states no reader either
  assertEquals(admissionsIn("Our site isn't live yet, but your shop deserves one.", EX2), []);
  assert(!keepsReaderState("Our site isn't live yet, but your shop deserves one.", EX2));
  // the approved email stays clean for both offers
  for (const ex of [EX1, EX2]) assertEquals(analyzeDraft(F.APPROVED, F.COLD, { exemptTerms: ex }).owner_tells, 0);
});

// ---- the sender gate

const LIKE_YOURS = [
  "I build websites for local businesses like yours.",
  "I help local businesses like yours get found online.",
  "I've built websites for businesses like yours for ten years.",
  "I specialize in websites for local businesses like yours.",
  "I work with local business owners like you.",
];

Deno.test("sender gate: the sender's trade with \"like yours\" added is still about him, in line one and in the body", () => {
  for (const line of LIKE_YOURS) {
    assert(senderFirst(line), line);
    assertEquals(senderLinesOf(line), [line], line);
    assertEquals(failed(approvedWith({ "observation-2": line })), [SENDER_GATE], line);
    assertEquals(failed(approvedWith({ "problem_or_case-1": line })), [SENDER_GATE], line);
  }
  // run 1's final with "like yours" added to its line one still fails
  const final = withText(F.RUN1_FINAL, { "observation-2": `I build websites for local businesses like yours [[L:${F.R1.local}]].` });
  assertEquals(failed(final, EX1), [SENDER_GATE]);
  // "like" as a verb, and the sender's work done for this reader, are not his trade
  for (const line of ["I'd like you to see what it looks like.", "I'll build yours in 24 hours for $399.", "It looks like you have no website.", "My team designs your website and puts it live within 24 hours."]) {
    assertEquals(senderLinesOf(line, EX1), [], line);
    assertEquals(failed(approvedWith({ "problem_or_case-1": line }), EX1), [], line);
  }
  assertEquals(failed(F.APPROVED, EX1), []);
  assertEquals(failed(F.APPROVED, EX2), []);
});

Deno.test("sender gate: a line one that names the reader's business is about him; a line about the sender with no reader still fails", () => {
  // the names the user gave in the purpose, and "the" with a word he used of the reader
  for (const line of ["I couldn't find a website for Rise Bakery.", "I saw Rise Bakery is hiring a second baker.", "I found no website for the bakery.", "I couldn't find a website for your business."]) {
    assert(!senderFirst(line, EXB), line);
    assertEquals(failed(approvedWith({ "observation-2": line }), EXB), [], line);
  }
  // a class of businesses is no reader, and a sentence about the sender alone is no reader either
  for (const line of ["I'll keep this short.", "I'll keep this short for busy business owners.", "I'll keep this short for the bakery owners."]) {
    assert(senderFirst(line, EXB), line);
    assertEquals(failed(approvedWith({ "observation-2": line }), EXB), [SENDER_GATE], line);
  }
  // without the names on file, the business named is no reader: the gate reads as it did
  assert(senderFirst("I couldn't find a website for Rise Bakery."));
  // the writer reads the same test in the spec
  assert(FORMATS.cold_email.sections.find((s) => s.id === "observation")!.must.includes(`when the sender is the subject of that sentence, it names the reader as "you" or "your", or names his business as the user gave it`));
});

Deno.test("sender gate: credentials, his company, his own introductions and a clause on \"we\" are counted before the sign-off", () => {
  const counted = [
    "We're Superstar SEO, and we build sites for local shops in a day.",
    "I've built over 400 sites for local businesses.",
    "Our agency has built over 400 sites for shops like yours.",
    "Plumbers lose calls at night, and we answer the phone for them.",
    "Chris Walker, founder of Superstar SEO, here.",
    "Chris here again.",
    "Chris from Superstar SEO, writing to you about your website.",
  ];
  for (const line of counted) {
    assert(introducesSender(line) || describesSender(line), line);
    assertEquals(senderLinesOf(line, EX1).length, 1, line);
    assertEquals(failed(approvedWith({ "problem_or_case-1": line }), EX1), [SENDER_GATE], line);
  }
  // the company named anywhere before the sign-off, or as the subject of line one, with the sender's names on file
  for (const line of ["Superstar SEO has built sites for 400 local shops.", "Your site comes from Superstar SEO, live within 24 hours."]) {
    assertEquals(senderLinesOf(line, EX2).length, 1, line);
    assertEquals(failed(approvedWith({ "problem_or_case-1": line }), EX2), [SENDER_GATE], line);
  }
  assert(senderFirst("Superstar SEO builds websites for local businesses.", EX2));
  // not the sender: a fact of the market, a plan for the reader's yes, a sentence about the email, his work for this reader
  for (const line of ["People from Tulsa search online first.", "Reply yes, and we start Monday.", "I've kept this short.", "My team designs your website and puts it live within 24 hours.", "I couldn't find a website for your business."]) {
    assert(!describesSender(line) && !introducesSender(line), line);
  }
  assertEquals(failed(approvedWith({ "question-1": "Reply yes, and we start Monday." }), EX1), []);
  // the run 2 drafts read as before: version 1 opens on the reader, the rest on the sender
  assertEquals(F.RUN2_VERSIONS.map((d) => failed(d, EX2).includes(SENDER_GATE)), [false, true, true, true, true]);
});

Deno.test("sender gate: a name of his that is also a word counts as his name, unless the sentence opens on it as the word", () => {
  const ctx = F.runCtx(F.RUN1, { offer: { id: "o", name: "Acme Sites", audience: "Owner of a local shop", setup: { reader: "Owner of a local shop", speaker_name: "Hope Best", speaker_role: "Founder of Acme" } } as never, brief: null });
  const ex = exemptTermsFor(ctx);
  assert(["senderfirst:Hope", "sendername:Best", "sendername:Acme"].every((t) => ex.includes(t)), JSON.stringify(ex));
  // the word: "Best of all" from a sender named Best, "Hope you're well" from one named Hope
  for (const line of ["Best of all, your shop is found the day it goes live.", "Hope you're well."]) {
    assertEquals(senderLinesOf(line, ex), [], line);
    assert(!senderFirst(line, ex), line);
  }
  assertEquals(failed(approvedWith({ "observation-2": "Best of all, your shop is found the day it goes live.", "signoff-1": "Hope" }), ex), []);
  // the name: his company or his surname opening a sentence, or standing anywhere in one
  for (const line of ["Acme builds sites for local shops.", "Best builds sites for local shops.", "Your site comes from Acme."]) {
    assertEquals(senderLinesOf(line, ex).length, 1, line);
    assertEquals(failed(approvedWith({ "problem_or_case-1": line, "signoff-1": "Hope" }), ex), [SENDER_GATE], line);
  }
  assert(senderFirst("Acme builds sites for local shops.", ex));
});

Deno.test("sender gate: the step reads the offer's names, and the writer's retry note quotes what it counted", () => {
  const draft = approvedWith({ "problem_or_case-1": "Superstar SEO has built sites for 400 local shops." });
  assertEquals(senderFirstLines(draft, F.COLD), [], "without the names on file the company is no name");
  assertEquals(senderFirstLines(draft, F.COLD, EX1), ["Superstar SEO has built sites for 400 local shops."]);
  const note = explainGate("cold_email.sender_first==0 (actual 1)", { sections: draft, spec: F.COLD, claims: F.RUN1.claims, exemptTerms: EX1 });
  assert(note.includes(`In your draft: "Superstar SEO has built sites for 400 local shops."`), note);
  assert(note.includes(`the sender's trade with "like yours" added is still the sender's trade`), note);
  assert(!/"you" or "your"/.test(note), note);
  // the desk block the copy chief and the reviser read quotes it too
  assert(deskFaultsText(draft, F.COLD, F.RUN1.claims, "copy_chief", EX1).includes(`  - "Superstar SEO has built sites for 400 local shops."`));
});

// ---- the sign-off

Deno.test("sign-off: the gate counts the words beyond the sender's first name, and the user's instructions may add his company", () => {
  assertEquals(signoffExtras("Chris"), []);
  assertEquals(signoffExtras("Thanks,\nChris"), []);
  assertEquals(signoffExtras("Best, Chris"), []);
  assertEquals(signoffExtras("Chris Walker"), ["Walker"]);
  assertEquals(signoffExtras("Chris M. Walker"), ["M", "Walker"]);
  assertEquals(signoffExtras("Chris Walker, Superstar SEO", EX1), ["Walker", "Superstar", "SEO"]);
  assert(signoffLike("Thanks, Chris", EX1) && signoffLike("Chris Walker") && !signoffLike("Your shop has no website.") && !signoffLike("Chris who?", EX1));
  assert(FORMATS.cold_email.hard_gates.includes(SIGNOFF_GATE));
  for (const name of ["Chris Walker", "Chris M. Walker", "Chris, Superstar SEO"]) {
    const signed = approvedWith({ "signoff-1": name });
    assertEquals(failed(signed, EX1), [SIGNOFF_GATE], name);
    assertEquals(signoffExtraLines(signed, F.COLD, EX1), [name]);
  }
  assertEquals(failed(approvedWith({ "signoff-1": "Thanks, Chris" }), EX1), []);
  // the user asked the sign-off to carry the company: it may
  const asked = exemptTermsFor(F.runCtx(F.RUN1, { generation: { id: "g", workspace_id: "w", options: { instructions: "Sign it with my first name and the company name." } } as never }));
  assert(asked.includes("signoff:Superstar SEO"), asked.join(", "));
  assertEquals(failed(approvedWith({ "signoff-1": "Chris, Superstar SEO" }), asked), []);
  assertEquals(failed(approvedWith({ "signoff-1": "Chris Walker" }), asked), [SIGNOFF_GATE]);
  // the user and the writer read it plainly
  assertEquals(plainGate("cold_email.signoff_extra==0 (actual 1)"), "The sign-off says more than your first name; a cold email is signed with your first name alone.");
  const note = explainGate("cold_email.signoff_extra==0 (actual 1)", { sections: approvedWith({ "signoff-1": "Chris Walker" }), spec: F.COLD, exemptTerms: EX1 });
  assert(note.includes(`In your draft: "Chris Walker".`) && note.includes("Sign with the sender's first name alone"), note);
});

const note = (quote: string, todo: string, fails = "The sign-off is the sender's first name."): EditorialVerdict["secondary_notes"][number] => ({ quote, fails, do: todo });
const verdictWith = (notes: EditorialVerdict["secondary_notes"]): EditorialVerdict => ({ ...F.RUN1_EDITORIAL_3, one_thing: null, secondary_notes: notes });

Deno.test("sign-off: a copy chief's note that signs with more than the first name is named, however it is worded", () => {
  const faults = (n: EditorialVerdict["secondary_notes"][number]) => noteProblems(verdictWith([n]), G1);
  for (const n of [note("Chris", `Sign with the name he will check. Example: "Chris Walker"`), note("Chris", "Sign as Chris Walker, Superstar SEO."), note("Chris", `Example: "Chris Walker, Superstar SEO"`), note("Chris", "Keep it short.", `A bare "Chris" reads like a friend; "Chris Walker" tells him which Chris.`)]) {
    const f = faults(n);
    assertEquals(f.length, 1, n.do);
    assert(f[0].startsWith("A note signs the email with more than the sender's first name"), f[0]);
  }
  // a note that keeps the first name, or quotes the reader's question, is no fault
  for (const n of [note("Chris Walker", `Sign with the first name alone. Example: "Chris"`), note("Chris", "Sign with his first name alone."), note("Chris", "Keep it.", `A bare "Chris" leaves him asking "Chris who?" only if the from line is empty.`), note("Chris", `Replace "Chris" with "Thanks, Chris".`)]) {
    assertEquals(faults(n), [], n.do);
  }
  // run 2's stored note still reads as the request for the full name it was
  assert(noteProblems(F.RUN2_EDITORIAL_1, { spec: F.COLD, claims: F.RUN2.claims, exemptTerms: EX2 }).some((p) => p.startsWith(`A direction asks for the sender's full name, a title, his company, or who he is and why he writes (on "Chris")`)));
});

Deno.test("sign-off: a revision or an edit never makes it longer, and the fact check's compliance rewrite stays the user's call", () => {
  const quotes = ["Chris"];
  const longer = approvedWith({ "signoff-1": "Chris Walker" });
  const r = reconcileRevision(F.APPROVED, revision(F.APPROVED, longer), quotes, [], undefined, G1);
  assertEquals(r.signoffKept, [{ block: "signoff-1", text: "Chris Walker" }]);
  assertEquals(textOf(r.sections, "signoff-1"), "Chris");
  assert(r.reverted.includes("signoff-1"));
  // the other way is a fix, and it is taken
  const back = reconcileRevision(longer, revision(longer, F.APPROVED), ["Chris Walker"], [], undefined, G1);
  assertEquals([back.signoffKept, back.changed], [[], ["signoff-1"]]);
  // with no guards, or in another format, the revision is taken as it was
  assertEquals(reconcileRevision(F.APPROVED, revision(F.APPROVED, longer), quotes, [], undefined, {}).signoffKept, []);
  // the tell edit adds no name to it either
  const piece: PieceEdit = { exemptTerms: EX1, spec: F.COLD, lineOneRef: "observation-2" };
  const units = editableUnits(F.draftOf(F.APPROVED), F.COLD);
  const named = applyEdits(units, [{ ref: "signoff-1", before: "Chris", after: "Chris Walker", tell: "sign-off" }], "email", undefined, undefined, piece);
  assertEquals(named.applied.length, 0, "a name the text did not have is refused as before");
  const e = applyEdits(units, [{ ref: "signoff-1", before: "Chris", after: "Chris, founder", tell: "sign-off" }], "email", undefined, undefined, piece);
  assertEquals(e.applied.length, 0);
  assert((e.rejected[0] as { reason?: string }).reason?.startsWith("the sign-off is the sender's first name alone"));
  assertEquals(applyEdits(units, [{ ref: "signoff-1", before: "Chris", after: "Chris, founder", tell: "sign-off" }], "email", undefined, undefined, {}).applied.length, 1, "with no piece guards the edit lands as before");
  // the fact check's note on the sign-off (a postal address and an opt-out, the user's call) is kept with its rewrite
  const out: FactualOutput = { flags: [F.SIGNOFF_FLAG], consistency_check: { ok: true, mismatches: [] }, needs_source: [] };
  const pp = postProcessFactual(out, F.RUN1.claims, EX1, F.COLD);
  assertEquals(pp.output.flags, [F.SIGNOFF_FLAG]);
  assertEquals(pp.violations, []);
});

// ---- tell 14 outside the cold email

Deno.test("tell 14: the reader's own words switch it off only in a piece that opens on the reader", () => {
  const offer = { id: "o", name: "Rate Card", audience: "Agency owners who pay freelancers by the hour", setup: { reader: "Agency owners who pay freelancers by the hour" } };
  const brief = { ...F.RUN1_BRIEF, audience: { ...F.RUN1_BRIEF.audience, who: "Agency owners who pay freelancers by the hour", situation: null } };
  const opening = (spec: typeof F.COLD) => {
    const ctx = F.runCtx(F.RUN1, { offer: offer as never, brief: brief as never, format: spec });
    const sections = spec.id === "cold_email" ? approvedWith({ "observation-2": "You pay freelancers by the hour." }) : [F.sec("hook", null, [F.blk("hook-1", "paragraph", "You pay freelancers by the hour.")]), F.sec("body", null, [F.blk("body-1", "paragraph", "Here is a rate card that does the math for you.")])];
    return analyzeDraft(sections, spec, { exemptTerms: exemptTermsFor(ctx) }).flags.filter((f) => f.tell === "reader_scene_opener").length;
  };
  // every other format reads tell 14 as it always has, the user's audience words or not
  assertEquals(opening(FORMATS.email_single), 1);
  // the cold email reads the reader as the user described him as the fact that puts him on the list (a judgement
  // pinned here: a reader the user defined by a habit is still his description, so the line is not his history)
  assertEquals(opening(FORMATS.cold_email), 0);
  // and a habit in words the user did not use is still tell 14 there
  const ctx = F.runCtx(F.RUN1, { offer: offer as never, brief: brief as never });
  const hired = analyzeDraft(approvedWith({ "observation-2": "You've hired freelancers by the hour for years." }), F.COLD, { exemptTerms: exemptTermsFor(ctx) });
  assertEquals(hired.flags.filter((f) => f.tell === "reader_scene_opener").length, 1);
});

// ---- every format's gates, plainly

Deno.test("plain gates: every hard gate of every format reads as a plain sentence, with no id, operator or block name", () => {
  let n = 0;
  for (const spec of Object.values(FORMATS)) {
    for (const g of spec.hard_gates) {
      const metric = parseGate(g)?.metric ?? "";
      for (const said of [plainGate(`${g} (actual 999)`), plainGate(`${g} (actual 0.01)`), plainReason(`gate:${g} (actual 999)`)]) {
        assert(!/`|<=|>=|==|\bblocks?\b|\bsections?\b|\(actual/.test(said), `${spec.id} ${g}: ${said}`);
        assert(!said.includes(metric) || !metric.includes("_"), `${spec.id} ${g}: ${said}`);
        assert(plainNote(said) !== null, `${spec.id} ${g}: ${said}`);
        assert(/^[A-Z].*[.!?]$/.test(said), `${spec.id} ${g}: ${said}`);
      }
      n++;
    }
  }
  assert(n > 40, `${n} gates read`);
});

// ---- the stranger gate

Deno.test("stranger gate: a plain fact of the market passes, and a line credited to a platform or its crowd fails", () => {
  for (const line of ["A customer says yes faster to a shop with photos.", "A driver says no to a garage with no reviews.", "A new client said yes within a day.", "People search Google before they call.", "Customers check Yelp first.", "Your reviews on Yelp say you're fast.", "Customers read Google reviews before they call."]) {
    assertEquals(strangerLinesOf(line, F.RUN2.claims), [], line);
  }
  for (const line of ["Someone on Facebook wrote that they never call a shop without a site.", "Trustpilot is full of people saying they won't call a shop with no site.", "Local owners on Nextdoor say the same thing.", "Business owners online keep saying the same thing: no site, no calls.", "On Yelp, people say they skip a shop with no site.", "Owners on Trustpilot say people won't call a shop without a site.", "On Facebook, owners keep saying the same thing.", "One owner wrote that a site paid for itself."]) {
    assertEquals(strangerLinesOf(line, F.RUN2.claims).length, 1, line);
  }
  // every saved version of run 2 still fails it, and the approved email passes
  for (const d of F.RUN2_VERSIONS) assert(strangerQuoteLines(d, F.COLD, F.RUN2.claims).length > 0);
  assertEquals(strangerQuoteLines(F.APPROVED, F.COLD, F.RUN2.claims), []);
});

// ---- what the writer and the desk read

Deno.test("writer: the purpose may hold the fact that puts the reader on the list, and only detail beyond what the user gave is barred", () => {
  const input = (purpose: string | null, offer = BAKERY.offer, brief = BAKERY.brief) => ({ brief, offer: offer as never, dossier: null, options: purpose ? { purpose } : {}, awareness: "problem_aware" as never, segment: null, spec: F.COLD });
  const withPurpose = whoAndWhatText(input("Cold email to Dana at Rise Bakery. She posted last week that her shop is hiring a second baker."));
  assert(withPurpose.includes("(the Reader line and the situation line above, or a fact about him in what the user asked this piece to do, below)"), withPurpose);
  assert(withPurpose.includes("Add nothing beyond what the user gave: no post, page, number, date, place you looked or thing you noticed that these lines do not hold."), withPurpose);
  assert(!withPurpose.includes("Add nothing to it"), withPurpose);
  const plain = whoAndWhatText(input(null));
  assert(plain.includes("(the Reader line and the situation line above)") && !plain.includes("what the user asked this piece to do"), plain);
  // no reader on file: a fact the purpose names is still the way in
  const bare = { id: "o", name: "Sites", audience: null, setup: {} };
  const none = whoAndWhatText(input("Cold email to Dana at Rise Bakery, which is hiring a second baker.", bare as never, null));
  assert(none.includes("Unless what the user asked this piece to do, below, names a fact about him, line one is a plain fact of the trade"), none);
  assert(whoAndWhatText(input(null, bare as never, null)).includes("No fact about this reader is on file: line one is a plain fact of the trade"));
  // the speaker's row is never his introduction, and his name and company stay out of the body
  const facts = factsText(F.RUN1.claims, F.COLD, EX1);
  assert(facts.includes("about the sender: his name, title and company are not used before the sign-off, which carries his first name alone"), facts);
});

Deno.test("desk: a rewritten opening may be what the sender found when he looked, never his story, count or trade, and no fix holds another trade's sentence", () => {
  const rules = deskRulesText(F.runCtx(F.RUN1), "reviser");
  assert(rules.includes("The sender may say the reader's fact as what he found when he looked for the reader's business, in that one sentence; the opening is never the sender's own story, count or trade."), rules);
  assert(!rules.includes("never the speaker's own fact in the first person"), rules);
  assert(READER_FIRST_EDIT.includes("the opening is never rewritten as the sender's own story, count or trade") && !READER_FIRST_EDIT.includes("the speaker's own fact in the first person"));
  for (const tell of ["reader_scene_opener", "closing_verdict", "slogan_rehook", "talking_tool"]) {
    const fix = fixFor(tell, F.COLD);
    assert(fix.length > 0 && !/Example \(|water heater|deductions|dashboard/.test(fix), `${tell}: ${fix}`);
  }
  // the line-one bar is the reader's past or a loss, never the fact that puts him on the list
  const one = FORMATS.cold_email.sections.find((s) => s.id === "observation")!;
  assert(one.must_not.includes("the reader's own past or habit told to him as a fact, or a loss he is told he has had (Section 7.1, tell 14)"));
  assert(!one.must_not.some((m) => /\bpain\b/.test(m)));
  const body = FORMATS.cold_email.sections.find((s) => s.id === "problem_or_case")!;
  assert(!body.job.includes("businesses like the reader's") && body.job.includes(`"like yours"`), body.job);
});
