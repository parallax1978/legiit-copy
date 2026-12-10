/**
 * Editorial prompt, version 30: version 29's messages, and the review of a piece that opens on the reader or quotes
 * no stranger (docs/04 Section 9, the owner's rule of 2026-12-10 for the cold email). On the two cold emails the owner
 * rejected, the copy chief listed the sender's self-introduction under what works and DO NOT TOUCH, asked for the
 * sender's full name "so a cold reader knows which one and why he is writing", wrote example lines that quoted a
 * stranger's comment, and rejected at Gate D by quoting a machine gate's id, which then reached the user.
 *
 * The system text gains one rule for such a piece. The user message, which is built in code and so acts on deploy,
 * gains the reader as the user gave him and the format's rules for this review, reads the research with no tag to
 * quote by, reads each failed gate as a plain sentence, and names the sentences the two machine gates count in the
 * draft. Every other format's message is version 29's, character for character.
 */
import { editorialPrompt as prev } from "./editorial.v29.ts";
import type { PromptModule } from "./types.ts";
import { dossierText } from "../draft/prompt_text.ts";
import { beforeBreak, deskFaultsText, deskMechanical, deskRulesText, exemptTermsFor, readsDeskRules, swapBlock } from "../draft/reader_facts.ts";
import { quotesNoStranger } from "../tells.ts";

export * from "./editorial.v29.ts";

type Args = Parameters<typeof prev.user>[1];

export const READER_FIRST_REVIEW = `A piece whose format says line one is about the reader (the message names it under IN THIS PIECE LINE ONE IS ABOUT THE READER) meets rule 19 and Gate B's speaker test with the sender's first name in the sign-off and the from line. Never fail such a piece, and never write a note, for not saying who the sender is, what he does or why he writes; never ask for a full name, a title or a company. In such a piece a sentence about the sender before the sign-off is a Gate B fault, and where the format says the piece quotes no one, so is a line that quotes or cites a stranger: neither is ever listed under what_works or do_not_touch, and no example line you write holds one. The line that states the reader as the user gave him is supported: it is never a Gate C failure, never an invented observation and never a weakening admission, and no note cuts it or rewrites it away.`;

export const editorialPrompt: PromptModule<Args> = {
  ...prev,
  version: 30,
  system: `${prev.system}\n\n${READER_FIRST_REVIEW}`,
  user: (ctx, args) => {
    const spec = ctx.format;
    if (!readsDeskRules(spec)) return prev.user(ctx, args);
    let user = prev.user(ctx, { ...args, mechanical: deskMechanical(args.mechanical) });
    if (quotesNoStranger(spec)) {
      const opts = { maxVerbatims: 60, claims: ctx.claims };
      user = swapBlock(user, dossierText(ctx.dossier, opts), dossierText(ctx.dossier, { ...opts, quoteNone: true }));
    }
    user = beforeBreak(user, deskRulesText(ctx, "copy_chief"));
    const faults = deskFaultsText(args.draft.sections, spec, ctx.claims ?? [], "copy_chief", exemptTermsFor(ctx));
    return faults ? `${user}\n\n${faults}` : user;
  },
};
