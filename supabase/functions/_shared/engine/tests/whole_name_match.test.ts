// The product's name with a word such as "the" in front ("the 24-hour website", from a stored brief, the brief form or
// a model that missed the intake rule) is found in copy that says "a 24-hour website" or "your 24-hour website", by
// every check that looks for the name: the opening rules, the product's share of an organic post, the revision guard
// and the promise checks. Each check gives the same answer for "the 24-hour website" as for "24-hour website".
import { assert, assertEquals } from "@std/assert";
import type { Block, Section } from "../schemas/draft.ts";
import type { RevisionOutput } from "../schemas/review.ts";
import { evaluateGates, openingMatches, productNameKey } from "../tells.ts";
import { productNameForms, reconcileRevision } from "../draft/review.ts";
import { promiseEarly, promiseGap } from "../steps/mechanical.ts";
import { FORMATS } from "../formats/index.ts";

const b = (id: string, text: string): Block => ({ id, type: "paragraph", text, items: null, meta: null });
const s = (section_id: string, blocks: Block[]): Section => ({ section_id, title: null, blocks });
const revision = (sections: Section[]): RevisionOutput => ({ sections, changes: [], untouched_confirmed: [] } as unknown as RevisionOutput);
const BARE = "24-hour website";
const WITH_ARTICLE = "the 24-hour website";

Deno.test("name match: a leading the, a, an or your is left off the product's name, unless one word would be left", () => {
  assertEquals(productNameKey(WITH_ARTICLE), BARE);
  assertEquals(productNameKey("The 24-hour website"), BARE);
  assertEquals(productNameKey("Your  done-for-you website "), "done-for-you website");
  assertEquals(productNameKey("An Hour A Day Plan"), "hour a day plan");
  assertEquals(productNameKey(BARE), BARE);
  assertEquals(productNameKey("Command Center by Legiit"), "command center by legiit");
  assertEquals(productNameKey("The System"), "the system", "one word left would match the reader's own system");
  assertEquals(productNameKey("Theory Course"), "theory course", "a word that starts with the letters of an article is kept");
  assertEquals([productNameKey(""), productNameKey("   "), productNameKey(null), productNameKey(undefined)], ["", "", "", ""]);
});

Deno.test("name match: the opening rules count the name as said when the copy puts another word in front of it", () => {
  const opening = ["Your 24-hour website goes live tomorrow morning.", "It runs on our hosting for a year."];
  const unintroduced = (name: string) => openingMatches(opening, { productName: name, all: true }).filter((m) => m.tell === "unintroduced_product").map((m) => m.match);
  assertEquals(unintroduced(WITH_ARTICLE), []);
  assertEquals(unintroduced(BARE), []);
  assertEquals(unintroduced("Web Design 2"), ["It runs"], "a name the opening never says still leaves 'It runs' unintroduced");

  const lean = ["A 24-hour website puts your top ten on one page.", "Nothing to install."];
  const unnamed = (name: string) => openingMatches(lean, { productName: name, all: true }).filter((m) => m.tell === "unnamed_thing").map((m) => m.match);
  assertEquals(unnamed(WITH_ARTICLE), []);
  assertEquals(unnamed(BARE), []);
  assertEquals(unnamed("Web Design 2"), ["your top ten"], "the control: with the name unsaid, the thing is leaned on before it is named");
});

Deno.test("name match: the organic post's share before the product is named is the same with or without the article", () => {
  const filler = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1} tells the trouble of a shop owner with no site at all.`).join(" ");
  const post = [s("lead_in", [b("lead_in-1", filler(3))]), s("main", [b("main-1", `So I build you a 24-hour website for $399. ${filler(18)}`)]), s("cta", [b("cta-1", "The link is in the first comment.")])];
  const share = (name: string) => evaluateGates(post, FORMATS.organic_social, { productName: name }).outcomes.find((o) => o.gate === "organic_social.product_first_share>=0.3")?.actual[0];
  const bare = share(BARE);
  assert(typeof bare === "number" && bare > 0 && bare < 0.3, `the bare name is found early: ${bare}`);
  assertEquals(share(WITH_ARTICLE), bare);
  assertEquals(share("Web Design 2"), 1, "a name the post never says leaves the share at 1");
});

Deno.test("name match: the revision guard finds the product's introduction under another word and keeps it", () => {
  assertEquals(productNameForms(WITH_ARTICLE), [BARE]);
  assertEquals(productNameForms("The Copy Chief by Legiit"), ["copy chief by legiit", "copy chief"]);
  assertEquals(productNameForms("The System"), ["the system"]);
  const intro = b("main-1", "Your 24-hour website goes live tomorrow, hosted for a year.");
  const rest = b("main-2", "You get two rounds of changes in the first month.");
  const was = [s("main", [intro, rest])];
  const cut = (name: string) => reconcileRevision(was, revision([s("main", [rest])]), [], [], undefined, { productName: name }).productKept;
  assertEquals(cut(WITH_ARTICLE), ["main-1"]);
  assertEquals(cut(BARE), ["main-1"]);
});

Deno.test("name match: the promise checks read the name under another word, and a sentence that opens on the name is about the product", () => {
  const social = FORMATS.organic_social;
  const promise = "rankings on keywords that bring paying customers";
  // a sentence that opens on the product, with or without the article in the copy, is not the promise said to the reader
  const onProduct = [s("main", [b("main-1", "The 24-hour website gets you rankings on keywords that bring paying customers.")])];
  for (const names of [[BARE], [WITH_ARTICLE]]) assert(promiseGap(onProduct, social, promise, names), `opens on the name: ${names}`);
  const toReader = [s("main", [b("main-1", "You get rankings on keywords that bring paying customers from the 24-hour website.")])];
  for (const names of [[BARE], [WITH_ARTICLE]]) assertEquals(promiseGap(toReader, social, promise, names), null, `said to the reader: ${names}`);
  assertEquals(promiseGap(toReader, social, promise, ["   "]), null, "a blank name never makes every sentence open on the product");

  // the promise said two paragraphs before the product is named as "a 24-hour website"
  const piece = [
    s("lead_in", [b("lead_in-1", "How many calls did your shop miss last month?"), b("lead_in-2", "Once your shop shows up, you get rankings on keywords that bring paying customers.")]),
    s("main", [b("main-1", "Most owners hear about it from a friend who searched and found the shop down the road."), b("main-2", "Then a quote for a site comes back at $3,000 and six weeks."), b("main-3", "So I build you a 24-hour website for $399, hosted for a year.")]),
  ];
  const bare = promiseEarly(piece, social, promise, [BARE]);
  assert(bare?.note.includes("before the product is named in paragraph 5"), bare?.note ?? "no note");
  assertEquals(promiseEarly(piece, social, promise, [WITH_ARTICLE]), bare);
});
