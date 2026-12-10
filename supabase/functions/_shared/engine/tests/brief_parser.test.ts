/**
 * How an answer is read against a schema (llm.ts jsonCandidates, readStructured, answerShape): the readings as
 * written first, then a wrapper taken off or several objects put together; the best candidate's issues when nothing
 * fits; and what the log records about the answer's shape. No network.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { z } from "zod";
import {
  answerShape,
  EXCERPT_HEAD_CHARS,
  EXCERPT_NEAR_CHARS,
  EXCERPT_TAIL_CHARS,
  InvalidOutputError,
  jsonCandidates,
  LOGGED_ERROR_MAX_CHARS,
  loggedShapeError,
  readStructured,
  wellFormed,
  wrongShapeLine,
} from "../llm.ts";
import { IntakeBriefOutput, IntakeLedgerOutput } from "../schemas/brief.ts";
import { Placement } from "../schemas/placement.ts";
import { TopicDossier } from "../schemas/video.ts";
import { CLAIM, HEAD } from "./brief_fixtures.ts";

const j = (x: unknown) => JSON.stringify(x);
const parses = (t: string) => {
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
};
const expected = IntakeBriefOutput.parse(HEAD);

type NotRead = { issues: string[]; shape: string; stoppedAt: number | null };
function ok<T>(r: { ok: true; data: T } | ({ ok: false } & NotRead)): T {
  if (!r.ok) throw new Error(`expected the answer to be read; got ${r.issues.join("; ")} [${r.shape}]`);
  return r.data;
}
function notOk<T>(r: { ok: true; data: T } | ({ ok: false } & NotRead)): NotRead {
  if (r.ok) throw new Error("expected the answer not to fit");
  return r;
}

Deno.test("parser: the object followed by a second object holding empty claims is read, back to back or in two blocks", () => {
  assertEquals(ok(readStructured(IntakeBriefOutput, [`${j(HEAD)}\n${j({ claims: [] })}`])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [j(HEAD), j({ claims: [] })])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [`${j(HEAD)}${j({ claims: [] })}`])), expected);
});

Deno.test("parser: the object under one wrapper key is read", () => {
  assertEquals(ok(readStructured(IntakeBriefOutput, [j({ result: HEAD })])), expected);
  assertEquals(ok(readStructured(IntakeLedgerOutput, [j({ ledger: { claims: [CLAIM] } })])).claims.length, 1);
});

Deno.test("parser: the object as the only element of a list is read, and a list of one around a wrapper", () => {
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([HEAD])])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([{ answer: HEAD }])])), expected);
});

Deno.test("parser: three objects, one per key, are put together", () => {
  const parts = [j({ brief: HEAD.brief }), j({ config: HEAD.config }), j({ questions: HEAD.questions })];
  assertEquals(ok(readStructured(IntakeBriefOutput, [parts.join("\n")])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, parts)), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [`Here is the brief: ${parts[0]} and the config: ${parts[1]} and the questions: ${parts[2]}`])), expected);
});

Deno.test("parser: the objects of a list are put together when no key is written twice", () => {
  // the answer and a stray second item
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([HEAD, { claims: [] }])])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([HEAD, []])])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([HEAD, {}, null, "that is the brief", 3])])), expected);
  assertEquals(ok(readStructured(IntakeLedgerOutput, [j([{ claims: [CLAIM] }, { note: "done" }])])).claims.length, 1);
  // the answer split over the items
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([{ brief: HEAD.brief }, { config: HEAD.config, questions: HEAD.questions }])])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([{ brief: HEAD.brief }, { config: HEAD.config }, { questions: HEAD.questions }, { claims: [] }])])), expected);
  // the same object written twice is one object: nothing is lost by reading it once
  assertEquals(ok(readStructured(IntakeBriefOutput, [j([HEAD, HEAD])])), expected);
  // items that do not make the answer between them are a wrong-shape answer, reported by what is missing
  const short = notOk(readStructured(IntakeBriefOutput, [j([{ brief: HEAD.brief }, { claims: [] }])]));
  assertEquals(short.issues.map((i) => i.split(": ")[0]), ["config", "questions"]);
  assertEquals(short.shape, "1 top-level JSON value: list of 2, first item object {brief}");
});

Deno.test("parser: an item of a list is never the answer by itself, so a list that writes a key twice is rerun, not cut down to its last item", () => {
  const row = (text: string) => ({ ...CLAIM, claim_text: text });
  // the ledger as one object per source: taking the last item that fits would drop the first source's rows
  const perSource = j([{ claims: [row("a1"), row("a2")] }, { claims: [row("b1")] }]);
  const ledger = notOk(readStructured(IntakeLedgerOutput, [perSource]));
  assertEquals(ledger.issues, ["(root): expected one object, received a list of 2 objects that repeat the key claims"]);
  assertEquals(ledger.shape, "1 top-level JSON value: list of 2, first item object {claims}");
  // rows, then an empty ledger: still a list that writes claims twice
  notOk(readStructured(IntakeLedgerOutput, [j([{ claims: [row("a1")] }, { claims: [] }])]));
  // words around the list, the words in a block of their own, or a bracket among the words change nothing
  for (const blocks of [[`Here is the ledger:\n${perSource}\nThat is every row.`], ["Here is the ledger.", perSource], [perSource, "That is every row."], [`The ledger [2 sources, see [1]]:\n${perSource}`]]) {
    assertEquals(notOk(readStructured(IntakeLedgerOutput, blocks)).issues, ledger.issues, j(blocks).slice(0, 60));
  }
  // the list written twice (a first try and a rewrite), in two blocks or in one: still no item of either is taken
  for (const blocks of [[perSource, perSource], [`${perSource}\nOn reflection:\n${j([{ claims: [row("a1")] }, { claims: [row("b1"), row("b2")] }])}`]]) {
    const twice = notOk(readStructured(IntakeLedgerOutput, blocks));
    assertEquals(twice.issues, ["(root): Invalid input: expected object, received array"], j(blocks).slice(0, 60));
    assert(twice.shape.includes("list of 2, first item object {claims}"), twice.shape);
  }
  // nor when another object stands beside the list in the text
  notOk(readStructured(IntakeLedgerOutput, [`${j({ note: "the ledger follows" })}\n${perSource}`]));
  notOk(readStructured(IntakeLedgerOutput, [`${perSource}\n${j({ note: "that is the ledger" })}`]));
  // the ledger written right, before the list or after it, is the answer: every row of it, and nothing from the list
  const right = j({ claims: [row("a1"), row("a2"), row("b1")] });
  for (const text of [`${perSource}\n${right}`, `${right}\n${perSource}`]) {
    assertEquals(ok(readStructured(IntakeLedgerOutput, [text])).claims.map((c) => c.claim_text), ["a1", "a2", "b1"]);
  }

  // two whole briefs (a page that sells two products): neither is taken
  const one = { ...HEAD, brief: { ...HEAD.brief, product_name: "Product One" } };
  const two = { ...HEAD, brief: { ...HEAD.brief, product_name: "Product Two" } };
  assertEquals(notOk(readStructured(IntakeBriefOutput, [j([one, two])])).issues, ["(root): expected one object, received a list of 2 objects that repeat the keys brief, config, questions"]);
  // a first try and a rewrite written as a list are the same thing to this reader: which one is meant is not its call
  notOk(readStructured(IntakeBriefOutput, [j([HEAD, { ...HEAD, questions: [] }])]));

  // what is wrong inside the items is still reported, after the list's own fault
  const short = { brief: HEAD.brief, config: HEAD.config };
  const both = notOk(readStructured(IntakeBriefOutput, [j([short, { ...short, config: { ...HEAD.config, vertical: "other" } }])]));
  assertEquals(both.issues.length, 2);
  assertEquals(both.issues[0], "(root): expected one object, received a list of 2 objects that repeat the keys brief, config");
  assert(both.issues[1].startsWith("questions: "), both.issues[1]);

  // a list with something in it beside the object is not put together either: its rows would be left out
  const nested = notOk(readStructured(IntakeLedgerOutput, [j([{ claims: [row("a1")] }, [{ claims: [row("b1")] }]])]));
  assertEquals(nested.issues.length, 1);
  assert(nested.issues[0].startsWith("(root): "), nested.issues[0]);
  assertEquals(nested.shape, "1 top-level JSON value: list of 2, first item object {claims}");

  // many repeated keys are named up to a limit, and a key name is cut and kept well formed
  const wide = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`key_${i}`, i]));
  assertEquals(notOk(readStructured(IntakeLedgerOutput, [j([wide, { ...wide, key_0: "other" }])])).issues[0], "(root): expected one object, received a list of 2 objects that repeat the keys key_0, key_1, key_2, key_3, and 5 more");
  const emoji = `${"k".repeat(39)}\u{1F600}`;
  const cut = notOk(readStructured(IntakeLedgerOutput, [j([{ [emoji]: 1 }, { [emoji]: 2 }])])).issues[0];
  assertEquals(cut, `(root): expected one object, received a list of 2 objects that repeat the key ${"k".repeat(39)}\ufffd`);
});

Deno.test("parser: a list of several objects that is not valid JSON is still a list, never read one object at a time", () => {
  const row = (text: string) => ({ ...CLAIM, claim_text: text });
  const perSource = j([{ claims: [row("a1"), row("a2")] }, { claims: [row("b1")] }]);
  const right = j({ claims: [row("a1"), row("a2"), row("b1")] });
  const repeats = "(root): expected one object, received a list of 2 objects that repeat the key claims";
  const invalid = "(root): the answer is not valid JSON";
  // [what is wrong with the list, its text, how the issue reported starts]
  const broken: [string, string, string][] = [
    // every object reads and only the commas or the last bracket are off: the list is read, and its own fault named
    ["a comma before the closing bracket", `${perSource.slice(0, -1)},]`, repeats],
    ["no comma between the objects", `[${j({ claims: [row("a1"), row("a2")] })} ${j({ claims: [row("b1")] })}]`, repeats],
    ["no closing bracket", perSource.slice(0, -1), repeats],
    // an object that does not read, or words among the objects: the list cannot be read, and nothing in it is
    ["quotes not escaped in the first item", perSource.replace('"a1"', '"the "best" a1"'), invalid],
    ["quotes not escaped in the last item", perSource.replace('"b1"', '"the "best" b1"'), invalid],
    ["no closing bracket, words after", `${perSource.slice(0, -1)}\nThat is every row.`, invalid],
  ];
  for (const [name, text, issue] of broken) {
    assert(!parses(text), name);
    for (const blocks of [[text], [`Here is the ledger:\n${text}`], ["Here is the ledger.", text]]) {
      const r = notOk(readStructured(IntakeLedgerOutput, blocks));
      assertEquals(r.issues.length, 1, name);
      assert(r.issues[0].startsWith(issue), `${name}: ${r.issues[0]}`);
      assert(r.shape.startsWith(issue === repeats ? "1 top-level JSON value: list of 2, first item object {claims}" : "no JSON value could be read: "), `${name}: ${r.shape}`);
    }
  }
  // the ledger written right after such a list, or in a block of its own, is still the answer
  assertEquals(ok(readStructured(IntakeLedgerOutput, [`${broken[0][1]}\n${right}`])).claims.length, 3);
  assertEquals(ok(readStructured(IntakeLedgerOutput, [`${broken[3][1]}\n${right}`])).claims.length, 3);
  assertEquals(ok(readStructured(IntakeLedgerOutput, [broken[5][1], right])).claims.length, 3);
  // the lists that are read when they are valid JSON are read with a comma too many as well
  assertEquals(ok(readStructured(IntakeBriefOutput, [`[${j(HEAD)},${j({ claims: [] })},]`])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [`[${j({ brief: HEAD.brief })},${j({ config: HEAD.config, questions: HEAD.questions })},]`])), expected);
  // one object in a bracket is not a list of several: it is read as before
  assertEquals(ok(readStructured(IntakeBriefOutput, [`[${j(HEAD)},]`])), expected);
  assertEquals(ok(readStructured(IntakeBriefOutput, [`[${j(HEAD)}`])), expected);
});

Deno.test("parser: objects written one after another in the text are still read the later one first", () => {
  // a first try and a rewrite, as the answers that broke the build were written: the later object is the answer
  const rewrite = { ...HEAD, questions: [] };
  assertEquals(ok(readStructured(IntakeBriefOutput, [`${j(HEAD)}\n${j(rewrite)}`])).questions, []);
  assertEquals(ok(readStructured(IntakeBriefOutput, [j(HEAD), j(rewrite)])).questions, []);
});

Deno.test("parser: a schema that accepts an empty object is given the answer as written and nothing made from it", () => {
  // every key of these two has a default, so any object fits them: a piece of an answer would pass as an empty one
  assert(TopicDossier.safeParse({}).success);
  assert(Placement.safeParse({}).success);
  for (const [name, schema, text, issue] of [
    ["a bare list of facts", TopicDossier, '[{"text":"fact 1","kind":"statistic"},{"text":"fact 2"}]', "(root): expected one object, received a list of 2 objects that repeat the key text"],
    ["a list of facts with different keys", TopicDossier, '[{"text":"fact 1"},{"claim":"fact 2"}]', "(root): Invalid input: expected object, received array"],
    ["a list of facts with words around it", TopicDossier, 'Here are the facts: [{"text":"fact 1"},{"claim":"fact 2"}] That is all.', "(root): Invalid input: expected object, received array"],
    ["a list of one fact", TopicDossier, '[{"text":"fact 1"}]', "(root): Invalid input: expected object, received array"],
    ["an object whose one key holds an object", TopicDossier, '{"facts":{"x":1}}', "facts: Invalid input: expected array, received object"],
    ["a bare list of replacements", Placement, '[{"old":"a","new_block":"b1"}]', "(root): Invalid input: expected object, received array"],
    ["a bare list of two replacements", Placement, '[{"old":"a","new_block":"b1"},{"old":"c","new_block":"b2"}]', "(root): expected one object, received a list of 2 objects that repeat the keys old, new_block"],
  ] as const) {
    assertEquals(notOk(readStructured(schema, [text])).issues, [issue], name);
  }
  // an answer in the schema's own shape is read as before: whole, with words around it, or after a first try
  assertEquals(ok(readStructured(TopicDossier, ['{"gaps":["no one shows the setup"]}'])).gaps, ["no one shows the setup"]);
  assertEquals(ok(readStructured(TopicDossier, ['Here is the research: {"gaps":["no one shows the setup"]} That is all.'])).gaps, ["no one shows the setup"]);
  assertEquals(ok(readStructured(TopicDossier, ['{"gaps":["first"]}', '{"gaps":["second"]}'])).gaps, ["second"]);
  assertEquals(ok(readStructured(Placement, ['{"keep":["Footer"]}'])).keep, ["Footer"]);
});

Deno.test("parser: a key that appears in two objects takes the later object's value when they are put together", () => {
  const first = { brief: HEAD.brief, questions: HEAD.questions };
  const second = { config: HEAD.config, questions: [] };
  const got = ok(readStructured(IntakeBriefOutput, [`${j(first)}\n${j(second)}`]));
  assertEquals(got.questions, []);
  assertEquals(got.brief.product_name, "DailyGreens");
});

Deno.test("parser: a reading as written is used before one made from several, so a whole object keeps its own values", () => {
  // the whole object fits by itself: the fragment after it does not replace its questions
  const got = ok(readStructured(IntakeBriefOutput, [`${j(HEAD)}\n${j({ questions: [] })}`]));
  assertEquals(got.questions.length, 1);
});

Deno.test("parser: with one bad field in the main object and a fragment after it, the issues reported are the main object's", () => {
  const bad = { ...HEAD, brief: { ...HEAD.brief, price: { ...HEAD.brief.price, amount: "30% off" } } };
  const r = notOk(readStructured(IntakeBriefOutput, [`${j(bad)}\n${j({ claims: [] })}`]));
  assertEquals(r.issues.length, 1);
  assert(r.issues[0].startsWith("brief.price.amount:"), r.issues[0]);
  assertStringIncludes(r.shape, "2 top-level JSON values");
  assertStringIncludes(r.shape, "1) object {brief, config, questions}");
  assertStringIncludes(r.shape, "2) object {claims}");
});

Deno.test("parser: a fragment with fewer issues than the real answer does not hide the real answer's issues", () => {
  // five bad rows are five issues; the stray object is one (no claims key). The rows are what the rerun must fix.
  const rows = Array.from({ length: 5 }, () => ({ ...CLAIM, claim_type: "not a type" }));
  const r = notOk(readStructured(IntakeLedgerOutput, [`${j({ claims: rows })}\n${j({ note: "done" })}`]));
  assertEquals(r.issues.length, 5);
  assert(r.issues.every((i) => /^claims\.\d\.claim_type:/.test(i)), r.issues.join(" | "));
});

Deno.test("parser: a wrapper around an answer that is short a key reports the key, not the wrapper", () => {
  const short = { brief: HEAD.brief, config: HEAD.config };
  // a list of one: "expected an object, got a list" says nothing the rerun can fix; the object inside does
  const listed = notOk(readStructured(IntakeBriefOutput, [j([short])]));
  assertEquals(listed.issues.length, 1);
  assert(listed.issues[0].startsWith("questions: "), listed.issues[0]);
  assertEquals(listed.shape, "1 top-level JSON value: list of 1, first item object {brief, config}");
  // under one key: the same
  const keyed = notOk(readStructured(IntakeBriefOutput, [j({ answer: short })]));
  assertEquals(keyed.issues.length, 1);
  assert(keyed.issues[0].startsWith("questions: "), keyed.issues[0]);
  assertEquals(keyed.shape, "1 top-level JSON value: object {answer}");
  // the same short object written twice in a list: still the key, and the shape says it was a list
  const two = notOk(readStructured(IntakeBriefOutput, [j([short, short])]));
  assertEquals(two.issues.length, 1);
  assert(two.issues[0].startsWith("questions: "), two.issues[0]);
  assertEquals(two.shape, "1 top-level JSON value: list of 2, first item object {brief, config}");
  // a value with no object to take out of it is reported as what it is
  for (const bare of ["[]", "[1,2,3]", '"just a string"', "42", "null", "true"]) {
    const r = notOk(readStructured(IntakeBriefOutput, [bare]));
    assert(r.issues[0].startsWith("(root): "), `${bare}: ${r.issues[0]}`);
    assert(r.shape.startsWith("1 top-level JSON value: "), `${bare}: ${r.shape}`);
  }
});

Deno.test("parser: braces and escaped quotes inside strings do not split an object", () => {
  const brief = { ...HEAD.brief, one_line: 'A powder {not a pill} for "busy" adults }{', terms: "cancel any time \\ {really}" };
  const parts = [j({ brief }), j({ config: HEAD.config, questions: HEAD.questions })];
  const got = ok(readStructured(IntakeBriefOutput, [parts.join(" ")]));
  assertEquals(got.brief.one_line, 'A powder {not a pill} for "busy" adults }{');
  assertEquals(got.brief.terms, "cancel any time \\ {really}");
});

Deno.test("parser: an answer with no JSON at all is a wrong-shape answer, never an exception", () => {
  for (const blocks of [["I could not write the brief."], [""], [], ["   \n  "]]) {
    const r = notOk(readStructured(IntakeBriefOutput, blocks));
    assertEquals(r.issues, ["(root): the answer held no JSON object"]);
    assertEquals(r.shape, "no JSON value found");
    assertEquals(r.stoppedAt, null);
  }
  assertEquals(jsonCandidates(["I could not write the brief."]), []);
});

Deno.test("parser: JSON with a mistake in it is reported as that, with where reading stopped and never the text", () => {
  const whole = j(HEAD);
  // a comma before the closing brace: every key is there, and none of it can be read
  const trailing = `${whole.slice(0, -1)},}`;
  const comma = notOk(readStructured(IntakeBriefOutput, [trailing]));
  assertEquals(comma.issues, [`(root): the answer is not valid JSON: it could not be read past character ${trailing.length - 1} of ${trailing.length}`]);
  assertEquals(comma.shape, `no JSON value could be read: ${trailing.length} characters, the first { or [ at character 0, reading stopped at character ${trailing.length - 1}`);
  assertEquals(comma.stoppedAt, trailing.length - 1);

  // a quote inside a string that was not escaped, the usual way a long answer breaks
  const quoted = whole.replace("A once-a-day greens powder", 'A "once-a-day" greens powder');
  const at = quoted.indexOf('"once-a-day') + 1;
  const quote = notOk(readStructured(IntakeBriefOutput, [quoted]));
  assertEquals(quote.stoppedAt, at);
  assertEquals(quote.issues, [`(root): the answer is not valid JSON: it could not be read past character ${at} of ${quoted.length}`]);
  for (const text of [quote.issues[0], quote.shape]) assert(!text.includes("once-a-day") && !text.includes("DailyGreens"), text);

  // positions are counted in the answer's text as it arrived: words and space before the brace are counted too
  const led = notOk(readStructured(IntakeBriefOutput, ['  Here it is:\n{"brief":{},}']));
  assertEquals(led.shape, "no JSON value could be read: 27 characters, the first { or [ at character 14, reading stopped at character 26");
  assertEquals('  Here it is:\n{"brief":{},}'[26], "}");

  // an object that never closes, and braces that are not JSON
  const open = notOk(readStructured(IntakeBriefOutput, [whole.slice(0, 300)]));
  assertEquals(open.issues, ["(root): the answer is not valid JSON: it could not be read past character 300 of 300"]);
  const words = notOk(readStructured(IntakeBriefOutput, ['{not json} and {"half": ']));
  assertEquals(words.issues, ["(root): the answer is not valid JSON: it could not be read past character 1 of 24"]);
  // a mistake the parser names no place for is still reported as broken JSON
  const noPlace = notOk(readStructured(IntakeBriefOutput, ['{"brief":NaN}']));
  assertEquals(noPlace.issues, ["(root): the answer is not valid JSON"]);
  assertEquals(noPlace.shape, "no JSON value could be read: 13 characters, the first { or [ at character 0");
  assertEquals(noPlace.stoppedAt, null);

  // a brace that never closes before the answer hides the answer: it is rerun, and the note points at that brace.
  // Looking inside an unclosed brace would also offer the inner objects of a broken answer as answers, so it is not done
  const stray = notOk(readStructured(IntakeBriefOutput, [`The object opens with { as asked.\n${whole}`]));
  assertEquals(stray.issues, [`(root): the answer is not valid JSON: it could not be read past character 24 of ${whole.length + 34}`]);
  assertEquals(stray.shape, `no JSON value could be read: ${whole.length + 34} characters, the first { or [ at character 22, reading stopped at character 24`);
});

Deno.test("parser: what the shape says and what the issues say agree when a block is a list or a bare value", () => {
  const list = notOk(readStructured(IntakeBriefOutput, ['["a","b"]', "done"]));
  assertEquals(list.issues, ["(root): Invalid input: expected object, received array"]);
  assertEquals(list.shape, "1 top-level JSON value: list of 2");
  const bare = notOk(readStructured(IntakeBriefOutput, ['"just a string"', "done"]));
  assertEquals(bare.issues, ["(root): Invalid input: expected object, received string"]);
  assertEquals(bare.shape, "1 top-level JSON value: string");
  const lists = notOk(readStructured(IntakeBriefOutput, ["[1,2]", "[3,4]"]));
  assertEquals(lists.shape, "2 top-level JSON values: 1) list of 2; 2) list of 2");
});

Deno.test("parser: a schema check that throws on a candidate is not an exception either", () => {
  const Throws = z.object({ a: z.number() }).refine(() => {
    throw new Error("refinement blew up");
  });
  const r = notOk(readStructured(Throws, ['{"a":1}']));
  assertEquals(r.issues, ["(root): the answer held no JSON object"]);
});

Deno.test("parser: candidates come as written first (later objects before earlier), then the made ones, each once", () => {
  assertEquals(jsonCandidates(['{"a":1}\n{"b":2}']), [{ b: 2 }, { a: 1 }, { a: 1, b: 2 }]);
  // the wrapper's inner object and the list's only element follow the value as written
  assertEquals(jsonCandidates(['{"result":{"a":1}}']), [{ result: { a: 1 } }, { a: 1 }]);
  assertEquals(jsonCandidates(['[{"a":1}]']), [[{ a: 1 }], { a: 1 }]);
  // an object with two keys is not a wrapper
  assertEquals(jsonCandidates(['{"x":{"a":1},"y":2}']), [{ x: { a: 1 }, y: 2 }]);
  // the objects of a list of two are read together and never one by one; items that hold nothing are passed over
  assertEquals(jsonCandidates(['[{"a":1},{"b":2}]']), [[{ a: 1 }, { b: 2 }], { a: 1, b: 2 }]);
  assertEquals(jsonCandidates(['Here: [{"a":1},{"b":2}] done']), [[{ a: 1 }, { b: 2 }], { a: 1, b: 2 }]);
  assertEquals(jsonCandidates(['[{"a":1},[],"text",7,null]']), [[{ a: 1 }, [], "text", 7, null], { a: 1 }]);
  // a key written in two items, or a list with something in it beside the object: nothing is made from the list
  assertEquals(jsonCandidates(['[{"a":1},{"a":2}]']), [[{ a: 1 }, { a: 2 }]]);
  assertEquals(jsonCandidates(['[{"a":1},[{"b":2}]]']), [[{ a: 1 }, [{ b: 2 }]]]);
  // a list of one with words around it is read as before: its object is found in the text
  assertEquals(jsonCandidates(['Here: [{"a":1}] done']), [{ a: 1 }]);
  // a list of two or more is one value wherever it stands in the text: beside an object its items are still no candidates
  assertEquals(jsonCandidates(['{"z":0} then [{"a":1},{"a":2}]']), [[{ a: 1 }, { a: 2 }], { z: 0 }]);
  assertEquals(jsonCandidates(['{"z":0} then [{"a":1},{"b":2}]']), [[{ a: 1 }, { b: 2 }], { z: 0 }, { a: 1, b: 2 }, { z: 0, a: 1, b: 2 }]);
  // two lists: each put together, the later one first, then both as one
  assertEquals(jsonCandidates(['[{"a":1},{"b":2}] then [{"c":3},{"d":4}]']), [[{ c: 3 }, { d: 4 }], [{ a: 1 }, { b: 2 }], { c: 3, d: 4 }, { a: 1, b: 2 }, { a: 1, b: 2, c: 3, d: 4 }]);
  // a bracket that opens no list of objects is ordinary text: what stands inside it is read as before
  assertEquals(jsonCandidates(['see [note] and [x: {"a":1}] and [{"b":2}']), [{ b: 2 }, { a: 1 }, { a: 1, b: 2 }]);
  assertEquals(jsonCandidates(['[{"a":1},]']), [{ a: 1 }]);
  // a list of several objects with a comma or its last bracket wrong is the list of those objects
  assertEquals(jsonCandidates(['[{"a":1},{"a":2},]']), [[{ a: 1 }, { a: 2 }]]);
  assertEquals(jsonCandidates(['[{"a":1},{"a":2}']), [[{ a: 1 }, { a: 2 }]]);
  assertEquals(jsonCandidates(['Here: [{"a":1} {"b":2},,] done']), [[{ a: 1 }, { b: 2 }], { a: 1, b: 2 }]);
  // one that cannot be read (an object in it does not read, or words stand among them) is not read at all; the reading goes on after it when it closes
  assertEquals(jsonCandidates(['[{"a":1},{"a":},{"c":3}]']), []);
  assertEquals(jsonCandidates(['x [ {"a":1} , {"b":2} oops ] {"c":3}']), [{ c: 3 }]);
  assertEquals(jsonCandidates(['x [ {"a":1} , {"b":2} oops {"c":3}']), []);
  assertEquals(jsonCandidates(["[1,2,3]"]), [[1, 2, 3]]);
  // the same object written twice is one candidate, and putting the two together adds nothing new
  assertEquals(jsonCandidates(['{"a":1}', '{"a":1}']), [{ a: 1 }]);
});

Deno.test("parser: a __proto__ key in an answer is dropped when objects are put together", () => {
  const got = jsonCandidates(['{"a":1}\n{"__proto__":{"polluted":true},"b":2}']);
  const merged = got[got.length - 1] as Record<string, unknown>;
  assertEquals(Object.keys(merged).sort(), ["a", "b"]);
  assertEquals(({} as Record<string, unknown>).polluted, undefined);
});

Deno.test("shape: says how many values and the key names of each, never a value, and stays short", () => {
  assertEquals(answerShape([]), "no JSON value found");
  assertEquals(answerShape([{ brief: { secret: "the value" }, config: {}, questions: [] }]), "1 top-level JSON value: object {brief, config, questions}");
  assertEquals(answerShape([[{ a: 1 }]]), "1 top-level JSON value: list of 1, first item object {a}");
  assertEquals(answerShape(["text", null, 3]), "3 top-level JSON values: 1) string; 2) null; 3) number");
  const wide = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`key_${i}_${"x".repeat(80)}`, "the value"]));
  const many = Array.from({ length: 20 }, () => wide);
  const s = answerShape(many);
  assert(s.length <= 400, String(s.length));
  assertStringIncludes(s, "20 top-level JSON values");
  assert(!s.includes("the value"));
  // long key names are cut and the whole description is cut: the key list of a wide object says how many it left out
  assertStringIncludes(answerShape([wide]), `key_0_${"x".repeat(34)},`);
  assert(answerShape([wide]).length <= 400);
  const forty = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 1]));
  assertStringIncludes(answerShape([forty]), "k11, and 28 more}");
  assert(!answerShape([{ ["a\nb\u0000c"]: 1 }]).includes("\n"));
});

Deno.test("shape: the logged error keeps the shape whole inside the limit, and the console line is one bounded line", () => {
  const issues = Array.from({ length: 5 }, (_, i) => `brief.field_${i}: ${"expected a number, received words ".repeat(12)}`);
  const shape = answerShape([{ brief: {}, config: {}, questions: [] }, { claims: [] }]);
  const e = new InvalidOutputError(issues, "{}", shape);
  const logged = loggedShapeError(e);
  assert(e.message.length > LOGGED_ERROR_MAX_CHARS);
  assert(logged.length <= LOGGED_ERROR_MAX_CHARS);
  assert(logged.endsWith(` | answer shape: ${shape}`), logged.slice(-120));
  assert(logged.startsWith("structured output failed validation: brief.field_0"));
  // the error a step sees is the issues alone: the shape is for the log
  assert(!e.message.includes("answer shape"));
  assertEquals(loggedShapeError(new InvalidOutputError(["a: bad"], "{}")), "structured output failed validation: a: bad");

  const text = `START${"a".repeat(3000)}\nmiddle\n${"z".repeat(3000)}END`;
  const line = wrongShapeLine("intake.brief_config_questions", shape, text);
  assert(!line.includes("\n"));
  assertStringIncludes(line, "purpose=intake.brief_config_questions");
  assertStringIncludes(line, `shape=[${shape}]`);
  assertStringIncludes(line, "text=START");
  assert(line.endsWith("END"));
  assert(!line.includes("middle"));
  assert(line.length <= EXCERPT_HEAD_CHARS + EXCERPT_TAIL_CHARS + shape.length + 200, String(line.length));
  assertStringIncludes(wrongShapeLine("p", "s", "short answer"), "text=short answer");

  // where reading the answer stopped is shown with the text around it, when the two ends would not show it
  const near = wrongShapeLine("intake.brief_config_questions", shape, text, text.indexOf("middle"));
  assertStringIncludes(near, ` near=[${"a".repeat(EXCERPT_NEAR_CHARS - 1)} middle ${"z".repeat(EXCERPT_NEAR_CHARS - 7)}] text=START`);
  assert(!near.includes("\n"));
  assertEquals(near.length, line.length + " near=[]".length + 2 * EXCERPT_NEAR_CHARS);
  assertEquals(wrongShapeLine("intake.brief_config_questions", shape, text, null), line);
  assert(!wrongShapeLine("p", "s", "short answer", 3).includes("near=["));
  // a place past the end, or at the very start, is still one bounded line
  assert(wrongShapeLine("p", "s", text, text.length).endsWith("END"));
  assertStringIncludes(wrongShapeLine("p", "s", text, 0), ` near=[START${"a".repeat(EXCERPT_NEAR_CHARS - 5)}] `);
});

Deno.test("shape: what is logged is a string the database takes, whatever was cut", () => {
  // half of a surrogate pair is refused when a row is written: a cut through an emoji must not leave one
  assertEquals(wellFormed("plain"), "plain");
  assertEquals(wellFormed("whole \u{1F600} pair"), "whole \u{1F600} pair");
  assertEquals(wellFormed("cut \ud83d"), "cut \ufffd");
  assertEquals(wellFormed("\ude00 cut"), "\ufffd cut");
  assertEquals(wellFormed("\ud83d\ud83d\ude00\ude00"), "\ufffd\u{1F600}\ufffd");
  const key = `${"k".repeat(39)}\u{1F600}`;
  assertEquals(answerShape([{ [key]: 1 }]), `1 top-level JSON value: object {${"k".repeat(39)}\ufffd}`);
  assertEquals(answerShape([[{ [key]: 1 }, { b: 2 }]]), `1 top-level JSON value: list of 2, first item object {${"k".repeat(39)}\ufffd}`);
  // the logged error is cut at its limit: wherever the cut falls in a run of emoji, the row can be stored
  let replaced = 0;
  for (const name of ["a", "ab"]) {
    const logged = loggedShapeError(new InvalidOutputError([`${name}: ${"\u{1F600}".repeat(600)}`], "{}", "1 top-level JSON value: object {a}"));
    assertEquals(logged.length, LOGGED_ERROR_MAX_CHARS);
    encodeURIComponent(logged); // throws on half a pair
    assert(logged.endsWith(" | answer shape: 1 top-level JSON value: object {a}"));
    if (logged.includes("\ufffd")) replaced += 1;
  }
  assertEquals(replaced, 1, "one of the two cuts fell inside a pair");
});
