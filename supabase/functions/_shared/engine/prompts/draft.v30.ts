/**
 * Draft prompt, version 30: version 29's system text, and the material of a piece that opens on the reader (docs/04
 * Section 9, the owner's rule of 2026-12-10 for the cold email). The owner rejected a cold email whose first lines
 * were the sender's name and trade, and a second that quoted a stranger's comment. The material had named the
 * speaker with his title, shown emails that open on the sender's story, asked for the piece "in" a master's manner
 * (whose way in is his own story), and called a stranger's line "the thing he said that opens the door", with a tag
 * beside it to quote it by.
 *
 * For a format that carries the sender gate, the blocks version 29 builds are swapped for the same renderers read
 * with the format: the speaker by first name and the reader as the user gave him as the fact line one states; the
 * idea's verbatim as something said in the writer's own words; the facts with the reader's own state read as a fact
 * and not as a line's wording, and with a row that adds a price to a row it repeats kept as a fact of its own (on run
 * 1 the yearly price had no tag to write it with); cold emails that open on the reader as the pieces to study; and the
 * manner asked for as a voice only. For a format that quotes no stranger, the reader's words are shown with no tag.
 * Every other format's message is version 29's, character for character.
 */
import type { PromptModule } from "./types.ts";
import { draftPrompt as draftPrev, EARNS_ITS_PLACE, MANNER_RULE, NEVER, ONE_WAY, OUTPUT, PROMISE_PLACE, WRITER, callItems, withShape, writerTells, type DraftArgs } from "./draft.v29.ts";
import { dealText, factsText, ideaText, readerWordsText, whoAndWhatText } from "../draft/brief_text.ts";
import { exemptTermsFor, swapBlock } from "../draft/reader_facts.ts";
import { parseOptions } from "../draft/options.ts";
import { opensOnReader, quotesNoStranger } from "../tells.ts";
import type { StepContext } from "../steps/types.ts";
import { exemplarsText } from "./exemplars/index.ts";
import { pickManner } from "./manners.ts";

export type { DraftArgs };
export { EARNS_ITS_PLACE, MANNER_RULE, NEVER, ONE_WAY, OUTPUT, PROMISE_PLACE, WRITER, callItems, withShape, writerTells };

/** The words of the job that ask for the manner, as version 24 writes them and as a piece that opens on the reader reads them. */
export const mannerJob = (master: string) => `, in ${master}'s manner: `;
export const voiceOnlyJob = (master: string) => `, in ${master}'s voice only (the way in is this piece's own, and line one is about the reader): `;

/**
 * Each block of version 29's message that a piece of this format reads differently, as [the block as written, the
 * block as this piece reads it]. Empty for a format with neither rule. A pair whose two sides are equal (no research
 * on file, no fact with a reader's state in it) changes nothing.
 */
export function readerFirstSwaps(ctx: StepContext, args: DraftArgs): [string, string][] {
  const spec = ctx.format;
  const first = opensOnReader(spec);
  const none = quotesNoStranger(spec);
  if (!first && !none) return [];
  const options = parseOptions(ctx.generation.options);
  const { manner } = pickManner(spec, options.manner);
  const who = { brief: ctx.brief, offer: ctx.offer, dossier: ctx.dossier, options, awareness: args.awareness, segment: args.segment };
  const swaps: [string, string][] = [[ideaText(ctx.winningAngle, ctx.angles, args.thesis), ideaText(ctx.winningAngle, ctx.angles, args.thesis, spec)]];
  if (first) {
    swaps.push(
      [whoAndWhatText(who), whoAndWhatText({ ...who, spec })],
      [factsText(ctx.claims, spec), factsText(ctx.claims, spec, exemptTermsFor(ctx), { figures: true })],
      [dealText(ctx.variant, ctx.brief, ctx.claims, spec, options), dealText(ctx.variant, ctx.brief, ctx.claims, spec, options, { figures: true })],
      [exemplarsText(spec.family, spec.name, manner.master), exemplarsText(spec.family, spec.name, manner.master, spec.id)],
      [mannerJob(manner.master), voiceOnlyJob(manner.master)],
    );
  }
  if (none) swaps.push([readerWordsText(ctx.dossier, ctx.claims), readerWordsText(ctx.dossier, ctx.claims, { quoteNone: true })]);
  return swaps;
}

export const draftPrompt: PromptModule<DraftArgs> = {
  ...draftPrev,
  version: 30,
  user: (ctx, args) => readerFirstSwaps(ctx, args).reduce((user, [old, next]) => swapBlock(user, old, next), draftPrev.user(ctx, args)),
};
