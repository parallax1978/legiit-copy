/**
 * The offer's label is not the product's name. offers.name is what the app files an offer under: the user's working
 * title ("Web Design 2" was a second try at the same offer) or one the app makes from the first words typed. Intake
 * version 23 showed it as the offer's name and addressed both calls to it, with no rule for where brief.product_name
 * comes from, and a build wrote the label as the product's name while listing the real name among its own unknowns.
 * From version 24 every intake message calls the label a label and carries that rule beside it. The rule is in the user
 * message because the system text a call receives is the published row's, while the user message is always the
 * deployed code's; the system text stays version 23's.
 */
import { assert, assertEquals, assertStringIncludes, assertThrows } from "@std/assert";
import { promptJsonSchema } from "../llm.ts";
import v23 from "../prompts/intake.v23.ts";
import v24, {
  CALL_1_TASK,
  CALL_1_TASK_V23,
  CALL_2_TASK,
  type IntakeArgs,
  LABEL_IN_ROWS,
  LABEL_IS,
  LABEL_RULE,
  NO_SOURCES,
  NO_SOURCES_V23,
  PLAIN_NAME_EXAMPLE,
  shapeRetryNote,
  withLabel,
} from "../prompts/intake.v24.ts";
import { resolvePrompt } from "../prompts/types.ts";
import { IntakeBriefOutput, IntakeLedgerOutput, OfferBrief } from "../schemas/brief.ts";
import { makeIntakeStep, prepareSources, type RawSource } from "../steps/intake.ts";
import type { StepContext } from "../steps/types.ts";
import { openingMatches } from "../tells.ts";
import { productNameForms } from "../draft/review.ts";
import { normalizeQuote } from "../draft/ledger.ts";
import { BRIEF, fakeCall, fakeCtx, INTAKE } from "./brief_fixtures.ts";

const LABEL = "Web Design 2";
const OFFER_ID = "offer-2";

/** What the build of 2026-12-10 stored for that offer: the label as the name, and the name among the unknowns. */
const STORED_BRIEF = {
  ...BRIEF,
  product_name: LABEL,
  one_line: "A $399 website design service for a local business, delivered in 24 hours with a year of hosting and minor changes.",
  unknowns: [`The product's name as sold to buyers (the offer is labeled "${LABEL}")`],
};

const offer = (over: Record<string, unknown> = {}) =>
  ({ id: OFFER_ID, name: LABEL, brief: {}, audience: null, price: null, guarantee: null, positioning: null, ...over }) as unknown as StepContext["offer"];

const SETUP = { product_sentence: "$399 Website Design For Local Business Delivered in 24 hours", speaker_name: "Dana Reyes", reader: "Local business owner without a website" };

const RAW: RawSource[] = [
  { id: "typed-1", kind: "text", url: null, title: "Typed description", extracted_text: "A brand new website, designed and turned over fully hosted within 24 hours. $399 with a year of hosting." },
  { id: "page-1", kind: "url", url: "https://example.com/web-design", title: "Web Design", extracted_text: "We build websites for local businesses." },
];
const { sources: SOURCES } = prepareSources(RAW);

/** The brief call 1 wrote, as the ledger call is shown it. */
const WRITTEN = { ...BRIEF, product_name: "24-hour website", unknowns: ["The product has no name on file"] };

const brief = (over: Partial<IntakeArgs> = {}): IntakeArgs => ({ phase: "brief", sources: SOURCES, truncatedCount: 0, ...over });
const ledger = (over: Partial<IntakeArgs> = {}): IntakeArgs => ({ phase: "ledger", sources: SOURCES, truncatedCount: 0, brief: WRITTEN, compact: { rowCap: 80, quoteWords: 30, retry: false }, ...over });

/** The situations a message is built in: a first build, a rebuild over the stored brief, no source, a rerun. */
function cases(): [string, StepContext, IntakeArgs][] {
  const first = fakeCtx({ offer: offer({ setup: SETUP }) });
  const rebuild = fakeCtx({ offer: offer({ setup: SETUP, brief: STORED_BRIEF, audience: "Local business owner without a website" }) });
  const bare = fakeCtx({ offer: offer() });
  return [
    ["first build, call 1", first, brief()],
    ["first build, call 2", first, ledger()],
    ["rebuild, call 1", rebuild, brief()],
    ["rebuild, call 2", rebuild, ledger()],
    ["no source, call 1", bare, brief({ sources: [] })],
    ["no source, call 2", bare, ledger({ sources: [] })],
    ["call 1 rerun for its shape", first, brief({ retryNote: shapeRetryNote(["brief.price.amount: expected number, received string"], "brief") })],
    ["call 2 cut to fewer rows", first, ledger({ compact: { rowCap: 50, quoteWords: 20, retry: true } })],
  ];
}

/** The message with the material it quotes taken out: the notes, the setup answers, the sources, the brief, the ledger. */
function withoutData(message: string): string {
  return message.replace(/<(user_brief|setup|sources|brief|existing_ledger|questions)\b[^>]*>[\s\S]*?<\/\1>/g, "");
}

const count = (text: string, part: string) => text.split(part).length - 1;

Deno.test("name: the intake step imports version 24, and sends the rule in the user message beside version 23's system text", async () => {
  const step = await Deno.readTextFile(new URL("../steps/intake.ts", import.meta.url));
  assertEquals([...step.matchAll(/from "\.\.\/prompts\/intake\.v(\d+)\.ts"/g)].map((m) => Number(m[1])), [24]);
  assertEquals(v24.version, 24);
  assertEquals(v24.system, v23.system);

  // what the step sends with no published row: version 23's system text, and the rule in both user messages
  const model = fakeCall(() => INTAKE);
  await makeIntakeStep({ call: model.call, loadSources: () => Promise.resolve(RAW) })(fakeCtx({ offer: offer({ setup: SETUP }) }));
  assertEquals(model.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.ledger"]);
  for (const c of model.calls) {
    assertEquals(c.system, v23.system);
    assertStringIncludes(c.user, `<offer id="${OFFER_ID}" label="${LABEL}">`);
    assertStringIncludes(c.user, `\n${LABEL_IS}\n${LABEL_RULE}\n`);
    assert(!c.system.includes(LABEL), "the system text never holds an offer's label");
  }
  assertStringIncludes(model.calls[0].user, `<task>\nCall 1 of 2 for the offer labeled "${LABEL}"${CALL_1_TASK}\n${LABEL_IS}\n${LABEL_RULE}\n`);
  assertStringIncludes(model.calls[1].user, `<task>\nCall 2 of 2 for the offer labeled "${LABEL}"${CALL_2_TASK}\n${LABEL_IS}\n${LABEL_RULE}\n${LABEL_IN_ROWS}\n`);

  // with a published row its system text is what the model receives, and the rule still arrives with the user message
  const published = { intake: { id: "pv-23", version: 23, template: "THE PUBLISHED SYSTEM TEXT", model: "fake-model", effort: "medium", max_tokens: 12000 } };
  const ctx = fakeCtx({ offer: offer({ setup: SETUP }), promptVersions: published });
  assertEquals(resolvePrompt(ctx, v24).system, "THE PUBLISHED SYSTEM TEXT");
  const live = fakeCall(() => INTAKE);
  await makeIntakeStep({ call: live.call, loadSources: () => Promise.resolve(RAW) })(ctx);
  for (const c of live.calls) {
    assertEquals(c.system, "THE PUBLISHED SYSTEM TEXT");
    assertStringIncludes(c.user, `\n${LABEL_IS}\n${LABEL_RULE}\n`);
  }
});

Deno.test("name: the system text says nothing of where product_name comes from, and its one 'offer's name' is the label the message names", () => {
  const system = v24.system;
  // the brief's field list names product_name and nothing about its source: no instruction to take it from the offer's name
  const fieldLines = system.split("\n").filter((l) => l.includes("product_name"));
  assert(fieldLines.length > 0);
  for (const l of fieldLines) assert(!/offer'?s? name|\blabel/i.test(l.slice(0, l.indexOf("one_line") > 0 ? l.indexOf("one_line") : l.length)), l.slice(0, 120));
  // the one place it speaks of the offer's name is its opening, which the user message answers in one sentence
  assertEquals(count(system.toLowerCase(), "offer's name") + count(system.toLowerCase(), "offer name"), 1);
  assert(system.startsWith("You are the intake editor for a direct response copy engine. From an offer's name, the user's own notes"));
  assertStringIncludes(LABEL_IS, "Where your instructions speak of the offer's name, they mean this label.");
});

Deno.test("name: every message calls the label a label, in the offer tag, the stand-in line and the task line of both calls", () => {
  for (const [name, ctx, args] of cases()) {
    const user = v24.user(ctx, args);
    const call = args.phase === "brief" ? 1 : 2;
    assert(user.startsWith(`<offer id="${OFFER_ID}" label="${LABEL}">\n`), name);
    const { task } = { task: user.slice(user.lastIndexOf("<task>\n")) };
    const lines = task.split("\n");
    assertEquals(lines[1], `Call ${call} of 2 for the offer labeled "${LABEL}"${call === 1 ? CALL_1_TASK : CALL_2_TASK}`, name);
    assertEquals(lines.slice(2, call === 1 ? 4 : 5), call === 1 ? [LABEL_IS, LABEL_RULE] : [LABEL_IS, LABEL_RULE, LABEL_IN_ROWS], name);
    if (!args.sources.length) assertStringIncludes(user, `\n${NO_SOURCES}\n</sources>`, name);
    // outside what the message quotes, the label stands only where it is called a label
    const rest = withoutData(user);
    const asLabel = count(rest, `label="${LABEL}"`) + count(rest, `the offer labeled "${LABEL}"`);
    assertEquals(asLabel, 2, name);
    assertEquals(count(rest, LABEL), asLabel, name);
  }
});

Deno.test("name: no message addresses the task by the label as if it were the product's name", () => {
  for (const [name, ctx, args] of cases()) {
    const user = v24.user(ctx, args);
    const old = v23.user(ctx, args);
    // version 23 did: the attribute, the task lines and the stand-in line
    if (args.sources.length === 0) assertStringIncludes(old, NO_SOURCES_V23, name);
    assertStringIncludes(old, `<offer id="${OFFER_ID}" name="${LABEL}">`, name);
    assertStringIncludes(old, `of 2 for "${LABEL}":`, name);
    // version 24 does none of it
    assert(!user.includes(`name="${LABEL}"`), name);
    assert(!user.includes(`for "${LABEL}"`), name);
    assert(!user.includes("work from the offer name"), name);
    assert(!/\boffer name\b/i.test(withoutData(user)), name);
  }
  // a stored brief that copied the label is shown as the data it is, and the rule says what it is worth
  const [, rebuildCtx, rebuildArgs] = cases()[2];
  const rebuild = v24.user(rebuildCtx, rebuildArgs);
  assertStringIncludes(rebuild, `"product_name": "${LABEL}"`);
  assertStringIncludes(rebuild, "A product_name in <user_brief> that only repeats the label is the label again");
});

Deno.test("name: version 24's message is version 23's but for the offer tag, the stand-in line, the task line and the label lines after it", () => {
  for (const [name, ctx, args] of cases()) {
    const call = args.phase === "brief" ? 1 : 2;
    const a = v23.user(ctx, args).split("\n");
    const b = v24.user(ctx, args).split("\n");
    const at = a.findIndex((l) => l.startsWith(`Call ${call} of 2 for "${LABEL}"`));
    assert(at > 0, name);
    assertEquals(b.findIndex((l) => l.startsWith(`Call ${call} of 2 for the offer labeled "${LABEL}"`)), at, name);
    const added = call === 1 ? [LABEL_IS, LABEL_RULE] : [LABEL_IS, LABEL_RULE, LABEL_IN_ROWS];
    assertEquals(b.length, a.length + added.length, name);
    for (let i = 0; i < at; i++) {
      if (i === 0) {
        assertEquals([a[0], b[0]], [`<offer id="${OFFER_ID}" name="${LABEL}">`, `<offer id="${OFFER_ID}" label="${LABEL}">`], name);
      } else if (a[i] === NO_SOURCES_V23) {
        assertEquals(b[i], NO_SOURCES, name);
      } else {
        assertEquals(b[i], a[i], `${name}, line ${i}`);
      }
    }
    assertEquals(a[at], `Call ${call} of 2 for "${LABEL}"${call === 1 ? CALL_1_TASK_V23 : CALL_2_TASK}`, name);
    assertEquals(b[at], `Call ${call} of 2 for the offer labeled "${LABEL}"${call === 1 ? CALL_1_TASK : CALL_2_TASK}`, name);
    assertEquals(b.slice(at + 1, at + 1 + added.length), added, name);
    assertEquals(b.slice(at + 1 + added.length), a.slice(at + 1), name);
  }
});

Deno.test("name: the rule says where the name comes from, when the label counts, and what stands in for a name, in plain words", () => {
  for (
    const part of [
      "brief.product_name is the name buyers see, as the user's notes, the setup answers or a source give it.",
      "The offer's label counts as that name only when it reads as a brand or product name a buyer would see and nothing in the notes or sources names the product otherwise.",
      "a description, a category, a working title",
      'a draft marker ("test", "v2"), a numbered attempt ("landing page 3")',
      "or when it repeats the first words of the user's own description of the product (a name those words hold is still the name, because the description gives it)",
      "brief.product_name is the plain thing sold, in two to five words, as the buyer would call it, with no brand invented",
      'That plain name has no word such as the, a, an or your in front of it, and a capital letter only where the word would have one in the middle of a sentence ("24-hour website", not "the 24-hour website" or "24-Hour Website"), so that copy that says "a 24-hour website" or "your 24-hour website" still says the name.',
      "brief.unknowns says the product has no name on file, without quoting the label",
      "The name is never a blocking question.",
    ]
  ) assertStringIncludes(LABEL_RULE, part);
  assertStringIncludes(LABEL_IN_ROWS, "The offer's label is not a source: no row is written from it.");
  for (const text of [LABEL_IS, LABEL_RULE, LABEL_IN_ROWS, NO_SOURCES, CALL_1_TASK, CALL_2_TASK]) {
    assert(/^[\x20-\x7e]+$/.test(text), text.slice(0, 80)); // plain text: no dash used as punctuation, no emoji
    assert(!/#\w/.test(text), text.slice(0, 80));
    assert(!text.includes("--"), text.slice(0, 80));
  }
});

Deno.test("name: the plain name the rule shows has no article in front, so the checks that look for the product in the copy find it however the copy says it", () => {
  // the rule's example is this constant, and it is shown with the forms it must not take
  assertStringIncludes(LABEL_RULE, `("${PLAIN_NAME_EXAMPLE}", not "the ${PLAIN_NAME_EXAMPLE}" or "24-Hour Website")`);
  assert(!/^(?:the|a|an|your)\s/i.test(PLAIN_NAME_EXAMPLE), PLAIN_NAME_EXAMPLE);
  assert(!LABEL_RULE.includes("as it would stand in the middle of a sentence"));
  // copy that introduces the product with a word in front of its name, then says what it does: the opening's
  // unintroduced-product rule (owner tell 18, counted toward Gate D) sees it named before "It runs", and the
  // revision's guard on the product's introduction finds the name in that sentence. With "the 24-hour website" as
  // the name, the first two openings read as leaning on a product they never named.
  for (const intro of ["My team builds you a 24-hour website for $399.", "Your 24-hour website is built by my team for $399.", "The 24-hour website is my team building yours for $399."]) {
    const opening = ["Most local shops lose the call before the phone rings.", `${intro} It runs on our hosting for a year.`, "You pay once."];
    assertEquals(openingMatches(opening, { productName: PLAIN_NAME_EXAMPLE, all: true }).filter((m) => m.tell === "unintroduced_product"), [], intro);
    assert(productNameForms(PLAIN_NAME_EXAMPLE).some((f) => normalizeQuote(intro).includes(f)), intro);
  }
});

Deno.test("name: a label a pattern replace would misread is escaped in the tag and left as written in the task line, as version 23 left it", () => {
  for (const label of ['Cash $& Carry $1 "v2"', "Price <draft> & more", "A\\B {today}"]) {
    const ctx = fakeCtx({ offer: offer({ name: label }) });
    for (const args of [brief(), ledger(), brief({ sources: [] })]) {
      const user = v24.user(ctx, args);
      const old = v23.user(ctx, args);
      const escaped = old.slice(old.indexOf(' name="') + 7, old.indexOf('">'));
      assertStringIncludes(user, `<offer id="${OFFER_ID}" label="${escaped}">\n`);
      assertStringIncludes(old, `of 2 for "${label}":`);
      assertStringIncludes(user, `of 2 for the offer labeled "${label}":`);
    }
  }
});

Deno.test("name: a message that does not hold what version 23 put where the label goes is an error, never sent with the label unrenamed", () => {
  const ctx = fakeCtx({ offer: offer() });
  const good = v23.user(ctx, brief());
  // version 23's call 1 line is exchanged before the label is renamed; built the same way, withLabel gives version 24's message
  assertEquals(withLabel(good.split(CALL_1_TASK_V23).join(CALL_1_TASK), ctx.offer, "brief", false), v24.user(ctx, brief()));
  assertThrows(() => withLabel(good.replace(`name="${LABEL}"`, `title="${LABEL}"`), ctx.offer, "brief", false), Error, "the offer tag of version 23 was not found");
  assertThrows(() => withLabel(good, ctx.offer, "brief", false), Error, "the call 1 task line was not found");
  assertThrows(() => withLabel(v23.user(ctx, ledger()), offer({ name: "Another label" }), "ledger", false), Error, "the offer tag of version 23 was not found");
  const noSources = v23.user(ctx, ledger({ sources: [] }));
  assertThrows(() => withLabel(noSources.replace(NO_SOURCES_V23, "(nothing read)"), ctx.offer, "ledger", true), Error, "the line that stands in for the sources was not found");
  assertThrows(() => withLabel(v23.user(ctx, ledger()).replace("Return only claims.", "Return the claims."), ctx.offer, "ledger", false), Error, "the call 2 task line was not found");
});

Deno.test("name: the shape call 1 is checked against says where product_name comes from, and briefs already stored still parse", () => {
  const shown = promptJsonSchema(IntakeBriefOutput) as { properties: { brief: { properties: { product_name: { type: string; description?: string } } } } };
  const field = shown.properties.brief.properties.product_name;
  assertEquals(field.type, "string");
  assertEquals(field.description, "the name buyers see; with no name on file, the plain thing sold in two to five words; the app's label for the offer only when that label is the name buyers see");
  assert(!JSON.stringify(promptJsonSchema(IntakeLedgerOutput)).includes("product_name"));
  // the description changes nothing that is checked: a stored brief with the label as its name, or an empty name, still reads
  assert(OfferBrief.safeParse(STORED_BRIEF).success);
  assert(OfferBrief.safeParse({ ...STORED_BRIEF, product_name: "" }).success);
  assert(OfferBrief.safeParse(WRITTEN).success);
});
