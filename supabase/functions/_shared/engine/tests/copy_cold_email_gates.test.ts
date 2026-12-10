/**
 * The cold email's machine checks on the saved drafts of both rejected runs and on the email the owner approved
 * (docs/04 Section 9, the owner's rule of 2026-12-10). The approved email passes every hard gate; both rejected finals
 * fail one; a line that asks for a reply is never a link; email one is measured without its follow-up.
 */
import { assert, assertEquals } from "@std/assert";
import type { Block, Section } from "../schemas/draft.ts";
import { analyzeDraft, deskGate, describesSender, evaluateGates, introducesSender, lineOneOf, offerOwnWords, opensOnReader, opensOnSender, plainGate, quotesNoStranger, senderFirst, senderFirstLines, senderLinesOf, strangerLinesOf, strangerQuoteLines, toolNamesFrom } from "../tells.ts";
import { exemptTermsFor } from "../draft/reader_facts.ts";
import { FORMATS } from "../formats/index.ts";
import { APPROVED, blk, COLD, OWN_COMMENT, R2, RUN1, RUN1_DRAFT1, RUN1_FINAL, RUN1_VERSIONS, RUN2, RUN2_DRAFT1, RUN2_FINAL, RUN2_VERSIONS, runCtx, sec, TOP_COMMENT } from "./copy_fixtures.ts";

type Run = typeof RUN1;
const gates = (sections: Section[], run: Run) => evaluateGates(sections, COLD, { claims: run.claims });
const values = (sections: Section[], run: Run) => Object.fromEntries(gates(sections, run).outcomes.map((o) => [o.gate.replace(/^cold_email\./, "").replace(/[<=>!]+\d+$/, ""), o.actual]));
const failed = (sections: Section[], run: Run) => gates(sections, run).outcomes.filter((o) => !o.ok).map((o) => o.gate);
/** The mechanical report as the step builds it for this offer. */
function report(sections: Section[], run: Run) {
  const exemptTerms = exemptTermsFor(runCtx(run));
  return analyzeDraft(sections, COLD, { exemptTerms, toolNames: toolNamesFrom(run.claims, offerOwnWords(exemptTerms)), productName: run.brief.product_name, claims: run.claims });
}
const SENDER_GATE = "cold_email.sender_first==0";
const STRANGER_GATE = "cold_email.stranger_quotes==0";
const SIGNOFF_GATE = "cold_email.signoff_extra==0";

Deno.test("the cold email spec carries the seven hard gates and reads as a piece that opens on the reader and quotes no one", () => {
  assertEquals(COLD.hard_gates, ["cold_email.words<=100", "cold_email.subject_words<=4", "cold_email.email_one_links==0", "cold_email.questions<=1", SENDER_GATE, STRANGER_GATE, SIGNOFF_GATE]);
  assert(opensOnReader(COLD) && quotesNoStranger(COLD));
  // no other format carries either rule today: every other format's messages and checks stay as they were
  for (const spec of Object.values(FORMATS)) if (spec.id !== "cold_email") assert(!opensOnReader(spec) && !quotesNoStranger(spec), spec.id);
});

Deno.test("the approved email passes every hard gate and the whole machine check", () => {
  const g = gates(APPROVED, RUN1);
  assertEquals(g.failures, []);
  assertEquals(g.outcomes.length, COLD.hard_gates.length, "every gate was measured");
  assert(g.outcomes.every((o) => o.ok));
  assertEquals(values(APPROVED, RUN1), { words: [61], subject_words: [3], email_one_links: [0], questions: [0], sender_first: [0], stranger_quotes: [0], signoff_extra: [0] });
  const r = report(APPROVED, RUN1);
  assertEquals(r.hard_fail, false);
  assertEquals(r.hard_fail_reasons, []);
  assertEquals(r.flags, [], "no tell, the reader's own state included");
  assertEquals(r.owner_tells, 0);
  assertEquals(lineOneOf(APPROVED, COLD), { blockId: "observation-2", sectionId: "observation", text: "I couldn't find a website for your business." });
});

Deno.test("the first rejected run fails the sender gate in its first draft and in its final", () => {
  for (const draft of [RUN1_DRAFT1, RUN1_FINAL]) {
    assertEquals(failed(draft, RUN1), [SENDER_GATE]);
    assertEquals(senderFirstLines(draft, COLD), ["I'm Chris, and I build websites for local businesses."]);
    assertEquals(strangerQuoteLines(draft, COLD, RUN1.claims), []);
    const r = report(draft, RUN1);
    assert(r.hard_fail);
    assertEquals(r.hard_fail_reasons, ["gate:cold_email.sender_first==0 (actual 1, 0)"]);
    assertEquals(r.format_gate_failures, ["cold_email.sender_first==0 (actual 1, 0)"]);
  }
  // the first draft opened on the reader and introduced the sender next; the final opens on the sender
  assertEquals(lineOneOf(RUN1_DRAFT1, COLD)?.text, "I looked your business up online.");
  assertEquals(lineOneOf(RUN1_FINAL, COLD)?.text, "I'm Chris, and I build websites for local businesses.");
  assertEquals(values(RUN1_DRAFT1, RUN1), { words: [78, 36], subject_words: [3, null], email_one_links: [0], questions: [0, 0], sender_first: [1, 0], stranger_quotes: [0, 0], signoff_extra: [0, 0] });
  assertEquals(values(RUN1_FINAL, RUN1), { words: [74, 18], subject_words: [2, null], email_one_links: [0], questions: [0, 0], sender_first: [1, 0], stranger_quotes: [0, 0], signoff_extra: [0, 0] });
});

Deno.test("the second rejected run: the first draft fails only the stranger gate, the final fails both", () => {
  // line one of the first draft is about the reader, so the sender gate passes; the quoted comment is what fails
  assertEquals(failed(RUN2_DRAFT1, RUN2), [STRANGER_GATE]);
  assertEquals(senderFirstLines(RUN2_DRAFT1, COLD), []);
  assertEquals(strangerQuoteLines(RUN2_DRAFT1, COLD, RUN2.claims), [`The top comment on one Reddit thread was "${TOP_COMMENT}"`]);
  assertEquals(values(RUN2_DRAFT1, RUN2), { words: [64, 26], subject_words: [2, null], email_one_links: [0], questions: [1, 0], sender_first: [0, 0], stranger_quotes: [1, 0], signoff_extra: [0, 0] });

  // the final also signs with the full name, in email one and in the follow-up
  assertEquals(failed(RUN2_FINAL, RUN2), [SENDER_GATE, STRANGER_GATE, SIGNOFF_GATE]);
  assertEquals(senderFirstLines(RUN2_FINAL, COLD), ["I'm Chris Walker of Superstar SEO."]);
  assertEquals(strangerQuoteLines(RUN2_FINAL, COLD, RUN2.claims).length, 2, "the top comment in email one and the bare quotation in the follow-up");
  assertEquals(values(RUN2_FINAL, RUN2), { words: [74, 26], subject_words: [2, null], email_one_links: [0], questions: [1, 0], sender_first: [1, 0], stranger_quotes: [1, 1], signoff_extra: [1, 1] });
  const r = report(RUN2_FINAL, RUN2);
  assert(r.hard_fail);
  assertEquals(r.hard_fail_reasons, ["gate:cold_email.sender_first==0 (actual 1, 0)", "gate:cold_email.stranger_quotes==0 (actual 1, 1)", "gate:cold_email.signoff_extra==0 (actual 1, 1)"]);
});

Deno.test("every saved version of both rejected runs fails a hard gate: all six of run 1 on the sender, all five of run 2 on the stranger", () => {
  assertEquals(RUN1_VERSIONS.length, 6);
  assertEquals(RUN2_VERSIONS.length, 5);
  for (const draft of RUN1_VERSIONS) {
    assert(failed(draft, RUN1).includes(SENDER_GATE));
    assertEquals(senderFirstLines(draft, COLD), ["I'm Chris, and I build websites for local businesses."]);
  }
  for (const draft of RUN2_VERSIONS) assert(failed(draft, RUN2).includes(STRANGER_GATE));
  // the first draft of run 2 opened on the reader; every later version opens on the sender
  assertEquals(RUN2_VERSIONS.map((d) => failed(d, RUN2).includes(SENDER_GATE)), [false, true, true, true, true]);
  assertEquals(RUN2_VERSIONS.map((d) => lineOneOf(d, COLD)?.text), ["I looked you up and found no website.", ...Array(4).fill("I'm Chris Walker of Superstar SEO.")]);
  // every sentence about the sender in the saved drafts is counted, the reason for writing included
  assertEquals(senderFirstLines(RUN2_VERSIONS[1], COLD), ["I'm Chris Walker of Superstar SEO.", "I write to local businesses because of what their customers post online."]);
  assertEquals(senderFirstLines(RUN2_VERSIONS[3], COLD), ["I'm Chris Walker of Superstar SEO.", "I write to local businesses because of a Reddit thread.", "I read one more Reddit comment I keep thinking about."]);
  assertEquals(strangerQuoteLines(RUN2_VERSIONS[1], COLD, RUN2.claims), [`The top comment on one Reddit thread was "${TOP_COMMENT}"`, `Another Reddit commenter wrote, "${OWN_COMMENT}"`]);
});

Deno.test("the word and link counts of both runs come out right for email one alone", () => {
  // the stored reports counted email one and its follow-up together (143 and 126 in run 2) and a reply line as a link (run 1)
  assertEquals(RUN1_VERSIONS.map((d) => values(d, RUN1).words), [[78, 36], [78, 32], [82, 23], [82, 15], [74, 19], [74, 18]]);
  assertEquals(RUN2_VERSIONS.map((d) => values(d, RUN2).words), [[64, 26], [96, 47], [96, 36], [90, 36], [74, 26]]);
  assertEquals(96 + 47, 143, "the count the second review was shown for version 2");
  assertEquals(90 + 36, 126, "the count the third review rejected version 4 on");
  for (const [versions, run] of [[RUN1_VERSIONS, RUN1], [RUN2_VERSIONS, RUN2]] as const) {
    for (const draft of versions) {
      assertEquals(values(draft, run).email_one_links, [0]);
      assert(!failed(draft, run).some((g) => /words|links|subject|questions/.test(g)), "none of the four counting gates fails any saved version");
    }
  }
});

Deno.test("the first draft of run 2 with its quotation taken out passes every gate", () => {
  const draft = RUN2_DRAFT1.map((s) => ({ ...s, blocks: s.blocks.map((b) => (b.id === "observation-2" ? { ...b, text: "I looked you up and found no website." } : b)) }));
  assertEquals(gates(draft, RUN2).failures, []);
  const r = report(draft, RUN2);
  assertEquals(r.hard_fail, false);
  assertEquals(r.flags, [], "the reader's own state is no weakening admission for this offer");
});

Deno.test("the word gate measures email one alone, and each follow-up on its own", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => (i % 9 === 8 ? "calls." : "your")).join(" ");
  const piece = (one: number, follow: number | null): Section[] => [
    sec("subject", null, [blk("subject-1", "subject", "your phone line")]),
    sec("observation", null, [blk("observation-1", "paragraph", words(one))]),
    sec("signoff", null, [blk("signoff-1", "signoff", "Dana")]),
    ...(follow === null ? [] : [sec("followup", null, [blk("followup-1", "paragraph", words(follow)), blk("followup-2", "signoff", "Dana")])]),
  ];
  const wordsOf = (s: Section[]) => evaluateGates(s, COLD).outcomes.find((o) => o.gate === "cold_email.words<=100")!;
  // 99 words and a sign-off in email one, 60 words in the follow-up: 160 words in all, and the gate passes
  assertEquals(wordsOf(piece(99, 60)).actual, [100, 61]);
  assert(wordsOf(piece(99, 60)).ok);
  // the saved runs: 143 and 126 counted words were email one and its follow-up added together
  assert(!wordsOf(piece(100, 20)).ok);
  assertEquals(plainGate(evaluateGates(piece(100, 20), COLD).failures[0]), "Email one runs 101 words; a cold email works at 100 or fewer.");
  assert(!wordsOf(piece(40, 110)).ok);
  assertEquals(plainGate(evaluateGates(piece(40, 110), COLD).failures[0]), "A follow-up runs 111 words; a cold email works at 100 or fewer.");
  // each suffixed follow-up is a piece of its own too
  const three = piece(99, null).concat([sec("followup#1", null, [blk("followup#1-1", "paragraph", words(60))]), sec("followup#2", null, [blk("followup#2-1", "paragraph", words(70))])]);
  assertEquals(wordsOf(three).actual, [100, 60, 70]);
  assert(wordsOf(three).ok);
});

Deno.test("the link gate counts web addresses and link targets, never a line that asks for a reply", () => {
  const piece = (question: Block, extra: Block[] = [], follow: Block[] = []): Section[] => [
    sec("subject", null, [blk("subject-1", "subject", "your phone line")]),
    sec("observation", null, [blk("observation-1", "paragraph", "Your shop takes orders by phone."), ...extra]),
    sec("question", null, [question]),
    sec("signoff", null, [blk("signoff-1", "signoff", "Dana")]),
    ...(follow.length ? [sec("followup", null, follow)] : []),
  ];
  const links = (s: Section[]) => evaluateGates(s, COLD).outcomes.find((o) => o.gate === "cold_email.email_one_links==0")!.actual;
  // the first run's failure: a cta block that asks for a reply was counted as a link
  assertEquals(links(piece(blk("question-1", "cta", "Reply yes and I'll send you the details."))), [0]);
  assertEquals(links(piece(blk("question-1", "button", "Reply yes"))), [0]);
  assertEquals(links(piece(blk("question-1", "paragraph", "Want the list?"))), [0]);
  // a real link: an address in the text, a markdown link, a button or cta with a target of its own
  assertEquals(links(piece(blk("question-1", "paragraph", "Want the list?"), [blk("observation-2", "paragraph", "The list is at https://example.com/x for you.")])), [1]);
  assertEquals(links(piece(blk("question-1", "paragraph", "Want the list?"), [blk("observation-2", "paragraph", "See [the list](example.com/list).")])), [1]);
  assertEquals(links(piece(blk("question-1", "cta", "See the list", { href: "https://example.com/x" }))), [1]);
  assertEquals(links(piece(blk("question-1", "button", "See the list", { url: "https://example.com/x" }))), [1]);
  assertEquals(plainGate("cold_email.email_one_links==0 (actual 1)"), "Email one has a link in it; a cold email's first message carries none.");
  // an address in the follow-up is not email one's
  assertEquals(links(piece(blk("question-1", "paragraph", "Want the list?"), [], [blk("followup-1", "paragraph", "The list is at https://example.com/x if you want it.")])), [0]);
});

Deno.test("the subject and question gates read email one", () => {
  const piece = (subject: string, body: string): Section[] => [
    sec("subject", null, [blk("subject-1", "subject", subject)]),
    sec("observation", null, [blk("observation-1", "paragraph", body)]),
    sec("signoff", null, [blk("signoff-1", "signoff", "Dana")]),
  ];
  assertEquals(evaluateGates(piece("your phone line", "Your shop takes orders by phone. Want the list?"), COLD).failures, []);
  const long = evaluateGates(piece("a quick word on your phone line", "Your shop takes orders by phone."), COLD).failures;
  assertEquals(long, ["cold_email.subject_words<=4 (actual 7)"]);
  assertEquals(plainGate(long[0]), "The subject line is 7 words; a cold email's subject is 4 or fewer.");
  const two = evaluateGates(piece("your phone line", "Is your line answered after five? Want the list?"), COLD).failures;
  assertEquals(two, ["cold_email.questions<=1 (actual 2)"]);
  assertEquals(plainGate(two[0]), "Email one asks 2 questions; it asks one at most.");
});

Deno.test("the sender gate: the sender as topic fails, the sender as the subject of a sentence about the reader passes", () => {
  const about = [
    "I'm Chris",
    "Chris here.",
    "Hi, I'm Chris.",
    "My name is Chris.",
    "I'm Chris, and I build websites for local businesses.",
    "I'm Chris Walker of Superstar SEO.",
    "I build websites for local businesses.",
    "We are a web design agency.",
    "I'll keep this short.",
  ];
  for (const s of about) assert(senderFirst(s), s);
  const reader = [
    "I couldn't find a website for your business.",
    "I searched for your business and couldn't find a website.",
    "I looked you up and found no website.",
    "Your business has no website yet.",
    "My team designs your website and puts it live within 24 hours",
    "I'll build yours in 24 hours for $399, hosting included.",
    "People look a business up before they call.",
    "Is your line answered after five today?",
    "Reply yes and I'll start on yours.",
  ];
  for (const s of reader) assert(!senderFirst(s), s);
  // the two kinds the gate counts anywhere before the sign-off
  assert(introducesSender("I'm Chris") && introducesSender("Chris here.") && introducesSender("This is Dana from Acme.") && introducesSender("I run a small agency in Tulsa."));
  assert(describesSender("I build websites for local businesses.") && !describesSender("I build your website in a day."));
  assert(!introducesSender("I'm sure you get a lot of these.") && !describesSender("I'll keep this short."));
  // a sentence the sender is the topic of is a fault only as line one
  const piece = (first: string, second: string): Section[] => [
    sec("subject", null, [blk("subject-1", "subject", "your phone line")]),
    sec("observation", null, [blk("observation-1", "greeting", "Hi,"), blk("observation-2", "paragraph", `${first} ${second}`)]),
    sec("signoff", null, [blk("signoff-1", "signoff", "Dana")]),
  ];
  assertEquals(senderFirstLines(piece("I'll keep this short.", "Your shop takes orders by phone."), COLD), ["I'll keep this short."]);
  assertEquals(senderFirstLines(piece("Your shop takes orders by phone.", "I'll keep this short."), COLD), []);
  assertEquals(senderFirstLines(piece("Your shop takes orders by phone.", "I'm Dana, and I answer phones for shops."), COLD), ["I'm Dana, and I answer phones for shops."]);
  // the greeting is skipped, and a name in the sign-off is where the name belongs
  assertEquals(senderFirstLines(piece("Your shop takes orders by phone.", "A caller who gets no answer calls the next shop."), COLD), []);
  assert(opensOnSender("Hi, I'm Chris. Your business has no website.") && !opensOnSender("Hi, your business has no website. I'm Chris."));
  assertEquals(senderLinesOf("Your business has no website. I'm Chris, and I build websites for local businesses."), ["I'm Chris, and I build websites for local businesses."]);
});

Deno.test("the sender gate's sentence for the user and for the desk carry no gate id", () => {
  assertEquals(plainGate("gate:cold_email.sender_first==0 (actual 1, 0)"), "The email introduces you before it says anything about the reader.");
  assertEquals(plainGate("cold_email.sender_first==0 (actual 0, 1)"), "A follow-up talks about you before it says anything about the reader.");
  assertEquals(plainGate("cold_email.stranger_quotes==0 (actual 1, 1)"), "The email quotes or cites a stranger (a forum, a commenter, an unnamed owner); a cold email says it in your own words.");
  for (const f of ["gate:cold_email.sender_first==0 (actual 1, 0)", "cold_email.stranger_quotes==0 (actual 1, 1)", "cold_email.words<=100 (actual 143)", "cold_email.email_one_links==0 (actual 1)"]) {
    for (const said of [plainGate(f), deskGate(f)]) assert(!/cold_email|==|<=|\(actual|sender_first|stranger_quotes|email_one_links/.test(said), said);
  }
  // the desk reads the sender in the third person: a reviewer's note quotes what it read, and the note reaches the user
  assert(!/\byou\b/i.test(deskGate("cold_email.sender_first==0 (actual 1, 0)")));
});

Deno.test("the stranger gate: a forum, a commenter, an unnamed owner and an audience verbatim fail; the sender's own sentence passes", () => {
  const claims = RUN2.claims;
  const stranger = [
    `The top comment on one Reddit thread was "${TOP_COMMENT}" [[L:${R2.top}]]`,
    `"${TOP_COMMENT}" [[L:${R2.top}]]`,
    "One shop owner wrote that he lost a week of orders.",
    "A customer online said she never calls a business with no site.",
    "I keep coming back to another line from one forum thread.",
    `"I spent weeks looking for someone to build it and gave up."`,
  ];
  for (const s of stranger) assertEquals(strangerLinesOf(s, claims).length, 1, s);
  const own = [
    "People look a business up before they call.",
    "With no site, there is nothing of yours for them to find.",
    "A customer who finds no site calls the next name on the list.",
    "Your reviews on your Yelp page say the phone rings out.",
    `You said it yourself: "we lose the after-hours calls."`,
    `I'll build yours in 24 hours [[L:${R2.day}]] for $399 [[L:${R2.price}]].`,
  ];
  for (const s of own) assertEquals(strangerLinesOf(s, claims), [], s);
});
