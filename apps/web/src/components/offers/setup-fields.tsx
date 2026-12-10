"use client";
import { Field, TextInput, TextArea } from "./fields";

/** What only the client knows. Asked at offer setup, kept on the offer, never asked again. Every placeholder is a labelled example from another trade, so gray example text is never mistaken for a saved answer. */
export interface SetupValues {
  product_sentence: string;
  leave_out: string;
  speaker_name: string;
  speaker_role: string;
  reader: string;
  lead_offer: string;
  refund_policy: string;
  proof_on_hand: string;
}
export type SetupKey = keyof SetupValues;

export const EMPTY_SETUP: SetupValues = { product_sentence: "", leave_out: "", speaker_name: "", speaker_role: "", reader: "", lead_offer: "", refund_policy: "", proof_on_hand: "" };

export function setupFromJson(raw: unknown): SetupValues {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const s = (k: SetupKey) => (typeof o[k] === "string" ? (o[k] as string) : "");
  return { product_sentence: s("product_sentence"), leave_out: s("leave_out"), speaker_name: s("speaker_name"), speaker_role: s("speaker_role"), reader: s("reader"), lead_offer: s("lead_offer"), refund_policy: s("refund_policy"), proof_on_hand: s("proof_on_hand") };
}

interface SetupField {
  key: SetupKey;
  id: string;
  label: string;
  hint: string;
  placeholder: string;
  /** takes the full row */
  wide: boolean;
  /** several lines */
  area?: boolean;
}

/** The eight answers, in the order the offer page asks them. */
const FIELDS: SetupField[] = [
  { key: "product_sentence", id: "setup-product", label: "What is it, and what does it do for the buyer?", hint: "One sentence, the way you would tell a customer. Your words win over anything on your site. Include everything it makes for them.", placeholder: "Example: a booking page for dog groomers that answers the phone and takes the deposit", wide: true },
  { key: "leave_out", id: "setup-leave-out", label: "Anything on your site that is not the product?", hint: "Sample output, example reports, old features, a thing to leave out. The copy never treats these as what the product does.", placeholder: "Example: the sample report on the homepage is one customer's run, not a feature", wide: true },
  { key: "speaker_name", id: "setup-speaker", label: "Who signs the copy?", hint: "The person the reader hears from. Emails and posts carry this name.", placeholder: "Example: Dana Reyes", wide: false },
  { key: "speaker_role", id: "setup-role", label: "Their role", hint: "As it should appear after the name.", placeholder: "Example: Owner, Clipboard", wide: false },
  { key: "reader", id: "setup-reader", label: "Who is the reader?", hint: "The one person this is written to, by situation. Leave blank to let the research decide.", placeholder: "Example: groomers with one shop who miss calls with their hands in the tub", wide: true },
  { key: "lead_offer", id: "setup-lead", label: "Which offer should the copy lead with?", hint: "When there are several plans or deals, name the one every piece states. Blank means the one your page leads with.", placeholder: "Example: the $9 first month, then $39 a month", wide: true },
  { key: "refund_policy", id: "setup-refund", label: "Refund or guarantee", hint: "Only if it is not already on your site. The copy never promises one you do not offer.", placeholder: "Example: none. Or: 30-day money back on the first month", wide: true },
  {
    key: "proof_on_hand",
    id: "setup-proof",
    label: "Proof you can show",
    hint: "Real customer results, testimonials with names, numbers you can stand behind. The copy cites only these and never invents one. None yet is fine: the copy still promises the result your product produces, carried by how it works and what the reader can try for themselves.",
    placeholder: "Example: Jane Doe of Acme booked 41 jobs in April (screenshot on file). 1,200 paying users. Or: none yet.",
    wide: true,
    area: true,
  },
];

/**
 * The setup answers as a form. With no `fields`, all eight in the offer page's order. `fields` names the ones to
 * show, in the order to show them: the one-box screens ask what the product is and who signs outside this grid, so
 * they leave those two out here and nothing is asked twice.
 */
export function SetupFields({ value, onChange, disabled, fields }: { value: SetupValues; onChange: (v: SetupValues) => void; disabled?: boolean; fields?: readonly SetupKey[] }) {
  const set = (k: SetupKey) => (v: string) => onChange({ ...value, [k]: v });
  const shown = fields ? fields.map((k) => FIELDS.find((f) => f.key === k)).filter((f): f is SetupField => !!f) : FIELDS;
  const signerHere = shown.some((f) => f.key === "speaker_name");
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {shown.map((f) => (
        <Field key={f.key} label={f.key === "speaker_role" && !signerHere ? "The signer's role" : f.label} htmlFor={f.id} hint={f.hint} className={f.wide ? "md:col-span-2" : undefined}>
          {f.area ? (
            <TextArea id={f.id} rows={3} value={value[f.key]} onChange={set(f.key)} placeholder={f.placeholder} disabled={disabled} />
          ) : (
            <TextInput id={f.id} value={value[f.key]} onChange={set(f.key)} placeholder={f.placeholder} disabled={disabled} />
          )}
        </Field>
      ))}
    </div>
  );
}
