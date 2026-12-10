/**
 * A page the app read is not the user's own words. The web app stores three kinds of text source: what the user typed,
 * the stand-in for the setup answers and the answers to open questions, none of them with a url; and a page it read in
 * its own browser, stored as text with the page's url and title. classifySource classed every text source as the
 * user's, so a site's own sales talk became the user's words on every row written from it, and the sample and terms
 * classing by url and title never ran for that page. Now a text source is the user's only when it has no url, and a
 * text source with a url is classed exactly as a fetched page with that url and title is: an example of the product's
 * output, the terms, or left to the model. Rows already stored keep the provenance they were written with until the
 * offer's brief is rebuilt.
 */
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import v23 from "../prompts/intake.v23.ts";
import v24, { type IntakeArgs, shownSource } from "../prompts/intake.v24.ts";
import { type IntakeSource, provenanceNote } from "../prompts/intake.v1.ts";
import { ClaimRowInput, IntakeOutput, type Provenance } from "../schemas/brief.ts";
import { classifySource, droppedNote, enforceProvenance, makeIntakeStep, prepareSources, proofWithoutTerms, type RawSource } from "../steps/intake.ts";
import { BRIEF, fakeCall, fakeCtx, HEAD } from "./brief_fixtures.ts";

const SITE = "https://webdesign.example";
const PAGE = `${SITE}/24-hour-website`;

// the rows the web app writes (apps/web/src/lib/actions/offers.ts): typed text, the setup stand-in and the answers
// carry no url; a page read in the app's browser is kind text with the page's url and title
const TYPED: RawSource = { id: "typed", kind: "text", url: null, title: "Typed description", extracted_text: "A new website for a local business, designed and handed over hosted within 24 hours, for $399." };
const SETUP: RawSource = { id: "setup", kind: "text", url: null, title: "Your setup answers", extracted_text: "What the product is and does: a website for a local business, built in 24 hours." };
const ANSWERS: RawSource = { id: "answers", kind: "text", url: null, title: "Answers to open questions (12/10/2026)", extracted_text: "Answers to open questions, supplied by the offer owner.\n\nQ: Is there a refund?\nA: In full within 14 days." };
const READ: RawSource = { id: "read", kind: "text", url: PAGE, title: "24 Hour Websites | Web Design Example", extracted_text: "The fastest websites in town. Live in 24 hours or your money back." };
const READ_SAMPLE: RawSource = { id: "read-sample", kind: "text", url: `${SITE}/demo/joes-plumbing`, title: "Demo site for Joe's Plumbing", extracted_text: "Joe's Plumbing: 14 pages, booking form, live on day one." };
const READ_TERMS: RawSource = { id: "read-terms", kind: "text", url: `${SITE}/terms`, title: "Terms of Service", extracted_text: "Hosting is provided by a third-party host. Refunds within 14 days." };
const TYPED_KINDS = [TYPED, SETUP, ANSWERS];
const READ_PAGES = [READ, READ_SAMPLE, READ_TERMS];

/** The same page fetched by the app instead of read in its browser: kind url, the same url, title and text. */
const fetched = (s: RawSource): RawSource => ({ ...s, id: `${s.id}-fetched`, kind: "url" });

/** One ledger row as the model returns it, citing `source_ref`, with the model's own provenance label. */
function row(source_ref: string, over: { text?: string; role?: ClaimRowInput["role"]; claim_type?: ClaimRowInput["claim_type"]; provenance?: Provenance | null } = {}): ClaimRowInput {
  return ClaimRowInput.parse({
    claim_text: over.text ?? "Live in 24 hours or your money back",
    claim_type: over.claim_type ?? "feature",
    role: over.role ?? "feature",
    status: "unverified",
    evidence: { source_ref, provenance: over.provenance === undefined ? "seller" : over.provenance },
  });
}

/** What the guard makes of one row citing one source: its role and provenance kept, or the row dropped and reported. */
function guard(source: RawSource, r: ClaimRowInput) {
  const { sources } = prepareSources([source]);
  const { claims, dropped } = enforceProvenance([r], sources);
  return { kept: claims.map((c) => ({ role: c.role, provenance: c.evidence.provenance })), dropped };
}

const args = (phase: IntakeArgs["phase"], sources: IntakeSource[]): IntakeArgs =>
  phase === "brief" ? { phase, sources, truncatedCount: 0 } : { phase, sources, truncatedCount: 0, brief: BRIEF, compact: { rowCap: 80, quoteWords: 30, retry: false } };

/** A source's opening tag in a message. */
function sourceTag(message: string, id: string): string {
  const at = message.indexOf(`<source id="${id}" `);
  assert(at >= 0, `no source tag for ${id}`);
  return message.slice(at, message.indexOf(">", at) + 1);
}

Deno.test("name sources: a text source with no url is the user's own words: what was typed, the setup stand-in, the answers to open questions", () => {
  for (const s of TYPED_KINDS) assertEquals(classifySource(s), "user", s.title ?? s.id);
  // an empty or blank url is no page
  assertEquals(classifySource({ kind: "text", url: "", title: "Typed description" }), "user");
  assertEquals(classifySource({ kind: "text", url: "  ", title: null }), "user");
  // with no url the title decides nothing: no title the app gives a text source makes it a page
  assertEquals(classifySource({ kind: "text", url: null, title: "Terms of Service" }), "user");
  assertEquals(classifySource({ kind: "text", url: null, title: "Sample report" }), "user");
});

Deno.test("name sources: a text source with a url, a page the app read in its browser, is classed exactly as a fetched page with that url and title", () => {
  const pages: [string, string | null, Provenance | null][] = [
    [PAGE, "24 Hour Websites | Web Design Example", null],
    [`${SITE}/`, null, null],
    [PAGE, "Typed description", null], // a page is a page whatever its title says
    [`${SITE}/share/abc123`, "Shared report", "sample_output"],
    [`${SITE}/demo/joes-plumbing`, "Demo site for Joe's Plumbing", "sample_output"],
    [`${SITE}/pricing`, "Sample report for a dentist", "sample_output"],
    [`${SITE}/terms`, "Terms of Service", "terms"],
    [`${SITE}/privacy-policy`, null, "terms"],
    [`${SITE}/about`, "Legal", "terms"],
    ["webdesign.example/terms", null, "terms"], // an address the URL parser refuses is read as its own path, as for a fetched page
  ];
  for (const [url, title, want] of pages) {
    const read = classifySource({ kind: "text", url, title });
    assertEquals(read, classifySource({ kind: "url", url, title }), `${url} ${title}`);
    assertEquals(read, want, `${url} ${title}`);
  }
  // the class rides on the source the message and the guard read; the stored kind is kept there
  const { sources } = prepareSources([...TYPED_KINDS, ...READ_PAGES, ...READ_PAGES.map(fetched)]);
  assertEquals(sources.map((s) => [s.id, s.kind, s.provenance]), [
    ["typed", "text", "user"],
    ["setup", "text", "user"],
    ["answers", "text", "user"],
    ["read", "text", null],
    ["read-sample", "text", "sample_output"],
    ["read-terms", "text", "terms"],
    ["read-fetched", "url", null],
    ["read-sample-fetched", "url", "sample_output"],
    ["read-terms-fetched", "url", "terms"],
  ]);
});

Deno.test("name sources: one row's fixed provenance is the user's for typed text, the setup stand-in and the answers, whatever the model said", () => {
  for (const s of TYPED_KINDS) {
    for (const said of ["seller", "third_party", null] as const) {
      assertEquals(guard(s, row(s.id, { provenance: said })), { kept: [{ role: "feature", provenance: "user" }], dropped: [] }, `${s.id} ${said}`);
    }
  }
  // the setup answers and the answers to open questions cited by name, as the ledger call is told to cite them
  for (const ref of ["user_setup", "user_answer"]) assertEquals(guard(READ, row(ref)).kept, [{ role: "feature", provenance: "user" }], ref);
});

Deno.test("name sources: one row's fixed provenance from a page the app read is a fetched page's: the model's own label, the sample guard, the terms rule", () => {
  const rows: [string, (ref: string) => ClaimRowInput][] = [
    ["seller's words", (ref) => row(ref, { provenance: "seller" })],
    ["a third party", (ref) => row(ref, { provenance: "third_party" })],
    ["no label", (ref) => row(ref, { provenance: null })],
    ["a feature", (ref) => row(ref, { role: "feature", claim_type: "feature" })],
    ["a case result", (ref) => row(ref, { role: "proof", claim_type: "statistic", provenance: null })],
    ["a price term", (ref) => row(ref, { role: "offer_term", claim_type: "price_discount" })],
  ];
  for (const page of READ_PAGES) {
    const twin = fetched(page);
    for (const [what, make] of rows) {
      assertEquals(guard(page, make(page.id)), guard(twin, make(twin.id)), `${page.id}, ${what}`);
      assertEquals(guard(page, make(page.url!)), guard(page, make(page.id)), `${page.id} cited by its url, ${what}`);
    }
  }
  // what that means for each page, where it was the user's own words before
  assertEquals(guard(READ, row("read")).kept, [{ role: "feature", provenance: "seller" }]);
  assertEquals(guard(READ, row("read", { provenance: "third_party" })).kept, [{ role: "feature", provenance: "third_party" }]);
  assertEquals(guard(READ, row("read", { provenance: null })).kept, [{ role: "feature", provenance: null }]);
  assertEquals(guard(READ_SAMPLE, row("read-sample")), { kept: [], dropped: [{ text: "Live in 24 hours or your money back", source: "Demo site for Joe's Plumbing" }] });
  assertEquals(guard(READ_SAMPLE, row("read-sample", { role: "proof", claim_type: "statistic" })).kept, [{ role: "proof", provenance: "sample_output" }]);
  assertEquals(guard(READ_TERMS, row("read-terms")).kept, [{ role: "other", provenance: "terms" }]);
  assertEquals(guard(READ_TERMS, row("read-terms", { role: "offer_term", claim_type: "price_discount" })).kept, [{ role: "offer_term", provenance: "terms" }]);
  // every later prompt shows the row as the seller's description, no longer as the user's own words
  const [kept] = enforceProvenance([row("read")], prepareSources([READ]).sources).claims;
  assertEquals(provenanceNote(kept.evidence), "provenance: the seller describing the product");
});

Deno.test("name sources: the brief's proof never cites the terms, read in the app's browser or fetched", () => {
  const { sources } = prepareSources([TYPED, READ, READ_TERMS, fetched(READ_TERMS)]);
  const proof = [
    { claim: "Live in 24 hours", evidence: "Live in 24 hours or your money back", source: "read" },
    { claim: "A named host", evidence: "Hosting is provided by a third-party host", source: "read-terms" },
    { claim: "A named host, by url", evidence: "Hosting is provided by a third-party host", source: `${SITE}/terms` },
    { claim: "A named host, fetched", evidence: "Hosting is provided by a third-party host", source: "read-terms-fetched" },
    { claim: "Handed over in 24 hours", evidence: "designed and handed over hosted within 24 hours", source: "typed" },
  ];
  assertEquals(proofWithoutTerms(proof, sources).map((p) => p.claim), ["Live in 24 hours", "Handed over in 24 hours"]);
});

Deno.test("name sources: the message shows a page the app read as a fetched page is shown, and the user's own text as the user's", () => {
  const ctx = fakeCtx();
  const { sources } = prepareSources([...TYPED_KINDS, ...READ_PAGES, ...READ_PAGES.map(fetched)]);
  for (const phase of ["brief", "ledger"] as const) {
    const user = v24.user(ctx, args(phase, sources));
    for (const page of READ_PAGES) {
      const tag = sourceTag(user, page.id);
      assertEquals(tag.replace(` id="${page.id}"`, ""), sourceTag(user, `${page.id}-fetched`).replace(` id="${page.id}-fetched"`, ""), `${phase}, ${page.id}`);
      assertStringIncludes(tag, ` kind="url" url="${page.url}"`);
      assert(!tag.includes('provenance="user"'), tag);
    }
    assert(!sourceTag(user, "read").includes("provenance="), "an unclassified page is left to the model");
    assertStringIncludes(sourceTag(user, "read-sample"), ' provenance="sample_output"');
    assertStringIncludes(sourceTag(user, "read-terms"), ' provenance="terms"');
    for (const s of TYPED_KINDS) {
      const tag = sourceTag(user, s.id);
      assertStringIncludes(tag, ' kind="text"');
      assertStringIncludes(tag, ' provenance="user"');
      assert(!tag.includes(" url="), tag);
    }
    // version 23 showed the stored kind: the page read in the browser looked like typed text
    assertStringIncludes(sourceTag(v23.user(ctx, args(phase, sources)), "read"), ` kind="text" url="${PAGE}"`);
  }
  // only a text source with a url is shown differently; everything else passes as it is
  for (const s of sources) {
    const shown = shownSource(s);
    assertEquals(shown, s.kind === "text" && s.url ? { ...s, kind: "url" } : s, s.id);
  }
});

Deno.test("name sources: through the intake step, rows from a read page keep the seller's label, a read sample is guarded, read terms are no proof", async () => {
  const brief = {
    ...BRIEF,
    product_name: "24-hour website",
    proof_available: [
      { claim: "Live in 24 hours", evidence: "Live in 24 hours or your money back", source: "read" },
      { claim: "A named host", evidence: "Hosting is provided by a third-party host", source: `${SITE}/terms` },
    ],
  };
  const ledger = {
    claims: [
      row("typed", { text: "Designed and handed over hosted within 24 hours" }),
      row("read", { text: "The fastest websites in town" }),
      row(PAGE, { text: "Live in 24 hours or your money back", role: "offer_term", claim_type: "guarantee" }),
      row("read-sample", { text: "Every site has a booking form" }),
      row("read-sample", { text: "Joe's Plumbing went live with 14 pages", role: "proof", claim_type: "statistic", provenance: null }),
      row("read-terms", { text: "Hosting is provided by a third-party host", role: "mechanism", claim_type: "mechanism" }),
    ],
  };
  const model = fakeCall((rec) => (rec.purpose.startsWith("intake.ledger") ? ledger : { ...HEAD, brief }));
  const res = await makeIntakeStep({ call: model.call, loadSources: () => Promise.resolve([TYPED, ...READ_PAGES]) })(fakeCtx());
  const out = IntakeOutput.parse(res.output);
  assertEquals(model.calls.map((c) => c.purpose), ["intake.brief_config_questions", "intake.ledger"]);
  assertEquals(out.claims.map((c) => [c.claim_text, c.role, c.evidence.provenance]), [
    ["Designed and handed over hosted within 24 hours", "feature", "user"],
    ["The fastest websites in town", "feature", "seller"],
    ["Live in 24 hours or your money back", "offer_term", "seller"],
    ["Joe's Plumbing went live with 14 pages", "proof", "sample_output"],
    ["Hosting is provided by a third-party host", "other", "terms"],
  ]);
  assertEquals(out.brief.proof_available.map((p) => p.claim), ["Live in 24 hours"]);
  assertEquals(out.brief.unknowns, [...BRIEF.unknowns, droppedNote({ text: "Every site has a booking form", source: "Demo site for Joe's Plumbing" })]);
  assertStringIncludes(res.summary, "5 ledger rows (0 flagged; 1 from sample output not recorded as product facts)");
  for (const c of model.calls) {
    assertStringIncludes(c.user, `<source id="read" kind="url" url="${PAGE}" title="24 Hour Websites | Web Design Example" chars=`);
    assertStringIncludes(c.user, `<source id="typed" kind="text" title="Typed description" provenance="user" chars=`);
  }
});
