/**
 * The cold email as the standard and its spec state it after the owner's rule of 2026-12-10 (docs/04 Section 9): one
 * paragraph the writer reads, line one about the reader, the sender in the sign-off by his first name, no stranger
 * quoted; the owner's own words recorded beside it, apart from the rules the assistant derived from them.
 */
import { assert, assertEquals } from "@std/assert";
import { FORMAT_SPECS, MANNER } from "../prompts/standard.ts";
import { formatParagraph } from "../draft/prompt_text.ts";
import { COLD } from "./copy_fixtures.ts";

const DOCS = new URL("../../../../../docs/04-copy-standard.md", import.meta.url);
const section = (id: string) => COLD.sections.find((s) => s.id === id)!;
const strings = (): string[] => [COLD.description, ...COLD.sections.flatMap((s) => [s.name, s.job, ...s.must, ...s.must_not])];

Deno.test("standard: the cold email is one paragraph that starts \"Cold email.\", the one the writer reads, the same in the docs", async () => {
  const lines = FORMAT_SPECS.split("\n").filter((l) => l.startsWith("Cold email"));
  assertEquals(lines.length, 1);
  const p = lines[0];
  assert(p.startsWith("Cold email. "));
  assert(formatParagraph(COLD).endsWith(p), "the writer's standard line is this paragraph");
  const docs = (await Deno.readTextFile(DOCS)).split("\n").filter((l) => l.startsWith("Cold email"));
  assertEquals(docs, [p], "docs/04 and the generated standard hold the same line");
});

Deno.test("standard: the cold email paragraph carries the owner's rule and the rules derived from it", () => {
  const p = FORMAT_SPECS.split("\n").find((l) => l.startsWith("Cold email. "))!;
  for (
    const s of [
      "line one is about the reader (the owner's rule of 2026-12-10: a cold email never starts with the sender talking about himself)",
      "a line that states it is supported: it is never an invented observation",
      "The sender may be the grammatical subject of that sentence when the sentence is about the reader",
      "With no fact about the reader on file, line one is a plain fact of the trade or the situation the offer is for, or one question he answers in a word",
      "nothing before the sign-off introduces or describes him",
      "The sign-off is his first name alone; the company stands beside it only when the user's own instructions for the piece ask for it; a full name, a title or a role never appears",
      "rule 19 and Gate B's speaker test",
      "(Section 7.1, tell 14)",
      "A cold email quotes and cites no stranger",
      "so it carries no ledger tag",
      "counted without the subject and without the follow-ups",
      "where a link is a web address and a line that asks for a reply is not one",
      "his name or his company anywhere before the sign-off",
      "a sentence about what he does with no reader in it",
      "a quotation of, or a line credited to, a stranger",
    ]
  ) assert(p.includes(s), s);
  // the old who-and-why opening is gone: nothing asks the email to say who the sender is or why he writes
  assert(!/who-and-why|says who is writing and why|who the sender is and why he writes to/i.test(p));
  assert(!/[–—]/.test(p), "no dash");
});

Deno.test("standard: the owner's ruling is recorded in his own words, apart from what the assistant derived", () => {
  const r = FORMAT_SPECS.split("\n").find((l) => l.startsWith("The owner's ruling on the cold email, 2026-12-10"));
  assert(r, "the ruling paragraph is kept beside the format it governs");
  assert(r.includes(`"the copy is immediately bad and starts by me talking about myself"`));
  assert(r.includes(`"What you wrote is def better than this ai slop"`));
  assert(r.includes("Those two sentences and the approval of the hand-written email are the owner's."));
  assert(r.includes("were derived from them by the assistant"));
  assert(r.includes("It is never an exemplar, and its wording is never prompt text."));
  // the manner of a piece that opens on the reader is for the voice only (Section 12)
  assert(MANNER.includes("A piece that opens on the reader (the cold email, Section 9) takes its manner for the voice only"));
});

Deno.test("spec: line one is the reader, the body is what he gets, the sign-off his first name, and no line quotes a stranger", () => {
  assertEquals(COLD.standard_section, "Cold email");
  assertEquals(COLD.piece_sections, ["followup"]);
  const one = section("observation");
  assertEquals(one.name, "Line one: the reader");
  assert(one.must[0].startsWith("the first sentence has the reader or his business as its topic"));
  for (const m of ["the sender's name, company, trade or credential, or why he writes", "a sentence that is only about the sender's looking, with no fact about the reader in it"]) assert(one.must_not.includes(m), m);
  // tell 14 and tell 17 still bar the opening
  assert(one.must_not.some((m) => m.includes("(Section 7.1, tell 14)")));
  assert(one.must_not.some((m) => m.includes("(tell 17)")));
  for (const id of ["observation", "problem_or_case", "followup"]) assert(section(id).must_not.some((m) => m.startsWith("a quotation of, or a line credited to, a stranger")), id);
  assert(section("problem_or_case").must_not.includes("a sentence about what the sender does with no reader in it"));
  assertEquals(section("question").block_types, ["paragraph"], "a reply ask is a sentence, never a link block");
  assert(section("question").must_not.includes("a web address in email one"));
  const sign = section("signoff");
  assert(sign.job.startsWith("The sender's first name, alone."));
  assertEquals(sign.must, ["the sender's first name"]);
  assert(sign.must_not.includes("a full name, a title or a role"));
  const follow = section("followup");
  assert(follow.must.includes("its first line opens on the new thing, said as it concerns the reader"));
  assert(follow.must_not.includes(`the price or the deal said as the sender's own ("my price"): the price is the offer's`));
  assert(follow.must_not.includes("the sender's name, company or trade before the sign-off"));
  // nothing in the spec asks for the sender in the body, and no string carries a dash
  for (const t of strings()) {
    assert(!/who-and-why|who the sender is and why he writes to|says who is writing/i.test(t), t);
    assert(!/[–—]/.test(t), t);
  }
});
