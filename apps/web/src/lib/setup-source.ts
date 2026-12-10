/** The setup answers (components/offers/setup-fields.tsx) in the order the form asks them. */
type SetupKey = "product_sentence" | "leave_out" | "speaker_name" | "speaker_role" | "reader" | "lead_offer" | "refund_policy" | "proof_on_hand";

/** The labels the setup answers carry when they stand in as the offer's only source (setup-fields.tsx asks them). */
const SETUP_SOURCE_LABELS: Record<SetupKey, string> = {
  product_sentence: "What it is and what it does for the buyer",
  leave_out: "On the site but not the product",
  speaker_name: "Who signs the copy",
  speaker_role: "Their role",
  reader: "Who the reader is",
  lead_offer: "The offer the copy leads with",
  refund_policy: "Refund or guarantee",
  proof_on_hand: "Proof on hand",
};

/**
 * An offer created from the setup answers alone (no page, document or description): the answers become its one
 * text source, so the brief has something to read. Needs the first answer, what the product is; without it there
 * is nothing to write from.
 */
export function setupSourceText(setup: unknown): string | null {
  const o = setup && typeof setup === "object" ? (setup as Record<string, unknown>) : {};
  const answer = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  if (!answer("product_sentence")) return null;
  const lines = (Object.keys(SETUP_SOURCE_LABELS) as SetupKey[])
    .filter((k) => answer(k))
    .map((k) => `${SETUP_SOURCE_LABELS[k]}: ${answer(k)}`);
  return ["The owner's own answers at offer setup. There are no pages or documents for this offer yet.", "", ...lines].join("\n");
}
