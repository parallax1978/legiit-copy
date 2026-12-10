/**
 * The cold emails the drafter studies (prompts/exemplars/cold_email.ts) hold to the format they teach (docs/04
 * Section 9, the owner's rule of 2026-12-10): each passes every hard gate of the cold email, the sender and stranger
 * gates included, and raises no tell. None reuses the wording of the email the owner approved, which is a test fixture
 * and never prompt text: the measure is the copy guard's own, six words in a row.
 */
import { assert, assertEquals } from "@std/assert";
import type { Section } from "../schemas/draft.ts";
import { COLD_EMAIL_EXEMPLARS } from "../prompts/exemplars/cold_email.ts";
import { exemplarsText } from "../prompts/exemplars/index.ts";
import * as STANDARD_TEXT from "../prompts/standard.ts";
import { analyzeDraft, evaluateGates, exemplarCopies, lineOneOf, senderFirst, senderFirstLines, senderLinesOf, strangerQuoteLines } from "../tells.ts";
import { draftPrompt } from "../prompts/draft.v30.ts";
import { editorialPrompt } from "../prompts/editorial.v30.ts";
import { factualPrompt } from "../prompts/factual.v17.ts";
import { revisePrompt } from "../prompts/revise.v32.ts";
import { tellEditPrompt } from "../prompts/tell_edit.v19.ts";
import { APPROVED, APPROVED_TEXT, blk, COLD, sec } from "./copy_fixtures.ts";

/** An exemplar in the cold email's sections: the subject, the greeting and line one, what he gets, the yes, the first name, and its follow-up when it has one. */
function sectionsOf(text: string): Section[] {
  const [one, follow] = text.split(/\n\nFollow-up:\n\n/);
  const paras = one.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const subject = paras.shift()!.replace(/^Subject:\s*/, "");
  const greeting = paras.shift()!;
  const lineOne = paras.shift()!;
  const name = paras.pop()!;
  const ask = paras.pop()!;
  const out: Section[] = [
    sec("subject", null, [blk("subject-1", "subject", subject)]),
    sec("observation", null, [blk("observation-1", "greeting", greeting), blk("observation-2", "paragraph", lineOne)]),
    sec("problem_or_case", null, paras.map((p, i) => blk(`problem_or_case-${i + 1}`, "paragraph", p))),
    sec("question", null, [blk("question-1", "paragraph", ask)]),
    sec("signoff", null, [blk("signoff-1", "signoff", name)]),
  ];
  if (follow) {
    const fp = follow.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    const fname = fp.pop()!;
    out.push(sec("followup", null, [...fp.map((p, i) => blk(`followup-${i + 1}`, "paragraph", p)), blk(`followup-${fp.length + 1}`, "signoff", fname)]));
  }
  return out;
}

/** Words as the copy guard reads them: lowercase, apostrophes straightened, punctuation dropped. */
const wordsOf = (t: string) => (t.toLowerCase().replace(/[‘’‛′]/g, "'").match(/[a-z0-9$%][a-z0-9$%']*/g) ?? []).map((w) => w.replace(/'+$/, ""));
/** Every run of six words in a row in a text, across its sentences, common words included: stricter than the guard. */
function runsOfSix(t: string): Set<string> {
  const w = wordsOf(t);
  const out = new Set<string>();
  for (let i = 0; i + 6 <= w.length; i++) out.add(w.slice(i, i + 6).join(" "));
  return out;
}
const APPROVED_RUNS = runsOfSix(APPROVED_TEXT.join("\n"));
const sharedWithApproved = (t: string) => Array.from(runsOfSix(t)).filter((r) => APPROVED_RUNS.has(r));

Deno.test("cold email exemplars: three, each a whole email laid out in the format's sections, signed with a first name", () => {
  assertEquals(COLD_EMAIL_EXEMPLARS.length, 3);
  for (const x of COLD_EMAIL_EXEMPLARS) {
    const s = sectionsOf(x.text);
    assertEquals(s.map((y) => y.section_id).slice(0, 5), ["subject", "observation", "problem_or_case", "question", "signoff"]);
    for (const b of s.flatMap((y) => y.blocks)) {
      if (b.type === "signoff") assert(/^[A-Z][a-z]+$/.test(b.text), `a first name alone: ${b.text}`);
      assert(!/[–—#]|\p{Extended_Pictographic}/u.test(b.text), `no dash, hashtag or emoji: ${b.text}`);
    }
    assert(x.move.length > 40 && !/[–—]/.test(x.move), "the move is said in plain words");
  }
});

Deno.test("cold email exemplars: each passes every hard gate of the format, the sender and stranger gates included", () => {
  for (const x of COLD_EMAIL_EXEMPLARS) {
    const s = sectionsOf(x.text);
    const g = evaluateGates(s, COLD, { claims: [] });
    assertEquals(g.failures, [], x.text.split("\n")[0]);
    assertEquals(g.outcomes.length, COLD.hard_gates.length, "every gate was measured");
    assert(g.outcomes.every((o) => o.ok), JSON.stringify(g.outcomes));
    assertEquals(senderFirstLines(s, COLD), [], "nothing before a sign-off introduces or describes the sender");
    assertEquals(strangerQuoteLines(s, COLD), [], "no stranger is quoted or cited");
    // line one is about the reader (or, with no fact on file, his trade), and no sentence anywhere is about the
    // sender's trade with no reader in it
    const one = lineOneOf(s, COLD);
    assert(one && !senderFirst(one.text), `line one: ${one?.text}`);
    for (const b of s.flatMap((y) => y.blocks)) if (b.type !== "signoff") assertEquals(senderLinesOf(b.text), [], b.text);
  }
});

Deno.test("cold email exemplars: each raises no tell but the copy guard's own match on its words", () => {
  for (const x of COLD_EMAIL_EXEMPLARS) {
    const r = analyzeDraft(sectionsOf(x.text), COLD, { exemptTerms: [] });
    assertEquals(r.flags.filter((f) => f.tell !== "copied_exemplar").map((f) => `${f.tell}: ${f.examples.join(" | ")}`), [], x.text.split("\n")[0]);
    // the only flag is the copy guard's match on the exemplar's own words, so the score comes from it alone
    assertEquals(r.hard_fail_reasons.filter((h) => !h.includes("copied_exemplar") && !h.startsWith("tell_score")), [], x.text.split("\n")[0]);
    assertEquals(r.owner_tells, 0);
    // the copy guard knows every sentence of it
    assert(exemplarCopies(x.text.split("\n\n")[2]).length > 0, "line one is known to the copy check");
  }
});

Deno.test("the approved email shares no six words in a row with any exemplar, and no prompt text holds its wording", () => {
  // the copy guard's own rule, on the email as the reader meets it: no run from any exemplar or any example in the standard
  assertEquals(exemplarCopies(APPROVED_TEXT.join("\n")), []);
  const r = analyzeDraft(APPROVED, COLD, { exemptTerms: [] });
  assert(!r.flags.some((f) => f.tell === "copied_exemplar"));
  // stricter: no six words in a row, common words included and across sentences, in any cold email exemplar (the
  // measure finds the approved email's own runs in itself)
  assert(sharedWithApproved(APPROVED_TEXT.join(" ")).length > 40);
  for (const x of COLD_EMAIL_EXEMPLARS) assertEquals(sharedWithApproved(`${x.text}\n${x.move}`), [], x.text.split("\n")[0]);
  // the exemplars as the writer reads them, the new system texts and the standard
  const prompt = [
    exemplarsText(COLD.family, COLD.name, null, COLD.id),
    draftPrompt.system,
    editorialPrompt.system,
    factualPrompt.system,
    revisePrompt.system,
    tellEditPrompt.system,
    JSON.stringify(COLD),
    ...(Object.values(STANDARD_TEXT) as unknown[]).filter((v): v is string => typeof v === "string"),
  ];
  for (const t of prompt) assertEquals(sharedWithApproved(t), [], t.slice(0, 80));
});
