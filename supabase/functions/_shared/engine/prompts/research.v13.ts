/**
 * Research prompt, version 13: version 12's system text, and a second collection pass that knows a product with no
 * URL in the brief may have no pages of its own. Version 12 told the model, with no URL to open first, to "search for
 * the product and its competitors by name", then to settle who speaks for the product, its refund terms and its
 * guarantee from the product's own pages. An offer typed in one box has no URL, and its name may be a plain
 * description ("24-hour website") that other businesses' pages also carry: a page found under that name is another
 * business's, and its terms, guarantee, founder or reviews would be written into this offer's facts. Version 13 says
 * so in both places, only when the brief holds no URL to open first. Every other message is version 12's, character
 * for character.
 */
import prev from "./research.v12.ts";
import type { ResearchArgs } from "./research.v1.ts";
import type { PromptModule } from "./types.ts";

export * from "./research.v12.ts";

/** The second pass's empty <fetch_first>, as version 12 writes it. */
export const NO_URLS_V12 = "(no URLs in the brief; search for the product and its competitors by name)";

/** The same, as version 13 writes it. */
export const NO_URLS =
  "(no URLs in the brief. Search for the kind of product the brief's one_line describes and the businesses that sell it. This product may have no public pages of its own. A page is this product's only when it sells this product, from this seller, at the brief's price; any other page under the same or a similar name is another business's, and none of its terms, guarantee, founder, reviews or results is this product's: what it says is a competitor's.)";

/** The second pass's line that settles what the brief leaves unknown, as version 12 opens it. */
export const SETTLE_V12 = "Settle what the brief leaves unknown instead of leaving it to the user:";

/** What version 13 adds after that line when the brief holds no URL to open first. */
export const SETTLE_NO_URLS =
  "With no URL in the brief, settle these only from a page that is this product's by the test in <fetch_first>. When no page passes it, record none of them.";

/** True when the message is the second collection pass with nothing to open first. */
const noUrlsPassTwo = (args: ResearchArgs) => args.phase === "collect" && (args.pass ?? 1) === 2 && args.fetchFirst.length === 0;

/** Version 12's message with the two passages above swapped in; any other message is returned unchanged. */
export function noUrlsUser(user: string, args: ResearchArgs): string {
  if (!noUrlsPassTwo(args)) return user;
  let out = user.replace(NO_URLS_V12, () => NO_URLS);
  const at = out.indexOf(SETTLE_V12);
  if (at >= 0) {
    const end = out.indexOf("\n", at);
    const cut = end < 0 ? out.length : end;
    out = `${out.slice(0, cut)} ${SETTLE_NO_URLS}${out.slice(cut)}`;
  }
  return out;
}

const prompt: PromptModule<ResearchArgs> = { ...prev, version: 13, user: (ctx, args) => noUrlsUser(prev.user(ctx, args), args) };

export default prompt;
