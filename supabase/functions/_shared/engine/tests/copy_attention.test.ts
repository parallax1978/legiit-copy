/**
 * What the user reads when a cold email ships (docs/04 Section 9, the owner's ruling of 2026-12-10): the attention
 * list in plain sentences, on the saved outputs of both runs. No line carries a gate letter or id, a rule or section
 * number, or the desk's names for its own papers; the copy chief's note is never printed, cleaned or not; a note that
 * only repeats a machine check is left to the check, which speaks from the report of the copy that ships.
 */
import { assert, assertEquals } from "@std/assert";
import { editorialFlags, factualFlags, plainNote, userAttention } from "../draft/review.ts";
import { mechanicalStep } from "../steps/mechanical.ts";
import { shipStep } from "../steps/ship.ts";
import { MechanicalReport, ShipOutput, type EditorialVerdict } from "../schemas/review.ts";
import type { Section } from "../schemas/draft.ts";
import type { StepContext } from "../steps/types.ts";
import { plainReason, plainTell } from "../tells.ts";
import * as F from "./copy_fixtures.ts";

/** The desk's wording, as the owner met it in the stored lists. Written here on its own, not taken from the code under test. */
const DESK = /cold_email\.|\b[a-z]+_[a-z_]+\b|<=|>=|==|\bGate [A-D]\b|\b(?:rules?|sections?|tests?) \d|§|\bmechanical report\b|\bhard[- ]fail|\bformat (?:hard )?gate\b|\bmemo\b|\bledger\b|\bdo not touch\b|\bV\d+\b|\[\[|\btier \d|\bweight \d|\breadback\b|\bfollowup-\d/i;
const plainLines = (lines: string[], where: string) => {
  for (const l of lines) assert(!DESK.test(l), `${where}: the desk's wording reached the user: ${l}`);
};

type Pending = { source: string; kind?: string | null; severity: string; quote: string | null; issue: string | null };
const pendingOf = (flags: { source: string; kind: string; severity: string; quote: string | null; issue: string }[]): Pending[] => flags.map((f) => ({ source: f.source, kind: f.kind, severity: f.severity, quote: f.quote, issue: f.issue }));
const NO_FACTS = { flags: [], consistency_check: { ok: true, mismatches: [] }, needs_source: [] };

/** A database that answers the ship step's two reads: the pending flags of the draft, and no open question. */
const dbWith = (pending: Pending[]) =>
  ({
    from: (table: string) => {
      const result = { data: table === "draft_flags" ? pending : [] };
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is"]) chain[m] = () => chain;
      chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok);
      return chain;
    },
  }) as unknown as StepContext["db"];

/** The machine check of today on a saved draft: its stored report and the flags it writes. */
async function checked(run: Parameters<typeof F.runCtx>[0], sections: Section[]) {
  const res = await mechanicalStep(F.runCtx(run, { latestDraft: F.draftRow(sections) }));
  return { report: MechanicalReport.parse(res.output), flags: pendingOf((res.effects?.flags ?? []) as never), summary: res.summary };
}

async function ship(run: Parameters<typeof F.runCtx>[0], sections: Section[], version: number, outputs: Record<string, unknown>, pending: Pending[]) {
  const res = await shipStep(F.runCtx(run, { latestDraft: F.draftRow(sections, version, "revise"), stepOutputs: outputs, finalPass: true, db: dbWith(pending) }));
  return { out: ShipOutput.parse(res.output), summary: res.summary };
}

Deno.test("attention, run 1 as stored: the link check is one plain sentence and the copy chief's note on it is gone", async () => {
  // what the owner read: a gate id, and the copy chief's note for the reviser
  assertEquals(F.RUN1_ATTENTION_STORED.length, 2);
  for (const l of F.RUN1_ATTENTION_STORED) assert(DESK.test(l), l);
  const { out, summary } = await ship(F.RUN1, F.RUN1_FINAL, 6, { editorial: F.RUN1_EDITORIAL_3, factual: { ...NO_FACTS, flags: [F.SIGNOFF_FLAG] }, mechanical: F.RUN1_MECHANICAL_STORED }, F.RUN1_PENDING_STORED);
  // the same stored rows today: the flag written in the old wording is said plainly, and the note that only repeated it is left out
  assertEquals(out.user_attention, ["Fix first (format check): Email one has a link in it; a cold email's first message carries none."]);
  assertEquals(summary, "Done. 1 thing to look at.");
  plainLines(out.user_attention, "run 1 as stored");
});

Deno.test("attention, run 2 as stored: the final report fails nothing, so the copy chief's note on the word count is not shown", async () => {
  assertEquals(F.RUN2_ATTENTION_STORED.length, 1);
  assert(DESK.test(F.RUN2_ATTENTION_STORED[0]));
  assertEquals(F.RUN2_MECHANICAL_STORED.hard_fail, false);
  const { out, summary } = await ship(F.RUN2, F.RUN2_FINAL, 5, { editorial: F.RUN2_EDITORIAL_3, factual: NO_FACTS, mechanical: F.RUN2_MECHANICAL_STORED }, F.RUN2_PENDING_STORED);
  // the two pending flags are the fact check's, medium and low: the user's call in the Flags tab, never a blocker here
  assertEquals(out.user_attention, []);
  assertEquals(summary, "Done. Nothing needs your attention.");
});

Deno.test("attention, both rejected finals under today's checks: each failed gate is a plain sentence with the line it is about", async () => {
  const one = await checked(F.RUN1, F.RUN1_FINAL);
  assert(one.report.hard_fail);
  // the stored report keeps the machine form for the code that reads it
  assertEquals(one.report.format_gate_failures, ["cold_email.sender_first==0 (actual 1, 0)"]);
  assertEquals(one.report.hard_fail_reasons, ["gate:cold_email.sender_first==0 (actual 1, 0)"]);
  assertEquals(one.flags, [{ source: "mechanical", kind: "format_gate", severity: "high", quote: "I'm Chris, and I build websites for local businesses.", issue: "The email introduces you before it says anything about the reader." }]);
  const shipped1 = await ship(F.RUN1, F.RUN1_FINAL, 6, { editorial: F.RUN1_EDITORIAL_3, factual: NO_FACTS, mechanical: one.report }, one.flags);
  assertEquals(shipped1.out.user_attention, [`Fix first (format check): The email introduces you before it says anything about the reader. (line: "I'm Chris, and I build websites for local businesses.")`]);

  const two = await checked(F.RUN2, F.RUN2_FINAL);
  assertEquals(two.report.format_gate_failures.map((g) => g.replace(/\s*\(actual.*$/, "")), ["cold_email.sender_first==0", "cold_email.stranger_quotes==0", "cold_email.signoff_extra==0"]);
  const shipped2 = await ship(F.RUN2, F.RUN2_FINAL, 5, { editorial: F.RUN2_EDITORIAL_3, factual: NO_FACTS, mechanical: two.report }, two.flags);
  assertEquals(shipped2.out.user_attention, [
    `Fix first (format check): The email introduces you before it says anything about the reader. (line: "I'm Chris Walker of Superstar SEO.")`,
    `Fix first (format check): The email quotes or cites a stranger (a forum, a commenter, an unnamed owner); a cold email says it in your own words. (line: "A Reddit thread's top comment was "${F.TOP_COMMENT}"")`,
    `Fix first (format check): The sign-off says more than your first name; a cold email is signed with your first name alone. (line: "Chris Walker")`,
  ]);
  assertEquals(shipped2.summary, "Done. 3 things to look at.");
  // with no flag rows to read, the report's own reasons stand in, in the same words
  assertEquals(userAttention({ editorial: F.RUN2_EDITORIAL_3, factual: null, mechanical: two.report, pendingFlags: [], needsSource: [], openQuestions: [], finalPass: true }), [
    "Fix first (format check): The email introduces you before it says anything about the reader.",
    "Fix first (format check): The email quotes or cites a stranger (a forum, a commenter, an unnamed owner); a cold email says it in your own words.",
    "Fix first (format check): The sign-off says more than your first name; a cold email is signed with your first name alone.",
  ]);
  plainLines([...shipped1.out.user_attention, ...shipped2.out.user_attention], "the finals today");
});

Deno.test("attention, the approved email: the machine check writes no flag and the list is empty", async () => {
  const ok = await checked(F.RUN1, F.APPROVED);
  assertEquals(ok.report.hard_fail, false);
  assertEquals(ok.flags, []);
  assert(ok.summary.startsWith("Mechanical CLEAN"), ok.summary);
  const shipped = await ship(F.RUN1, F.APPROVED, 1, { factual: NO_FACTS, mechanical: ok.report }, ok.flags);
  assertEquals(shipped.out.user_attention, []);
  assertEquals(shipped.summary, "Done. Nothing needs your attention.");
});

Deno.test("attention, every saved version of both runs: each flag the machine check writes is a plain sentence, and the report keeps the ids", async () => {
  for (const [name, run, versions] of [["run 1", F.RUN1, F.RUN1_VERSIONS], ["run 2", F.RUN2, F.RUN2_VERSIONS]] as const) {
    for (const [i, sections] of versions.entries()) {
      const { report, flags } = await checked(run, sections);
      const where = `${name} version ${i + 1}`;
      assert(report.hard_fail && report.format_gate_failures.length > 0, where);
      assert(report.format_gate_failures.every((g) => g.startsWith("cold_email.")), where);
      plainLines(flags.map((f) => f.issue ?? ""), where);
      // a sender or stranger flag quotes the sentence it is about
      for (const f of flags.filter((x) => x.kind === "format_gate" && /introduces you|talks about you|quotes or cites a stranger/.test(x.issue ?? ""))) assert(f.quote && f.quote.length > 10, `${where}: ${f.issue}`);
      const lines = userAttention({ editorial: null, factual: null, mechanical: report, pendingFlags: flags, needsSource: [], openQuestions: [], finalPass: true });
      assert(lines.length >= 1 && lines.every((l) => l.startsWith("Fix first (format check): ") || l.startsWith("Fix first (tell check): ")), `${where}: ${JSON.stringify(lines)}`);
      plainLines(lines, where);
      plainLines(userAttention({ editorial: null, factual: null, mechanical: report, pendingFlags: [], needsSource: [], openQuestions: [] }), where);
    }
  }
});

// ---- the copy chief's note (the six saved reviews)

const CHIEF = {
  A: "The piece does not yet make the one argument it was built on. The Review tab has the note in full.",
  C: "A claim or the promise in the piece does not yet stand as written. The Review tab has the note in full.",
  none: "The copy chief left a note on this line. The Review tab has the note in full.",
  noneNoLine: "The copy chief left a note on one line of the piece. The Review tab has the note in full.",
};
const R1_C_LINE = "Then for $149 a year I keep it hosted and make your small updates, so the guy who built your site is still around next year. / When a customer looks you up next year, I want him to find your site still up and still right.";
const R2_A_LINE = "My team designs your website and hands it over live within 24 hours, so you never build a thing.";
const R2_REVISE_LINE = "My team designs your website and puts it live within 24 hours, so by this time tomorrow the customers who look you up find a real business website, and you never build a thing.";
const AGAIN = "Check this (copy chief): the last revision worked on this note, and nobody reviewed it again: ";

/** One saved review, read three ways: its flags pending, shipped after the final revision, and shipped with no flag rows. */
const threeWays = (v: EditorialVerdict) => ({
  pending: userAttention({ editorial: v, factual: null, mechanical: null, pendingFlags: pendingOf(editorialFlags(v) as never), needsSource: [], openQuestions: [] }),
  final: userAttention({ editorial: v, factual: null, mechanical: null, pendingFlags: [], needsSource: [], openQuestions: [], finalPass: true }),
  bare: userAttention({ editorial: v, factual: null, mechanical: null, pendingFlags: [], needsSource: [], openQuestions: [] }),
});

Deno.test("attention, the six saved reviews: the copy chief's stop is said in the list's own words, with the line and no tag", () => {
  assertEquals(threeWays(F.RUN1_EDITORIAL_1), {
    pending: [`Fix first (copy chief): ${CHIEF.C} (line: "${R1_C_LINE}")`],
    final: [`${AGAIN}${CHIEF.C}`],
    bare: [`Fix first (copy chief, the claims): ${CHIEF.C} (line: "${R1_C_LINE}")`],
  });
  assertEquals(threeWays(F.RUN2_EDITORIAL_1), {
    pending: [`Fix first (copy chief): ${CHIEF.A} (line: "${R2_A_LINE}")`],
    final: [`${AGAIN}${CHIEF.A}`],
    bare: [`Fix first (copy chief, the argument): ${CHIEF.A} (line: "${R2_A_LINE}")`],
  });
  // a "revise" with no gate: a note, not a stop; after the last revision the quoted line may be gone, so none is named
  assertEquals(threeWays(F.RUN2_EDITORIAL_2), {
    pending: [`Fix first (copy chief): ${CHIEF.none} (line: "${R2_REVISE_LINE}")`],
    final: [`${AGAIN}${CHIEF.noneNoLine}`],
    bare: [`Worth fixing (copy chief): ${CHIEF.none} (line: "${R2_REVISE_LINE}")`],
  });
});

Deno.test("attention, the six saved reviews: a note that only repeats a machine check is never listed", () => {
  // run 1's second and third reviews and run 2's third stopped on a count from the machine report (a link that was
  // never there, a word count that took in the follow-up); the owner read two of them in his list
  for (const [name, v] of [["run 1 review 2", F.RUN1_EDITORIAL_2], ["run 1 review 3", F.RUN1_EDITORIAL_3], ["run 2 review 3", F.RUN2_EDITORIAL_3]] as const) {
    assertEquals(v.reject_gate, "D", name);
    assertEquals(threeWays(v), { pending: [], final: [], bare: [] }, name);
  }
  // when the copy that ships still breaks the limit, the check says so once, from its own report
  const long = F.APPROVED.map((s) => (s.section_id === "problem_or_case" ? { ...s, blocks: [...s.blocks, F.blk("problem_or_case-3", "paragraph", Array(8).fill("A customer who looks for a plumber picks one he can read about first.").join(" "))] } : s));
  return checked(F.RUN1, long).then(({ report, flags }) => {
    const gate = flags.filter((f) => f.kind === "format_gate");
    assertEquals(gate.length, 1);
    assert(/^Email one runs \d+ words; a cold email works at 100 or fewer\.$/.test(gate[0].issue ?? ""), gate[0].issue ?? "");
    const lines = userAttention({ editorial: F.RUN2_EDITORIAL_3, factual: null, mechanical: report, pendingFlags: flags, needsSource: [], openQuestions: [], finalPass: true });
    assertEquals(lines.filter((l) => l.includes("a cold email works at 100 or fewer")).length, 1);
    assert(lines.every((l) => !l.startsWith("Check this (copy chief)")), JSON.stringify(lines));
    plainLines(lines, "a long email one");
  });
});

Deno.test("attention, the six saved reviews in every mode: no line holds the desk's wording or the copy chief's own sentence", () => {
  const all = [...F.RUN1_EDITORIALS, ...F.RUN2_EDITORIALS];
  assertEquals(all.length, 6);
  const allowed = new Set(Object.values(CHIEF));
  for (const [i, v] of all.entries()) {
    const said = threeWays(v);
    for (const [mode, lines] of Object.entries(said)) {
      plainLines(lines, `review ${i + 1}, ${mode}`);
      for (const l of lines) {
        // the sentence is one the list builds; the note (written for the reviser) is never printed, cleaned or not
        const sentence = l.replace(/^(?:Fix first|Worth fixing) \(copy chief(?:, the (?:argument|lead|claims|voice))?\): /, "").replace(AGAIN, "").replace(/ \(line: ".*"\)$/, "");
        assert(allowed.has(sentence), `review ${i + 1}, ${mode}: ${l}`);
        const fails = v.one_thing!.fails;
        for (const piece of fails.split(/(?<=[.:;,])\s+/).filter((p) => p.split(/\s+/).length >= 5)) assert(!l.includes(piece), `review ${i + 1}, ${mode}: the note's own words are printed: ${piece}`);
        assert(!l.includes(v.one_thing!.do.slice(0, 40)), `review ${i + 1}, ${mode}`);
      }
    }
    // a secondary note is medium: it lives in the Flags tab and never blocks
    assertEquals(said.pending.length <= 1, true);
  }
  // a note that would read plainly once cleaned is still said in the list's words
  const plain = { ...F.RUN2_EDITORIAL_2, one_thing: { quote: "two of its first three pages are bean subscription pages", fails: "Rules 1 and 9: the proof is search volume.", do: "Cut the volume figures." } };
  assertEquals(plainNote(plain.one_thing.fails), "The proof is search volume.");
  for (const lines of Object.values(threeWays(plain))) assert(lines.length === 1 && !lines[0].includes("search volume"), JSON.stringify(lines));
});

// ---- the fact check and the tell check

Deno.test("attention, the fact check: an invented fact is the engine's to fix and is said plainly; the user's calls stay in the Flags tab unless they are high", () => {
  const facts = { ...NO_FACTS, flags: [F.RUN2_FABRICATION_FLAG, F.RUN1_READER_FACT_FLAG, F.SIGNOFF_FLAG] };
  const rows = pendingOf(factualFlags(facts) as never);
  assertEquals(rows.map((r) => [r.kind, r.severity]), [["fabrication", "fatal"], ["test_10:narrative", "medium"], ["test_9:ad_identity", "low"]]);
  // the stored issue speaks of "rows": the list says it in its own words, with the line as the reader meets it
  assertEquals(plainNote(F.RUN2_FABRICATION_FLAG.issue), null);
  const invented = `Fix first (fact check, invented fact): This line states something that is not among the facts on file for this offer: a number, a name, a quote, a study or an event. (line: "I'm Chris Walker of Superstar SEO. I write to local businesses because of a Reddit thread.")`;
  assertEquals(userAttention({ editorial: null, factual: facts, mechanical: null, pendingFlags: rows, needsSource: [], openQuestions: [] }), [invented]);
  assertEquals(userAttention({ editorial: null, factual: facts, mechanical: null, pendingFlags: [], needsSource: [], openQuestions: [] }), [invented]);
  // a high flag that reads plainly is shown as the fact check wrote it, as the user's call
  const high = { source: "factual", kind: "test_3:price_discount", severity: "high", quote: `The site costs $299 [[L:${F.R1.price}]].`, issue: "The line gives a price of $299; the offer says $399." };
  assertEquals(userAttention({ editorial: null, factual: null, mechanical: null, pendingFlags: [high], needsSource: [], openQuestions: [] }), [`Your call (fact check): The line gives a price of $299; the offer says $399. (line: "The site costs $299.")`]);
  // one that holds the desk's wording is said in the list's words
  const desk = { ...high, issue: F.RUN2_PENDING_STORED[0].issue };
  assertEquals(userAttention({ editorial: null, factual: null, mechanical: null, pendingFlags: [desk], needsSource: [], openQuestions: [] }), [`Your call (fact check): The fact check has a question about this line. The Flags tab has it, with a rewritten line you can take or leave. (line: "The site costs $299.")`]);
});

Deno.test("attention, a reviewer's sentence for the user: labels and bracketed references come off, and the desk's wording sends it back", () => {
  assertEquals(plainNote("Gate C. The promise is hedged (rules 8, 20)."), "The promise is hedged.");
  assertEquals(plainNote("Rule 11: the figure is rounded up."), "The figure is rounded up.");
  assertEquals(plainNote("Test 2: the claim is bigger than the proof on file."), "The claim is bigger than the proof on file.");
  assertEquals(plainNote(F.SIGNOFF_FLAG.issue), F.SIGNOFF_FLAG.issue);
  assertEquals(plainNote(`The site costs $299 [[L:${F.R1.price}]].`), "The site costs $299.");
  for (const v of [...F.RUN1_EDITORIALS, ...F.RUN2_EDITORIALS]) {
    const said = plainNote(v.one_thing!.fails);
    if (said !== null) assert(!DESK.test(said), said);
  }
  for (const t of [
    "No row holds that the sender writes to local businesses because of a Reddit thread.",
    "The offer block promises only that the site is turned over within 24 hours.",
    "The readback does not match the memo.",
    "The V1 quote says he is losing the customer.",
    "The mechanical report counts one link in email one.",
    "cold_email.words<=100 fails at 126.",
    "The ledger holds no such figure.",
    "The line is on the do not touch list.",
    "Cut this line from followup-1.",
    "See Section 7.1 for the tell.",
    "",
  ]) assertEquals(plainNote(t), null, t);
});

Deno.test("attention, the tell check: a hard reject is named by what the user sees in the copy", async () => {
  const withLine = (text: string) => F.APPROVED.map((s) => (s.section_id === "problem_or_case" ? { ...s, blocks: [...s.blocks, F.blk("problem_or_case-3", "paragraph", text)] } : s));
  const dash = await checked(F.RUN1, withLine("The site is yours — and it stays yours."));
  assertEquals(dash.flags.map((f) => [f.kind, f.severity, f.issue]), [["em_dash", "fatal", "An em dash: 1 place. Fix: A period, a comma or parentheses."]]);
  assertEquals(dash.report.hard_fail_reasons[0], "tier0:em_dash x1");
  assertEquals(userAttention({ editorial: null, factual: null, mechanical: dash.report, pendingFlags: dash.flags, needsSource: [], openQuestions: [] }), [`Fix first (tell check): An em dash: 1 place. Fix: A period, a comma or parentheses. (line: "The site is yours — and it stays yours.")`]);
  const blank = await checked(F.RUN1, withLine("Call [PHONE NUMBER] and ask for [NAME]."));
  // its fix speaks of the ledger, so the list names the tell and points at the Flags tab
  assertEquals(userAttention({ editorial: null, factual: null, mechanical: blank.report, pendingFlags: blank.flags, needsSource: [], openQuestions: [] }), [`Fix first (tell check): A blank left in square brackets. The Flags tab shows where. (line: "Call [PHONE NUMBER] and ask for [NAME].")`]);
  // the report's reasons, with no flag rows: plain, with no rule id, tier or score
  const reasons = userAttention({ editorial: null, factual: null, mechanical: blank.report, pendingFlags: [], needsSource: [], openQuestions: [] });
  assertEquals(reasons, ["Fix first (tell check): The copy still has a hard stop in it: a blank left in square brackets, 2 places. The Flags tab shows where.", "Fix first (tell check): The piece carries too many machine-writing tells for its length. The Flags tab lists each one."]);
  plainLines(reasons, "the report's reasons");
  for (const name of ["assistant_residue", "bracket_placeholder", "bold_label_colon", "markdown_heading", "em_dash", "emoji", "hashtag", "copied_exemplar", "proof_confession"]) {
    assert(!/_/.test(plainTell(name)) && plainTell(name).split(" ").length >= 2 && plainTell(name) !== name.replace(/_/g, " "), name);
    assert(!DESK.test(plainReason(`tier0:${name} x1`)), name);
  }
  // any other rule reads as its name in words
  assertEquals(plainTell("weakening_admission"), "weakening admission");
  assertEquals(plainReason("owner_stack: 3 of the owner's tells or words in one piece (§7.1)"), "3 AI tells from your editing rules are still in the copy. The Flags tab lists each one.");
});
