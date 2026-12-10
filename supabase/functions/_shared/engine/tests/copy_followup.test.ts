/**
 * The follow-up of run 1 (docs/04 Section 9, the owner's rule of 2026-12-10). A revision opened it on the offer's price
 * said to the reader ("You pay $399 ..."); tell 14 read that as his habit told back to him, and the tell edit turned
 * it into the sender's own fact ("My $399 covers ..."). The offer's own amounts are his terms, not his habit, and no
 * edit turns the first line of a follow-up toward the sender.
 */
import { assert, assertEquals } from "@std/assert";
import { analyzeDraft, firstLinesOf, lineOneOf, moneyAmountsIn, OFFER_AMOUNT, offerAmountTerms, offerOwnWords, readerSceneOpener } from "../tells.ts";
import { exemptTermsFor, offerAmountsFor } from "../draft/reader_facts.ts";
import { applyEdits, editableUnits, type PieceEdit } from "../draft/tell_edit.ts";
import { FORMATS } from "../formats/index.ts";
import * as F from "./copy_fixtures.ts";

const V5 = F.RUN1_VERSIONS[4];
const EX1 = exemptTermsFor(F.runCtx(F.RUN1));
const textOf = (sections: typeof V5, id: string) => sections.flatMap((s) => s.blocks).find((b) => b.id === id)!.text;

Deno.test("tell 14: a first sentence whose amounts are all the offer's own is the price, not his habit; any other figure still counts", () => {
  const own = ["399", "149"];
  assertEquals(readerSceneOpener("You pay $399 for the site and its hosting, and you start paying $149 a year after that.", { offerAmounts: own }), null);
  assertEquals(readerSceneOpener("You pay $200 a month for a tool you open twice.", { offerAmounts: own }), "You pay");
  assertEquals(readerSceneOpener("You pay $399 and $200 for it.", { offerAmounts: own }), "You pay", "one amount that is not the offer's");
  assertEquals(readerSceneOpener("You pay for a site nobody visits.", { offerAmounts: own }), "You pay", "no amount at all");
  // the past and the "if" branches are as they were
  assertEquals(readerSceneOpener("You paid $399 for a site nobody visits.", { offerAmounts: own }), "You paid");
  // with no amounts given, every sentence reads as before
  assertEquals(readerSceneOpener("You pay $399 for the site and its hosting."), "You pay");
  assertEquals(moneyAmountsIn("$1,200.00 down, 149 dollars a year and €20 a month"), ["1200", "149", "20"]);
  assertEquals(offerAmountTerms("$399 for brand new website and hosting the $149 per year", "$399"), ["amount:399", "amount:149"]);
});

Deno.test("offer amounts: from the price, the terms, the lead offer and the offer-term rows; never from a dropped row or a proof", () => {
  assertEquals(EX1.filter((t) => t.startsWith(OFFER_AMOUNT)).sort(), ["amount:149", "amount:399"]);
  // they are marked terms: never an offer word for the talking-tool list or the request's word list
  assert(!offerOwnWords(EX1).some((t) => t.startsWith(OFFER_AMOUNT)));
  const claims = [
    { role: "offer_term", claim_text: "$49 a month, cancel any time", precision: "$49", user_decision: null },
    { role: "offer_term", claim_text: "Was $99", precision: null, user_decision: "drop" },
    { role: "proof", claim_text: "A client saved $5,000 in a year", precision: "$5,000", user_decision: null },
  ];
  assertEquals(offerAmountsFor({ offer: { name: "X", setup: {} }, brief: null, claims }), ["amount:49"]);
  assertEquals(offerAmountsFor({ offer: { name: "X", setup: {} }, brief: null }), []);
});

Deno.test("tell 14: run 1's fifth version opened its follow-up on the price; for this offer that is no tell, and the guard's fix text never asks for the sender", () => {
  const tell14 = (ex: string[]) => analyzeDraft(V5, F.COLD, { exemptTerms: ex }).flags.filter((f) => f.tell === "reader_scene_opener");
  assertEquals(tell14(EX1), []);
  const before = tell14(EX1.filter((t) => !t.startsWith(OFFER_AMOUNT)));
  assertEquals(before.length, 1, "without the offer's amounts it is read as before");
  // and the fix the editor reads for a piece that opens on the reader is never the speaker's own fact
  assert(before[0].fix.startsWith("Line one says his state now, as the user gave it"), before[0].fix);
  assert(!before[0].fix.includes("the speaker's own fact in the first person"));
});

Deno.test("tell edit: the first line of a follow-up is never turned toward the sender", () => {
  assertEquals(firstLinesOf(V5, F.COLD).map((l) => [l.blockId, l.text]), [
    ["observation-2", "I'm Chris, and I build websites for local businesses."],
    ["followup-1", "You pay $399 for the site and its hosting, and you start paying $149 a year after that."],
  ]);
  assertEquals(firstLinesOf(F.APPROVED, F.COLD).map((l) => l.blockId), ["observation-2"], "no follow-up, one first line");
  const units = editableUnits(F.draftOf(V5), F.COLD);
  // the edit run 1 stored: tell 14 on the follow-up's price, made the sender's own fact
  const edit = { ref: "followup-1", before: textOf(V5, "followup-1"), after: textOf(F.RUN1_FINAL, "followup-1"), tell: "reader's habit told back to him in line one" };
  assert(edit.after.startsWith("My $399"), edit.after);
  const piece: PieceEdit = { exemptTerms: EX1, spec: F.COLD, lineOneRef: lineOneOf(V5, F.COLD)?.blockId ?? null, firstLineRefs: firstLinesOf(V5, F.COLD).map((l) => l.blockId) };
  const r = applyEdits(units, [edit], "email", undefined, undefined, piece);
  assertEquals(r.applied, []);
  assert(r.rejected[0]?.reason.startsWith("the edit says who the sender is or what he does"), r.rejected[0]?.reason);
  // a follow-up said as it concerns the reader lands
  const tag = /\[\[L:[^\]]+\]\]/.exec(edit.before)![0];
  const kept = { ...edit, after: `The $399 ${tag} already covers your hosting, and the $149 a year starts after that.` };
  assertEquals(applyEdits(units, [kept], "email", undefined, undefined, piece).applied.length, 1);
  // a format that does not open on the reader takes the edit as before
  assertEquals(applyEdits(units, [edit], "email", undefined, undefined, { ...piece, spec: FORMATS.email_single }).applied.length, 1);
});
