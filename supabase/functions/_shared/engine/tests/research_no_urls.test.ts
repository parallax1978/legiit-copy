/**
 * Research version 13: with no URL in the brief, the second collection pass searches for the kind of product and
 * treats a page under the same or a similar name as another business's unless it sells this product, from this
 * seller, at the brief's price. Every other message is version 12's, character for character, and the system text
 * is version 12's.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import v12 from "../prompts/research.v12.ts";
import v13, { NO_URLS, NO_URLS_V12, SETTLE_NO_URLS, SETTLE_V12 } from "../prompts/research.v13.ts";
import type { ResearchArgs } from "../prompts/research.v1.ts";
import type { OfferBrief } from "../schemas/brief.ts";
import { BRIEF, fakeCtx } from "./brief_fixtures.ts";

const ONE_BOX: OfferBrief = { ...BRIEF, product_name: "24-hour website", one_line: "A website for a local business, built and put live in 24 hours", urls: [], competitors: [], audience: { who: "Local business owner without a website", situation: "Runs a local business and has no website", verbatim_sources: [] } };
const base = (brief: OfferBrief, over: Partial<ResearchArgs> = {}): ResearchArgs => ({ brief, claims: [], config: null, fetchFirst: [], phase: "collect", pass: 2, verbatimCap: 40, ...over });
const ctx = fakeCtx();

Deno.test("research v13: version 13 with version 12's system text, and the step imports it", async () => {
  assertEquals(v13.version, 13);
  assertEquals(v13.step, "research");
  assertEquals(v13.system, v12.system);
  const step = await Deno.readTextFile(new URL("../steps/research.ts", import.meta.url));
  assertStringIncludes(step, `from "../prompts/research.v13.ts"`);
});

Deno.test("research v13: pass 2 with no URL in the brief searches for the kind of product and keeps another business's page out", () => {
  const before = v12.user(ctx, base(ONE_BOX));
  const after = v13.user(ctx, base(ONE_BOX));
  // version 12's message carries both passages this version reads differently
  assertStringIncludes(before, NO_URLS_V12);
  assertStringIncludes(before, SETTLE_V12);
  assert(!after.includes(NO_URLS_V12), "the search by name is gone");
  assertStringIncludes(after, NO_URLS);
  const settle = after.split("\n").find((l) => l.startsWith(SETTLE_V12));
  assert(settle?.endsWith(` ${SETTLE_NO_URLS}`), "the settle line ends with the test for a page of this product's own");
  // nothing else moved: taking the two changes back gives version 12's message
  assertEquals(after.replace(NO_URLS, NO_URLS_V12).replace(` ${SETTLE_NO_URLS}`, ""), before);
});

Deno.test("research v13: every other message is version 12's, character for character", () => {
  const withUrls = base(BRIEF, { fetchFirst: ["https://dailygreens.example"] });
  const cases: ResearchArgs[] = [
    withUrls,
    base(ONE_BOX, { pass: 1 }),
    base(BRIEF, { pass: 1, fetchFirst: ["https://dailygreens.example"] }),
    base(ONE_BOX, { phase: "synthesize", collect: { cluster_vocabulary: [], verbatims: [], findings: [], sources: [] } }),
    base(ONE_BOX, { pass: 1, retry: true, verbatimCap: 20 }),
  ];
  for (const args of cases) assertEquals(v13.user(ctx, args), v12.user(ctx, args), JSON.stringify({ phase: args.phase, pass: args.pass, urls: args.fetchFirst.length }));
});

Deno.test("research v13: the new sentences carry no dash, and name no model", () => {
  for (const s of [NO_URLS, SETTLE_NO_URLS]) {
    assert(!/[–—]/.test(s), s);
    assert(!/claude|opus|sonnet|haiku|gpt/i.test(s), s);
  }
});
