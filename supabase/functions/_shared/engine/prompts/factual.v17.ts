/**
 * Factual prompt, version 17: version 16's system text, and in the user message of a piece that opens on the reader
 * or quotes no stranger (docs/04 Section 9, the owner's rule of 2026-12-10 for the cold email) the reader as the user
 * gave him and the format's rules for this review. A fact check read the line that states the reader's own state as a
 * narrative the ledger did not hold, and offered a rewrite that put the sender's introduction in its place: the
 * reader's state was a fact the user gave, and nothing in the request said so. Every other format's message is
 * version 16's, character for character.
 */
import { factualPrompt as prev } from "./factual.v16.ts";
import type { PromptModule } from "./types.ts";
import { beforeBreak, deskRulesText } from "../draft/reader_facts.ts";

export * from "./factual.v16.ts";

type Args = Parameters<typeof prev.user>[1];

export const factualPrompt: PromptModule<Args> = { ...prev, version: 17, user: (ctx, args) => beforeBreak(prev.user(ctx, args), deskRulesText(ctx, "fact_check")) };
