/**
 * The name a new offer's "Signed by" starts with, so the user rarely has to type it and never twice.
 *   his own name from his profile, when he has set one
 *   otherwise the name he last had copy signed with in this workspace, when every recent offer that names a
 *   signer names that same person (lastSignerFrom below)
 *   otherwise nothing: the field stays empty and the copy is signed as the offer's own pages say
 * A profile made by signing in with an email link holds the part of the address before the @ as its name
 * ("c.walker", "info"). That is a placeholder, not a name to sign a letter with, so it is never used.
 */
export function signerDefault({ profileName, email, lastSigner }: { profileName: string | null | undefined; email: string | null | undefined; lastSigner: string | null | undefined }): string {
  const name = (profileName ?? "").trim();
  const mailbox = (email ?? "").split("@")[0].trim();
  // exactly the mailbox name, letter for letter: "Dana" typed by dana@ is a name he chose, "dana" is what sign-in left
  const placeholder = !name || name.includes("@") || (!!mailbox && name === mailbox);
  if (!placeholder) return name.slice(0, 120);
  return (lastSigner ?? "").trim().slice(0, 120);
}

/**
 * The name copy was last signed with here, as a default for the next offer: the signer of the most recent offer that
 * names one, but only when every recent offer that names a signer names that same person. Someone who writes for
 * several clients has offers signed by different people; the last client's signer in the field looks like a
 * considered default and is easy to leave, so the next client's emails would go out under the wrong name. Then the
 * field starts empty. `setups` are offers' setup answers, newest first. Names are compared without regard to case
 * or spacing; the newest spelling is the one returned.
 */
export function lastSignerFrom(setups: readonly unknown[]): string {
  const same = (name: string) => name.toLowerCase().replace(/\s+/g, " ");
  let latest = "";
  for (const setup of setups) {
    if (!setup || typeof setup !== "object" || Array.isArray(setup)) continue;
    const raw = (setup as Record<string, unknown>).speaker_name;
    const name = typeof raw === "string" ? raw.trim() : "";
    if (!name) continue;
    if (!latest) latest = name;
    else if (same(name) !== same(latest)) return "";
  }
  return latest;
}
