/**
 * What to tell the user when a source could not be read: which one, why in plain words, and what to do next.
 * The reader (the ingest-source function) reports in its own terms ("fetch failed: HTTP 403"); these turn that
 * into a sentence a person can act on. Pure: used by the server actions and by the sources list.
 */
import { MIN_PAGE_WORDS } from "@/lib/page-format";

export type SourceKind = "url" | "file" | "text";

export interface UnreadSource {
  kind: SourceKind;
  /** how the user knows it: the site and path, the file's name, "your description" */
  label: string;
  /** why, in plain words, written to sit inside brackets or after a colon */
  reason: string;
  /** the page opened but gave back too few words to write from; it stays on the offer */
  thin?: boolean;
}

/** What an add-sources call hands back: how many were read, what was not, and whether the brief is being built. */
export interface SourcesAdded {
  /** sources of this call that were read (the ones the offer already held count too) */
  count: number;
  /** sources that could not be read, or were read short; the rest went through */
  unread: UnreadSource[];
  /** one quiet sentence for the caller to show when something was left unread, else null */
  note: string | null;
  /** the brief is being built from the sources now */
  building: boolean;
}

/** The most a reason carried over from the reader's own words may run. */
const REASON_MAX = 140;

function asKind(kind: string | null | undefined): SourceKind {
  return kind === "file" || kind === "text" ? kind : "url";
}

/** Why a source could not be read, in plain words. Lowercase, no full stop: it sits inside brackets or after a colon. */
export function plainReadReason(raw: string | null | undefined, kind: string | null = "url"): string {
  const k = asKind(kind);
  const msg = (raw ?? "").trim();
  const m = msg.toLowerCase();
  if (!m) return "no reason was given";
  const http = /\bhttp (\d{3})\b/.exec(m);
  if (http) {
    const code = Number(http[1]);
    if (code === 401 || code === 403 || code === 451) return "the site refused the request";
    if (code === 404 || code === 410) return "there is no page at that address";
    if (code === 429) return "the site is turning requests away for now";
    if (code >= 500) return "the site answered with an error";
    return `the site answered with error ${code}`;
  }
  if (m.includes("could not be resolved")) return "no site answers at that address";
  if (m.includes("not public") || m.includes("private address")) return "that address is not on the public web";
  if (m.includes("redirect")) return "the address keeps redirecting";
  const size = /exceeds (\d+(?:\.\d+)?) ?mb/.exec(m);
  if (size) return `it is larger than ${size[1]} MB, the most that can be read`;
  if (m.includes("no text could be extracted")) return k === "file" ? "no text could be read from it" : "there is no text on it to read";
  if (m.includes("text source is empty")) return "it is empty";
  if (m.includes("invalid url") || m.includes("only http") || m.includes("no host") || m.includes("credentials")) return "it is not a web address that can be opened";
  if (m.includes("download failed") || m.includes("storage_path")) return "the upload could not be opened";
  if (/timed? ?out|timeout|aborted|deadline/.test(m)) return k === "file" ? "reading it took too long" : "the site took too long to answer";
  if (/certificate|\btls\b|\bssl\b/.test(m)) return "the site's security certificate was refused";
  if (/error sending request|connection|connect|econn|refused|reset by peer|unreachable/.test(m)) return "the site did not answer";
  if (/^(?:ingest-source|extract-offer): |edge function|non-2xx|failed to send|failed to fetch|relay error/.test(m)) return "our page reader did not respond";
  // the reader's own words, when nothing above fits: shorter, and written to sit in a sentence
  let rest = msg.replace(/\s+/g, " ").replace(/[.\s]+$/, "");
  if (rest.length > REASON_MAX) rest = `${rest.slice(0, REASON_MAX - 3).trimEnd()}...`;
  return /^[A-Z][a-z]/.test(rest) ? rest[0].toLowerCase() + rest.slice(1) : rest;
}

/** A page that opened and gave back next to nothing: an app that draws itself in the browser, or a login wall. */
export function thinReadReason(words: number): string {
  return `it gave back only ${words} word${words === 1 ? "" : "s"}, so it probably draws itself in the browser or sits behind a login`;
}

/** A fetched page holds enough to write from. */
export function pageIsThin(words: number): boolean {
  return words < MIN_PAGE_WORDS;
}

/** How the user knows a source: the site and path for a page, the file's name, "your description" for typed text. */
export function sourceLabel(row: { kind: string; url?: string | null; title?: string | null }): string {
  if (row.url) {
    try {
      const u = new URL(row.url);
      const label = `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
      return label.length > 60 ? `${label.slice(0, 57)}...` : label;
    } catch {
      return row.url;
    }
  }
  if (row.kind === "file") return row.title?.trim() || "the document";
  if (row.kind === "text") return "your description";
  return row.title?.trim() || "the source";
}

const WHAT_NEXT = { one: "Paste its text into the box or describe the offer in a sentence.", many: "Paste their text into the box or describe the offer in a sentence." };

/**
 * The message tells the user to change what the one box holds (paste the page's text, describe the offer). A screen
 * whose box is a long way from its button says such a message at the box, and puts the cursor there.
 */
export function asksForTheBox(message: string): boolean {
  return message.endsWith(WHAT_NEXT.one) || message.endsWith(WHAT_NEXT.many);
}

function listed(unread: UnreadSource[]): string {
  const shown = unread.slice(0, 3).map((u) => `${u.label}: ${u.reason}`);
  const more = unread.length - shown.length;
  return more > 0 ? `${shown.join("; ")}; and ${more} more` : shown.join("; ");
}

/** Nothing the user gave could be read: the reason, and what to do. Shown as the error, with everything typed kept. */
export function nothingReadMessage(unread: UnreadSource[]): string {
  if (unread.length === 0) return `Nothing could be read. ${WHAT_NEXT.one}`;
  if (unread.length === 1) {
    const [u] = unread;
    const what = u.kind === "file" ? "That document" : u.kind === "text" ? "Your description" : "That page";
    return `${what} could not be read (${u.reason}). ${WHAT_NEXT.one}`;
  }
  const kinds = new Set(unread.map((u) => u.kind));
  const what = kinds.size > 1 ? "None of that" : kinds.has("file") ? "None of those documents" : "None of those pages";
  const sameReason = unread.every((u) => u.reason === unread[0].reason);
  return `${what} could be read (${sameReason ? unread[0].reason : listed(unread)}). ${WHAT_NEXT.many}`;
}

/** Some of what the user gave was read and some was not: one quiet sentence, or null when all of it was read. */
export function partialReadNote(unread: UnreadSource[]): string | null {
  if (unread.length === 0) return null;
  if (unread.length === 1) {
    const [u] = unread;
    if (u.thin) return `${u.label} was read, but ${u.reason}. The copy leans on the rest.`;
    return `${u.label} could not be read (${u.reason}). The rest was read, and the copy is written from that.`;
  }
  return `${unread.length} sources could not be read (${listed(unread)}). The rest was read, and the copy is written from that.`;
}

// ---------------------------------------------------------------- what follows the reads

/** One source of an add-sources call, after the reader has had its turn. */
export interface ReadSource {
  id: string;
  kind: SourceKind;
  label: string;
  /** its text was read and stored */
  done: boolean;
  /** the reader's own reason when it was not */
  error: string | null;
  /** the words a fetched page gave back; absent for a file, typed text, or a page read in the browser */
  words?: number;
}

export interface SettleFacts {
  /** the sources this call added (or found waiting), after their reads */
  sources: ReadSource[];
  /** addresses and files of this call the offer had already read */
  held: number;
  /** the offer has a brief already */
  hasBrief: boolean;
  /** the offer's setup answers say what the product is */
  setupSaysWhat: boolean;
  /** the offer holds other sources that were read (earlier ones, or pages the reader found from this call's) */
  otherRead: boolean;
}

/**
 * Which of a call's sources count as read, and what to tell the user about the rest.
 *   a source the reader could not read            unread, with the reason in plain words
 *   a fetched page that gave back next to nothing  read when the offer has anything else to stand on (it is one more
 *                                                  source, and the user is told it came back short); unread when it
 *                                                  would be the only ground to build on
 *   everything else                                read
 * "Anything else" is another source read in this call, one the offer already held, a brief, setup answers that say
 * what the product is, or other sources read before.
 */
export function settleReads(f: SettleFacts): { read: string[]; unread: UnreadSource[] } {
  const failed = f.sources.filter((s) => !s.done);
  const thin = f.sources.filter((s) => s.done && s.kind === "url" && s.words !== undefined && pageIsThin(s.words));
  const solid = f.sources.filter((s) => s.done && !thin.includes(s));
  const standing = solid.length > 0 || f.held > 0 || f.hasBrief || f.setupSaysWhat || f.otherRead;
  return {
    read: [...solid, ...(standing ? thin : [])].map((s) => s.id),
    unread: [
      ...failed.map((s) => ({ kind: s.kind, label: s.label, reason: plainReadReason(s.error, s.kind) })),
      ...thin.map((s) => ({ kind: "url" as const, label: s.label, reason: thinReadReason(s.words ?? 0), thin: true })),
    ],
  };
}

/**
 * Whether an add-sources call starts the brief build, once its sources are read:
 *   something new was read                                        yes: the brief has to take it in
 *   nothing new, the offer has no brief and none is being built   yes: an earlier call read the sources and died
 *                                                                 before it got this far
 *   nothing new otherwise                                         no: the same press repeated starts nothing twice
 */
export function buildFollows(f: { fresh: boolean; hasBrief: boolean; status: string }): boolean {
  return f.fresh || (!f.hasBrief && f.status !== "extracting");
}

/**
 * Whether the one-box flow, sent again from a kept draft, may fill in the offer its first try made. Otherwise it
 * makes a new one and leaves that offer alone. The offer is this form's to change only while it is still what the
 * form left behind:
 *   a piece was written from it                             no: it is a working offer now
 *   its name or answers are not what this form last sent    no: someone changed them on the offer's own page
 *   nothing was read into it and it has no brief            yes: the empty shell of a try that failed
 *   it was built out                                        only when it holds what is being sent again (the same
 *                                                           description, or every address): the first try finished
 *                                                           on the server after the browser gave up on it
 * A second offer for the same thing is the safe mistake here; writing over a built offer is not.
 */
export function retryMayReuse(f: { hasGeneration: boolean; basicsAsSent: boolean; builtOut: boolean; sameDescription: boolean; sameAddresses: boolean }): boolean {
  if (f.hasGeneration || !f.basicsAsSent) return false;
  return !f.builtOut || f.sameDescription || f.sameAddresses;
}

/**
 * An offer a piece cannot be written from yet: no brief, nothing read into it, no build running and no setup answer
 * saying what the product is. A try that could read nothing leaves one behind (it is kept for the retry). It is not
 * offered as a pick, and a piece is not started on it.
 */
export function nothingToWriteFrom(f: { status: string; hasBrief: boolean; readSources: number; saysWhatItIs: boolean }): boolean {
  return f.status !== "extracting" && !f.hasBrief && f.readSources === 0 && !f.saysWhatItIs;
}

/** What the server says when a piece is asked for from such an offer (a link to it, or a piece written again). */
export const NOTHING_TO_WRITE_FROM = "This offer has nothing to write from yet. Add a link, a document or a description on its page first.";

/**
 * The brief build was asked for and did not start: what to tell the user, from the builder's own reason. Shown on
 * the offer page, where Build the brief and Re-run extraction are.
 */
export function buildNotStartedMessage(raw: string | null | undefined): string {
  const m = (raw ?? "").toLowerCase();
  if (m.includes("at least one ingested source") || m.includes("no other source")) return "There is nothing to build the brief from yet. Add a source that can be read, or describe the offer in a sentence, then build the brief.";
  if (m.includes("not found")) return "The brief did not start building: the offer could not be found. Reload the page and try again.";
  if (m.includes("editor") || m.includes("forbidden") || m.includes("not allowed") || m.includes("permission")) return "The brief did not start building: your access to this workspace is read-only.";
  return "The brief did not start building: our side did not respond. Try again in a minute.";
}
