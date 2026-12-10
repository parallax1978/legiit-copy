import { describe, expect, it } from "vitest";
import { FORMATS } from "@engine/formats/index.ts";
import { allFormatCards, formatCard, formatCardsByFamily, itemCountLabel } from "@/lib/formats";

describe("what a card says about a kind of piece", () => {
  it("is one short plain sentence for every kind, in the pick and everywhere else a card is shown", () => {
    for (const card of allFormatCards()) {
      const count = card.description.trim().split(/\s+/).length;
      expect(count, `${card.id}: ${card.description}`).toBeGreaterThan(2);
      expect(count, `${card.id}: ${card.description}`).toBeLessThanOrEqual(25);
      expect(card.description, card.id).toMatch(/^[A-Z].*\.$/);
    }
  });

  it("is never the spec's own description, which is the writer's brief for the piece", () => {
    const withSpec = allFormatCards().filter((c) => c.spec);
    expect(withSpec.length).toBeGreaterThan(15);
    for (const card of withSpec) expect(card.description, card.id).not.toBe(FORMATS[card.id]!.description);
    expect(formatCard("cold_email").description).toBe("A first email to someone who has not heard of you.");
    // the name, the family and the length still come from the spec
    expect(formatCard("cold_email").name).toBe(FORMATS.cold_email!.name);
    expect(formatCard("cold_email").length_band_words).toEqual(FORMATS.cold_email!.length_band_words);
  });

  it("keeps the whole pick short enough to read", () => {
    const words = formatCardsByFamily()
      .flatMap((g) => g.formats)
      .reduce((n, c) => n + c.description.trim().split(/\s+/).length, 0);
    expect(words).toBeLessThan(400);
  });

  it("uses no engine word a business owner would not know", () => {
    for (const card of allFormatCards()) expect(card.description, card.id).not.toMatch(/\bledger\b|offer block|\bcarrier\b|rehook|most-aware|\bgates?\b/i);
  });
});

describe("itemCountLabel", () => {
  it("says a range as a range, and a fixed count as one number", () => {
    expect(itemCountLabel({ min: 3, max: 6, item_name: "variation" })).toBe("3 to 6 variations");
    expect(itemCountLabel({ min: 19, max: 19, item_name: "asset" })).toBe("19 assets");
  });
});
