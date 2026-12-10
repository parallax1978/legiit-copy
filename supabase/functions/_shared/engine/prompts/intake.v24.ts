/**
 * Intake prompt, version 24: version 23's messages, with call 1 asked for what its answer holds. Call 1's task told
 * the model to "return claims as an empty list" while the shape its answer is checked against has no claims key:
 * an instruction the answer cannot follow and still be the object that was asked for, in a call whose answers were
 * failing on their shape. Call 1 now names its answer: one JSON object with the keys brief, config and questions,
 * the ledger a separate later call, nothing after the object. Call 2 keeps version 23's task. The retry note
 * names the top-level keys of the call it is sent to. The system text is version 23's.
 *
 * The offer's label is not the product's name. offers.name is what the app files an offer under: the user's own
 * title for it, or one the app made from the first words typed, a site's address or a file's name. Version 23 showed
 * it as the offer tag's name attribute and addressed both tasks to it (Call 1 of 2 for "Web Design 2"), with no rule
 * for where brief.product_name comes from, and a build wrote the label as the product's name while listing that name
 * among its own unknowns. From this version the label is called a label wherever a message shows it (the offer tag's
 * attribute, the line that stands in for the sources when none was read, the task line of both calls), and both
 * tasks carry the rule for brief.product_name beside it. The rule is in the user message, not the system text: the
 * system text a call receives is the published row's (resolvePrompt), while the user message is always this code's.
 * The system text still opens "From an offer's name", so the message says that name is this label.
 *
 * A page the app read in its own browser is stored as a text source with the page's url. It is shown as the page it
 * is (kind url), never as typed text (steps/intake.ts classifySource classes it as a fetched page).
 */
import prev from "./intake.v23.ts";
import { type IntakeSource, xml } from "./intake.v1.ts";
import { CACHE_BREAK, type PromptModule } from "./types.ts";
import { IntakeBriefOutput, IntakeLedgerOutput } from "../schemas/brief.ts";

export * from "./intake.v23.ts";

type Args = Parameters<typeof prev.user>[1];
export type IntakePhase = Args["phase"];

/** The top-level keys of each call's answer, read from the shape the answer is checked against. */
export const INTAKE_ANSWER_KEYS: Record<IntakePhase, string[]> = {
  brief: Object.keys(IntakeBriefOutput.shape),
  ledger: Object.keys(IntakeLedgerOutput.shape),
};

const COUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six"];

/** "exactly three top-level keys: brief, config and questions" */
function keyPhrase(keys: string[]): string {
  const list = keys.length > 1 ? `${keys.slice(0, -1).join(", ")} and ${keys[keys.length - 1]}` : keys[0] ?? "";
  return `exactly ${COUNT_WORDS[keys.length] ?? keys.length} top-level key${keys.length === 1 ? "" : "s"}: ${list}`;
}

/** What follows the offer's name in version 23's call 1 task line. */
export const CALL_1_TASK_V23 = ": produce the brief, the config and the questions. No claims in this call: the ledger is call 2, with the whole output budget to itself, so return claims as an empty list.";

/** What follows it from this version on. */
export const CALL_1_TASK = `: write the brief, the config and the questions. This call's answer is one JSON object with ${keyPhrase(INTAKE_ANSWER_KEYS.brief)}. The claims ledger is a separate later call (call 2, with the whole output budget to itself), so this object holds no ledger rows and no key for them. Write the object once: nothing comes before it and nothing follows it.`;

/**
 * Version 23's call 1 message with its task line replaced. The old line is looked for where the task starts, after
 * the cached material, and a message that does not hold it there is an error: the old sentence never ships because
 * a replace quietly matched nothing.
 */
export function withCall1Task(base: string, offerName: string): string {
  const head = `<task>\nCall 1 of 2 for "${offerName}"`;
  const at = base.lastIndexOf(head + CALL_1_TASK_V23);
  if (at < 0 || at < base.lastIndexOf(CACHE_BREAK)) throw new Error("intake prompt v24: the call 1 task line of version 23 was not found in the message");
  const after = at + head.length;
  return base.slice(0, after) + CALL_1_TASK + base.slice(after + CALL_1_TASK_V23.length);
}

/** The note sent with a rerun after an answer that did not fit its shape: the fields at fault and the keys the answer holds. */
export function shapeRetryNote(issues: string[], phase: IntakePhase): string {
  return `Your previous answer did not fit the required JSON shape. Fix exactly these fields and return the whole object again, nothing else: ${issues.join("; ")}. The answer is one JSON object with ${keyPhrase(INTAKE_ANSWER_KEYS[phase])}. It has no other top-level key, nothing is wrapped around it and no second object follows it. A number field holds a number or null, never words ("30% off" goes in the text field beside it); every listed key is present; an unknown is null or an empty list.`;
}

/* ------------------------------------------------------------------------------------------------
 * The offer's label
 * ---------------------------------------------------------------------------------------------- */

/** How a task line names the offer from this version on: by its label, called a label. */
export function taskHead(call: 1 | 2, label: string): string {
  return `Call ${call} of 2 for the offer labeled "${label}"`;
}

/** What follows the offer's label in the call 2 task line: version 23's words, kept. */
export const CALL_2_TASK = ": the claims ledger, one row per fact in the sources (typed and graded, flagged where Section 8.1 or 8.2 says so, never omitted or softened). The brief in <brief> is already written; rows must agree with it. Return only claims.";

/**
 * What the label is, and that it is the "offer's name" the system text opens with. The system text also uses "label"
 * for a word on the product's own screens, so each line names the offer's label before it says "the label".
 */
export const LABEL_IS = `The offer's label is what the offer is filed under in the app: the user's own title for it, or one the app made from the first words typed, a site's address or a file's name. Where your instructions speak of the offer's name, they mean this label.`;

/**
 * The plain name the rule shows for a product with no name on file. It has no article in front: the checks that look
 * for the product in the copy (the opening's unintroduced-product rule, the revision's guard on the product's
 * introduction, the share of words before the product, the promise's place) look for product_name as written, so
 * "the 24-hour website" misses copy that names the product as "a 24-hour website" or "your 24-hour website".
 */
export const PLAIN_NAME_EXAMPLE = "24-hour website";

/** Where brief.product_name comes from, and when the label counts as it. */
export const LABEL_RULE = `brief.product_name is the name buyers see, as the user's notes, the setup answers or a source give it. The offer's label counts as that name only when it reads as a brand or product name a buyer would see and nothing in the notes or sources names the product otherwise. It does not count when it reads as a description, a category, a working title, a placeholder ("Untitled offer"), a draft marker ("test", "v2"), a numbered attempt ("landing page 3"), a site's address or a file's name, or when it repeats the first words of the user's own description of the product (a name those words hold is still the name, because the description gives it). A product_name in <user_brief> that only repeats the label is the label again (an earlier build of this brief can have copied it there) and is judged as the label is. When nothing names the product and the label does not count, brief.product_name is the plain thing sold, in two to five words, as the buyer would call it, with no brand invented, and brief.unknowns says the product has no name on file, without quoting the label. That plain name has no word such as the, a, an or your in front of it, and a capital letter only where the word would have one in the middle of a sentence ("${PLAIN_NAME_EXAMPLE}", not "the ${PLAIN_NAME_EXAMPLE}" or "24-Hour Website"), so that copy that says "a ${PLAIN_NAME_EXAMPLE}" or "your ${PLAIN_NAME_EXAMPLE}" still says the name. brief.product_name is never empty, and the plain thing sold is no guess: it is what the notes and sources say is sold. A label that is not the product's name never stands for the product anywhere in the answer. The name is never a blocking question.`;

/** The ledger call writes no brief: what the rule means for its rows. */
export const LABEL_IN_ROWS = `In this call the brief is already written by that rule. Where a row's own words name the product, they use brief.product_name as <brief> has it (a quote stays as its source wrote it). The offer's label is not a source: no row is written from it.`;

/** The lines that follow a task's first line: what the label is, the rule, and for the ledger call what a row calls the product. */
export function labelLines(phase: IntakePhase): string {
  return [LABEL_IS, LABEL_RULE, phase === "ledger" ? LABEL_IN_ROWS : null].filter(Boolean).join("\n");
}

/** What stands in for the sources when none was read: version 23's line, and this version's. */
export const NO_SOURCES_V23 = "(no extracted sources; work from the offer name and the user's notes, and ask for what is missing)";
export const NO_SOURCES = "(no extracted sources; work from the offer's label and the user's notes, and ask for what is missing)";

/** The offer tag as version 1 opens it, with the label under the attribute given. */
function offerTag(offer: { id: string; name: string }, attr: "name" | "label"): string {
  const tag = xml("offer", "", { id: offer.id, [attr]: offer.name });
  return tag.slice(0, tag.indexOf(">") + 1);
}

/**
 * A message of this version with the offer's label called a label: the offer tag's attribute, the line that stands
 * in for the sources when none was read, and the task's first line, which the label lines then follow. Each place
 * is looked for where version 1 puts it (the tag opens the message, the stand-in line closes the cached material,
 * the task follows it), and a message that does not hold it there is an error: the label is never left under its
 * old name because a replace quietly matched nothing.
 */
export function withLabel(message: string, offer: { id: string; name: string }, phase: IntakePhase, noSources: boolean): string {
  const missing = (what: string) => new Error(`intake prompt v24: ${what} was not found in the message`);
  const tag = offerTag(offer, "name");
  if (!message.startsWith(`${tag}\n`)) throw missing("the offer tag of version 23");
  let out = offerTag(offer, "label") + message.slice(tag.length);

  if (noSources) {
    const cut = out.lastIndexOf(CACHE_BREAK);
    const close = "\n</sources>\n\n";
    const was = `\n${NO_SOURCES_V23}${close}`;
    if (cut < 0 || !out.slice(0, cut).endsWith(was)) throw missing("the line that stands in for the sources");
    out = `${out.slice(0, cut - was.length)}\n${NO_SOURCES}${close}${out.slice(cut)}`;
  }

  const call = phase === "brief" ? 1 : 2;
  const rest = phase === "brief" ? CALL_1_TASK : CALL_2_TASK;
  const was = `<task>\nCall ${call} of 2 for "${offer.name}"${rest}\n`;
  const at = out.indexOf(was, Math.max(0, out.lastIndexOf(CACHE_BREAK)));
  if (at < 0) throw missing(`the call ${call} task line`);
  return `${out.slice(0, at)}<task>\n${taskHead(call, offer.name)}${rest}\n${labelLines(phase)}\n${out.slice(at + was.length)}`;
}

/** A page the app read in its browser is stored as text with the page's url: the message shows it as the page it is. */
export function shownSource(s: IntakeSource): IntakeSource {
  return s.kind === "text" && (s.url ?? "").trim() ? { ...s, kind: "url" } : s;
}

const prompt: PromptModule<Args> = {
  ...prev,
  version: 24,
  user: (ctx, args) => {
    const base = prev.user(ctx, { ...args, sources: args.sources.map(shownSource) });
    const tasked = args.phase === "brief" ? withCall1Task(base, ctx.offer.name) : base;
    return withLabel(tasked, ctx.offer, args.phase, args.sources.length === 0);
  },
};
export default prompt;
