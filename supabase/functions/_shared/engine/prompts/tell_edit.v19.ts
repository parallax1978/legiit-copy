/**
 * Tell edit prompt, version 19: version 18's messages, and the edit of a piece that opens on the reader (docs/04
 * Section 9, the owner's rule of 2026-12-10 for the cold email). On a cold email the owner rejected, the edit read the
 * reader's own state in the subject line as a weakening admission and rewrote the subject, and its rule for a faulty
 * opening offered "the speaker's own fact in the first person" as a way in, which is the opening this format bans.
 *
 * The system text gains one rule for such a piece. The user message, which is built in code and so acts on deploy,
 * gains the reader as the user gave him and the format's rules for this edit. Every other format's message is version
 * 18's, character for character.
 */
import { tellEditPrompt as prev, type TellEditArgs } from "./tell_edit.v18.ts";
import type { PromptModule } from "./types.ts";
import { beforeBreak, deskRulesText } from "../draft/reader_facts.ts";

export * from "./tell_edit.v18.ts";

export const READER_FIRST_EDIT = `In a piece the message marks IN THIS PIECE LINE ONE IS ABOUT THE READER, the opening is never rewritten as the sender's own story, count or trade. A rewritten opening there is the reader's state now as the message gives it (the sender may say it as what he found when he looked for the reader's business, in that one sentence), a fact true of everyone in his trade, or a question he answers in a word. The words that state the reader's own state, as the message gives it under THE READER, AS THE USER GAVE HIM (a salon the user described as having no booking page is told it has "no booking page"), are a fact on file about the reader. They are not a weakening admission, which is about the product and its examples, and they are not his history told back to him. They stay as written in the subject line and in line one. No edit in such a piece writes a sentence about the sender.`;

export const tellEditPrompt: PromptModule<TellEditArgs> = {
  ...prev,
  version: 19,
  system: `${prev.system}\n\n${READER_FIRST_EDIT}`,
  user: (ctx, args) => beforeBreak(prev.user(ctx, args), deskRulesText(ctx, "tell_edit")),
};
