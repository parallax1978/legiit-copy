/**
 * Revise prompt, version 32: version 31's messages, and the revision of a piece that opens on the reader or quotes no
 * stranger (docs/04 Section 9, the owner's rule of 2026-12-10 for the cold email). On the cold emails the owner
 * rejected, a revision kept the sender's self-introduction because the copy chief had protected it, wrote new lines
 * that credited a forum, and nothing told the reviser that the line stating the reader's own state was a fact on file.
 *
 * The system text gains one rule for such a piece. The user message, which is built in code and so acts on deploy,
 * gains the reader as the user gave him and the format's rules for this revision, reads the facts with the reader's
 * own state as a fact and with a row that adds a price to a row it repeats kept as a fact of its own, reads each
 * failed gate as a plain sentence, and names the sentences the two machine gates count in the draft. Every other format's message is version 31's, character for character.
 */
import { OFFER_TERMS_RULE, revisePrompt as prev, type ReviseArgs } from "./revise.v31.ts";
import type { PromptModule } from "./types.ts";
import { dealText, factsText } from "../draft/brief_text.ts";
import { parseOptions } from "../draft/options.ts";
import { beforeBreak, deskFaultsText, deskMechanical, deskRulesText, exemptTermsFor, readsDeskRules, swapBlock } from "../draft/reader_facts.ts";
import { opensOnReader } from "../tells.ts";

export type { ReviseArgs };
export { OFFER_TERMS_RULE };

export const READER_FIRST_REVISION = `In a piece whose format says line one is about the reader (the message names it under IN THIS PIECE LINE ONE IS ABOUT THE READER), the line that states the reader as the user gave him is kept through every note: it is a fact on file, never an invented observation and never a weakening admission, and a note that would cut it, replace it or put the sender before it is applied to the rest of its block. A sentence about the sender before the sign-off is cut, or rewritten as what the reader gets, done for his own business; the sender's trade with "like yours" added is still the sender's trade. Where the format says the piece quotes no one, a quoted or cited stranger's point is said as the sender's own plain sentence, with no quotation marks, no source and no tag, or it is cut. The desk keeps the opening as written when a revision replaces the reader's fact or puts the sender first, and reverts a block that gains a sentence about the sender or a stranger's line.`;

export const revisePrompt: PromptModule<ReviseArgs> = {
  ...prev,
  version: 32,
  system: `${prev.system}\n\n${READER_FIRST_REVISION}`,
  user: (ctx, args) => {
    const spec = ctx.format;
    if (!readsDeskRules(spec)) return prev.user(ctx, args);
    let user = prev.user(ctx, { ...args, mechanical: deskMechanical(args.mechanical) });
    if (opensOnReader(spec)) {
      const options = parseOptions(ctx.generation.options);
      user = swapBlock(user, factsText(ctx.claims, spec), factsText(ctx.claims, spec, exemptTermsFor(ctx), { figures: true }));
      user = swapBlock(user, dealText(ctx.variant, ctx.brief, ctx.claims, spec, options), dealText(ctx.variant, ctx.brief, ctx.claims, spec, options, { figures: true }));
    }
    user = beforeBreak(user, deskRulesText(ctx, "reviser"));
    const faults = deskFaultsText(args.draft.sections, spec, ctx.claims ?? [], "reviser", exemptTermsFor(ctx));
    return faults ? `${user}\n\n${faults}` : user;
  },
};
