import { describe, expect, it } from "vitest";
import { setupSourceText } from "@/lib/setup-source";

describe("setupSourceText", () => {
  it("is null without the product answer, so an empty offer is still refused", () => {
    expect(setupSourceText(null)).toBeNull();
    expect(setupSourceText({ speaker_name: "Dana Reyes", product_sentence: "   " })).toBeNull();
  });

  it("writes every given answer under its label, in the form's order, and skips blanks", () => {
    const text = setupSourceText({ proof_on_hand: "41 jobs in April", product_sentence: "A booking page for dog groomers", reader: "", lead_offer: null })!;
    expect(text).toContain("What it is and what it does for the buyer: A booking page for dog groomers");
    expect(text).toContain("Proof on hand: 41 jobs in April");
    expect(text).not.toContain("Who the reader is");
    expect(text.indexOf("What it is")).toBeLessThan(text.indexOf("Proof on hand"));
  });
});
