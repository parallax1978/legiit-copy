import { unstable_isUnrecognizedActionError, unstable_rethrow } from "next/navigation";

/**
 * A server action that ends in redirect() does not answer the client that awaited it. In this Next.js version
 * (15.5: client/components/router-reducer/reducers/server-action-reducer.js) the awaited promise is REJECTED with the
 * framework's own redirect error, so the redirect boundary above the page can finish the navigation; only when the
 * response carries no page data does it resolve, with undefined, while the browser loads the new address.
 *
 * So a try/catch around such a call sees the redirect as a thrown error. It is not a failure: it has to be thrown on
 * untouched, never shown and never swallowed. This says whether a caught error is one of those (a redirect, a
 * not-found and the like), using the framework's own test so the check cannot drift from it.
 */
export function isNavigationSignal(error: unknown): boolean {
  try {
    unstable_rethrow(error);
    return false;
  } catch {
    return true;
  }
}

/**
 * The app was updated while this page was open: the page asks for a server action the new version no longer has,
 * and the framework throws its own error for that on the client. Pressing the button again can never work; only a
 * reload loads the new version. The framework's own test decides; the error's name is checked as well, for a copy
 * of the class the test does not know (two bundles of the framework on one page).
 */
export function isStaleAppError(error: unknown): boolean {
  if (unstable_isUnrecognizedActionError(error)) return true;
  return !!error && typeof error === "object" && (error as { name?: unknown }).name === "UnrecognizedActionError";
}

/** A picked document cannot be kept by a browser: a reload loses it, and the message that advises one says so. */
const PICK_AGAIN = " Documents need picking again.";

/**
 * What a one-box screen says for that: the way out, and what the reload keeps. What was typed is kept in this
 * browser and comes back; a picked document has to be picked again.
 */
export function staleAppMessage(hasDocuments = false): string {
  return `The app was updated while this page was open. Reload the page; what you typed comes back.${hasDocuments ? PICK_AGAIN : ""}`;
}

/**
 * What it says for any other call that never got an answer (a dropped connection, a session that ended in another
 * tab). `button` is the name of the button to press again; the reload is the way out when that keeps failing.
 */
export function didNotGoThrough(button: string, hasDocuments = false): string {
  return `That did not go through. Nothing you typed is lost. Check your connection and press ${button} again. If it keeps failing, reload the page; what you typed comes back.${hasDocuments ? PICK_AGAIN : ""}`;
}

/**
 * The same two messages for a form that keeps no copy of what it holds (the Add sources dialog): a reload empties
 * it, so what was typed has to be copied out first. `typed` says whether it holds anything typed or pasted.
 */
export function staleAppMessageNothingKept(typed: boolean): string {
  return typed ? "The app was updated while this page was open. Copy what you typed, reload the page, then add it again." : "The app was updated while this page was open. Reload the page, then add it again.";
}

export function didNotGoThroughNothingKept(typed: boolean): string {
  return `That did not go through. Nothing here is lost. Check your connection and try again. If it keeps failing, ${typed ? "copy what you typed, reload the page and add it again" : "reload the page and add it again"}.`;
}
