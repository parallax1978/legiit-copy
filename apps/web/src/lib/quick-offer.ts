/**
 * One box to an offer: what the user typed or pasted under "What are you selling, and who is it for?" is split into
 * the web addresses to read and the description in his own words. Pure and conservative: a wrong guess sends the
 * reader to a stranger's site and takes the word out of his sentence, so the two are decided apart.
 *
 *   A link he gave as a link (https://, www., a path), or a bare domain that stands apart from his words (a line or a
 *   sentence of its own, in brackets, after "see" or "my site is", set off by a colon or a dash), is read and taken
 *   out of the description.
 *   A bare domain used as a word in a sentence ("an alternative to Fiverr.com", "Legiit.com is a marketplace") stays
 *   in the sentence exactly as typed and is not read: the box names it and offers to read it with one press.
 *
 * The box shows what was found before anything is read.
 */

export interface QuickInput {
  /** addresses to read, in the order typed, no repeats, five at most; a bare domain is given https:// */
  urls: string[];
  /** the words: the text with the addresses that stand apart from it taken out, tidied */
  description: string;
  /** sites named inside a sentence, as addresses: left in the words, and read only when the user asks for it */
  mentioned: string[];
  /** words that look like an address on an ending that is also a word ("greatsoap.shop"): not read as typed */
  near: string[];
  /** the address the offer can be named after: the first that stands apart from the words, else the first given as a link */
  site: string | null;
}

export interface QuickOptions {
  /** sites named inside a sentence that the user asked to have read as well (as listed in mentioned) */
  include?: readonly string[];
}

/** The most addresses one box hands to the reader: they are opened in one call, inside its time budget. */
export const QUICK_MAX_URLS = 5;
/** A description says what is being sold from this many words up. */
export const QUICK_MIN_WORDS = 3;
/** The setup answer the description fills (offers.setup.product_sentence) keeps this many characters. */
export const QUICK_SENTENCE_MAX = 500;
const NAME_WORDS = 6;
const NAME_MAX = 80;

/** Endings a bare domain may have with nothing else to mark it as an address: none is an English word or a file type. */
const SAFE_TLDS = new Set(
  "com net org io co ai app dev biz xyz tv fm ly gg cc edu gov uk ca au de fr es nl eu ch se dk fi ie nz jp kr cn br mx za sg hk ph pt ru tr vn th ae il gr cz ro hu ua pl ee lt lv".split(" "),
);
/**
 * Real endings that are also plain words ("it", "me", "shop", "info"): a missing space after a full stop makes one
 * of these out of two sentences, so a bare domain needs a path or a www. in front before it counts.
 */
const WORDY_TLDS = new Set(
  (
    "it is in me to so no be at am as by do my us id shop store online site tech pro club agency studio design media digital marketing solutions services " +
    "consulting academy courses training coach fitness health care clinic law legal finance money capital ventures group team company business works life live " +
    "world global today news blog link click email cloud software systems network tools guide expert community social video art page bio mobi travel jobs careers " +
    "events church foundation name plus vip top fun one info"
  ).split(" "),
);
/** File types that end a name the way a domain ending does: never an address, whatever stands in front. */
const FILE_ENDINGS = new Set(
  "pdf doc docx txt md rtf csv xls xlsx ppt pptx key pages numbers png jpg jpeg gif svg webp bmp mov avi mkv zip rar tar gz js ts jsx tsx json html htm css scss py rb rs sh ps php exe dmg pkg apk".split(" "),
);
/** Names that read like a domain and are not one: the .NET family, and two degrees. */
const NOT_SITES = new Set(["asp.net", "vb.net", "ado.net", "ml.net", "b.com", "m.com"]);

const OPENERS = /^[(\[{<"'“‘«]+/;
const SENTENCE_MARKS = ".,;:!?\"'”’»…>";
const CLOSING: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const BARE = /^((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+)([a-z]{2,24})(:\d{2,5})?([/?#]\S*)?$/i;
/** Marks where an address stood, so the words left around it can be tidied. */
const GAP = "\u0000";

/** An address as it is stored: lowercase scheme and host, no lone trailing slash. Null when it is not a web address to read. */
function cleanAddress(candidate: string): string | null {
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (!/^[a-z0-9.-]+$/i.test(u.hostname) || !u.hostname.includes(".") || u.hostname.startsWith(".") || u.hostname.endsWith(".")) return null;
  const path = u.pathname === "/" && !u.search && !u.hash ? "" : u.pathname;
  return `${u.protocol}//${u.host}${path}${u.search}${u.hash}`;
}

function count(s: string, ch: string): number {
  return s.split(ch).length - 1;
}

/** Closing marks that belong to the sentence, not the address: a full stop, a comma, a bracket the address never opened. */
function splitTail(s: string): [string, string] {
  let core = s;
  let tail = "";
  while (core) {
    const last = core[core.length - 1];
    const opener = CLOSING[last];
    if (!SENTENCE_MARKS.includes(last) && !(opener && count(core, last) > count(core, opener))) break;
    tail = last + tail;
    core = core.slice(0, -1);
  }
  return [core, tail];
}

interface Found {
  url: string;
  before: string;
  after: string;
  /** typed as a bare domain: no scheme, no www. in front, no path. Only these can be a word in a sentence. */
  bare: boolean;
  /** "example.com's": the word belongs to the words around it */
  possessive: boolean;
}

/** A run of non-space characters taken apart as a bare domain would be; null when it has no such shape (an email never has). */
function bareParts(token: string) {
  if (token.includes("@")) return null;
  const before = OPENERS.exec(token)?.[0] ?? "";
  let rest = token.slice(before.length);
  const possessive = /['’]s$/i.exec(rest);
  if (possessive) rest = rest.slice(0, -possessive[0].length);
  const [core, tail] = splitTail(rest);
  const m = BARE.exec(core);
  if (!m) return null;
  const [, labels, tld, port = "", path = ""] = m;
  const host = (labels + tld).toLowerCase();
  const ending = tld.toLowerCase();
  if (FILE_ENDINGS.has(ending) || NOT_SITES.has(host)) return null;
  return { before, core, tail, possessive: possessive?.[0] ?? "", labels, tld, ending, host, port, path, www: /^www\./i.test(core) && labels.split(".").length > 2 };
}

/**
 * The address in one run of non-space characters, with what stood before and after it; null when there is none.
 * lone: the token is the only thing on its line. Such a line cannot be two sentences with a missing space, so a
 * domain there is taken whatever its ending ("greatsoap.shop", "acme.us") and however it is capitalised.
 */
function readToken(token: string, lone = false): Found | null {
  const scheme = /https?:\/\//i.exec(token);
  if (scheme) {
    const [core, after] = splitTail(token.slice(scheme.index));
    const url = cleanAddress(core);
    return url ? { url, before: token.slice(0, scheme.index), after, bare: false, possessive: false } : null;
  }
  // a bare domain: the whole token, wrappers and sentence marks aside, has to be the address
  const p = bareParts(token);
  if (!p) return null;
  if (!p.www && !lone) {
    // "product.It works", "end.Net profit": an ending that starts with a capital is a new sentence, unless all of it is in capitals
    if (p.tld !== p.ending && p.core !== p.core.toUpperCase()) return null;
    if (!(SAFE_TLDS.has(p.ending) || (p.path && WORDY_TLDS.has(p.ending)))) return null;
  }
  const url = cleanAddress(`https://${p.host}${p.port}${p.path}`);
  return url ? { url, before: p.before, after: p.possessive + p.tail, bare: !p.www && !p.port && !p.path, possessive: !!p.possessive } : null;
}

/**
 * A word that could be a site on an ending that is also a plain word ("greatsoap.shop", "dana.me"), which is not
 * taken for one inside a line: the box says so and what to do. In small letters only, so "product.It works" is left out.
 */
function nearAddress(token: string): string | null {
  const p = bareParts(token);
  if (!p || p.www || p.port || p.path || p.possessive || SAFE_TLDS.has(p.ending)) return null;
  if (p.core !== p.core.toLowerCase() || p.labels.replace(/\.$/, "").split(".").some((label) => label.length < 2)) return null;
  return cleanAddress(`https://${p.host}`) ? p.core : null;
}

/** Two spellings of one page: the scheme, a leading www. and a trailing slash aside. */
function addressKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return url;
  }
}

/** Words that only point at a link ("here is my site:", "I sell this"): a description made of nothing else says nothing. */
const POINTERS = new Set(
  (
    "here heres here's is are was this that these those the a an my our your their its it it's link links url urls address site sites website websites web page pages " +
    "sales landing home homepage store shop gig listing product offer at on see visit check out look read below above attached please to go for and or of in from via " +
    "more info details find found can you be both also plus with i i'm im we we're sell selling sells promote promoting"
  ).split(" "),
);
/**
 * Words that do nothing but lead up to an address ("see", "my site is", "more at"): a bare domain in a clause made of
 * these is the user's link, not a word in his sentence. Left out on purpose: "on", "from", "via", "with" and "in"
 * ("I sell on Etsy.com", "integrates with QuickBooks.com"), and the words for what he does ("I sell").
 */
const LEAD_UPS = new Set(
  (
    "here here's heres this that is are it it's its the a an my our mine ours link links url urls address site sites website websites web page pages homepage home " +
    "sales landing store shop see visit check out look read more info details find found go to at for online live us me please below above"
  ).split(" "),
);
/** A colon or a dash after one of these leads into what the sentence is about, not into the user's link ("Integrates with: salesforce.com"). */
const LEADS_IN = new Set("with on in to from like than vs versus for by via at of and or including use uses using".split(" "));
/** One of these in front of a word that could be a site says it is one ("my site is greatsoap.shop and ..."). */
const NEAR_LEADS = new Set("is at see visit site website link url called".split(" "));
/** Only marks, no word: what a line can be left as once its address is gone. */
const ONLY_MARKS = /^[\s!-\/:-@\[-`{-~\u2013\u2014•·…“”‘’«»]*$/;

/** A word as the lists above hold it: small letters, curly apostrophes straight, the marks at its edges gone. */
const wordOf = (token: string) => token.toLowerCase().replace(/’/g, "'").replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
const wordsOf = (s: string) => s.split(/\s+/).map(wordOf).filter(Boolean);
const onlyPointers = (s: string) => wordsOf(s).every((w) => POINTERS.has(w));

/** A line an address was taken out of: the brackets that held it, the word that led up to it and the marks left at its edges go with it. */
function tidyGapLine(line: string): string {
  let s = line;
  s = s.replace(new RegExp(`[(\\[{<"'\\u201c\\u2018\\u00ab]\\s*${GAP}\\s*[)\\]}>"'\\u201d\\u2019\\u00bb]`, "g"), GAP);
  // "a.com and b.com", "a.com, b.com": what joined two addresses joins nothing now
  s = s.replace(new RegExp(`${GAP}\\s*(?:,|;|&|\\+|\\||and|or|plus)\\s*(?=${GAP})`, "gi"), GAP);
  s = s.replace(new RegExp(`(^|\\s)(?:at|on|via|from|see|visit|here)[:\\s]*(?=${GAP})`, "gi"), "$1");
  // "First. [link]. Second.": the full stop that closed the link goes with it
  s = s.replace(new RegExp(`([.!?])(\\s*)${GAP}\\s*[.!?]`, "g"), `$1$2${GAP}`);
  s = s.split(GAP).join(" ");
  // "1. example.com": the number of a list item goes with its link
  s = s.replace(/^\s*\(?\d{1,3}[.)]\s*$/, "");
  s = s
    .replace(/\s+/g, " ")
    .replace(/ +([,.;:!?])/g, "$1")
    .trim();
  s = s.replace(/^[-\u2013\u2014:,;|•*·>.\s]+/, "").replace(/[-\u2013\u2014:,;|(\[\s]+$/, "");
  return ONLY_MARKS.test(s) ? "" : s;
}

function tidy(marked: string, hadAddress: boolean): string {
  const lines: string[] = [];
  for (const line of marked.split("\n")) {
    if (line.includes(GAP)) {
      const t = tidyGapLine(line);
      // a line that only led up to its link ("Site: example.com") goes with it
      if (t && !onlyPointers(t)) lines.push(t);
    } else {
      // his own lines stay as typed, runs of spaces aside
      lines.push(line);
    }
  }
  const s = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return hadAddress && s && onlyPointers(s) ? "" : s;
}

/** Where a clause stops: the edge of the line, the end of a sentence, a mark that sets words apart, or the bracket that holds it. */
type Edge = "line" | "sentence" | "colon" | "semi" | "comma" | "dash" | "bracket";

/** What joins two addresses given one after the other ("a.com, b.com and c.com"). */
const JOINER = /^(?:[,;&+|]|and|or|plus)$/i;
const DASH = /^[-\u2013\u2014|]+$/;
const ENDS = ".!?…";

/** How a word closes the clause it is in, when it does. A full stop after an abbreviation closes nothing. */
function endOf(token: string): Edge | null {
  const tail = /[.,;:!?…)\]}"'”’»]+$/.exec(token)?.[0] ?? "";
  if (/[!?…]/.test(tail)) return "sentence";
  if (tail.includes(".")) return ABBREVIATION.test(token.slice(0, token.length - tail.length)) ? null : "sentence";
  if (tail.includes(":")) return "colon";
  if (tail.includes(";")) return "semi";
  if (tail.includes(",")) return "comma";
  return null;
}

/** The same for the marks left after an address. Inside a bracket, the bracket closing comes first. */
function edgeAfter(after: string, bracketed: boolean): Edge | null {
  if (bracketed && /[)\]}>]/.test(after)) return "bracket";
  if (/[.!?…]/.test(after)) return "sentence";
  if (after.includes(":")) return "colon";
  if (after.includes(";")) return "semi";
  if (after.includes(",")) return "comma";
  return null;
}

interface Clause {
  /** the first and last token of the clause the addresses stand in */
  start: number;
  end: number;
  left: Edge;
  right: Edge;
  /** the words of the clause other than the addresses and what joins them */
  words: string[];
  /** the word in front of the mark that opens the clause ("Integrates with: ...") */
  guard: string;
}

/** Where the clause that runs up to token i (i not counted) starts, and what sets it off there. */
function reachLeft(toks: string[], hits: (Found | null)[], i: number): Pick<Clause, "start" | "left" | "guard"> {
  let start = i;
  for (let k = i - 1; k >= 0; k--) {
    const t = toks[k];
    if (DASH.test(t)) return { start, left: "dash", guard: wordOf(toks[k - 1] ?? "") };
    const e = hits[k] ? edgeAfter(hits[k]!.after, false) : endOf(t);
    if (e) return { start, left: e, guard: wordOf(t) };
    start = k;
    if (/^[(\[{]/.test(t)) return { start, left: "bracket", guard: "" };
  }
  return { start, left: "line", guard: "" };
}

/** The clause around the addresses at tokens i to j: the words that belong with them, and what sets it off on each side. */
function clauseOf(toks: string[], hits: (Found | null)[], i: number, j: number): Clause {
  const { start, left, guard } = /[(\[{<]/.test(hits[i]!.before) ? { start: i, left: "bracket" as Edge, guard: "" } : reachLeft(toks, hits, i);
  let end = j;
  let right: Edge | null = edgeAfter(hits[j]!.after, left === "bracket");
  if (!right) {
    right = "line";
    for (let k = j + 1; k < toks.length; k++) {
      const t = toks[k];
      if (DASH.test(t)) {
        right = "dash";
        break;
      }
      end = k;
      if (left === "bracket" && /[)\]}]/.test(t)) {
        right = "bracket";
        break;
      }
      const e = hits[k] ? edgeAfter(hits[k]!.after, false) : endOf(t);
      if (e) {
        right = e;
        break;
      }
    }
  }
  const words: string[] = [];
  for (let k = start; k <= end; k++) {
    if (k >= i && k <= j) continue;
    const w = wordOf(toks[k]);
    if (w) words.push(w);
  }
  return { start, end, left, right, words, guard };
}

interface Address {
  url: string;
  /** it stands apart from the words (see the top of the file) */
  apart: boolean;
  /** named inside a sentence, and read only because the user asked */
  asked: boolean;
}

interface Scan {
  found: Address[];
  mentioned: string[];
  near: string[];
  description: string;
}

function scan(raw: string, options: QuickOptions = {}): Scan {
  const found: Address[] = [];
  const mentioned: string[] = [];
  const near: string[] = [];
  const asked = new Set((options.include ?? []).map(addressKey));
  const take = (url: string, apart: boolean, wasAsked = false) => {
    const key = addressKey(url);
    const had = found.find((a) => addressKey(a.url) === key);
    if (!had) found.push({ url, apart, asked: wasAsked });
    else {
      had.apart ||= apart;
      had.asked &&= wasAsked;
    }
  };
  const text = raw
    .split(GAP)
    .join("")
    .replace(/\r\n?/g, "\n")
    .replace(/([,;|])(?=https?:\/\/)/gi, "$1 ");
  let cut = false;
  const lines = text.split("\n").map((line) => {
    const asTyped = line.replace(/[ \t\f\v]+/g, " ").trim();
    const toks = line.split(/\s+/).filter(Boolean);
    const lone = toks.filter((t) => !ONLY_MARKS.test(t)).length === 1;
    const hits = toks.map((t) => readToken(t, lone));
    toks.forEach((t, k) => {
      if (hits[k]) return;
      const word = nearAddress(t);
      if (word && !near.includes(word) && (k === toks.length - 1 || endOf(t) === "sentence" || NEAR_LEADS.has(wordOf(toks[k - 1] ?? "")))) near.push(word);
    });
    const out = [...toks];
    let changed = false;
    for (let i = 0; i < toks.length; i++) {
      if (!hits[i]) continue;
      // addresses given one after the other, with nothing but a joiner between them, are decided together
      let j = i;
      for (;;) {
        let k = j + 1;
        while (k < toks.length && !hits[k] && JOINER.test(toks[k])) k++;
        if (k < toks.length && hits[k] && /^[,;]?$/.test(hits[j]!.after) && !hits[k]!.before) j = k;
        else break;
      }
      const members: number[] = [];
      for (let k = i; k <= j; k++) if (hits[k]) members.push(k);
      let c = clauseOf(toks, hits, i, j);
      // "My site: example.com. It sells soap.": a label that does nothing but lead up to the link belongs to its clause
      const labelEnd = c.start - (c.left === "dash" ? 2 : 1);
      if ((c.left === "colon" || c.left === "dash") && labelEnd >= 0 && !hits[labelEnd] && c.words.every((w) => LEAD_UPS.has(w))) {
        const label = reachLeft(toks, hits, labelEnd);
        const words = toks.slice(label.start, labelEnd + 1).map(wordOf).filter(Boolean);
        if (words.length && words.every((w) => LEAD_UPS.has(w))) c = { ...c, ...label, words: [...words, ...c.words] };
      }
      // "write a cold email for example.com": the request leads up to the link the way "see" does
      const said = c.words.join(" ");
      const request = REQUEST.exec(said);
      const rest = request ? wordsOf(said.slice(request[0].length)) : c.words;
      const partOfTheWords = members.some((k) => hits[k]!.possessive);
      const pointing = !partOfTheWords && c.words.length > 0 && rest.every((w) => LEAD_UPS.has(w));
      // alone in its clause. Between commas it is one of a list ("Slack, Notion, monday.com"), not a link set apart
      const alone = !partOfTheWords && c.words.length === 0 && c.left !== "comma" && c.right !== "comma" && !((c.left === "colon" || c.left === "dash") && LEADS_IN.has(c.guard));
      const apart = alone || pointing;
      i = j;
      if (members.every((k) => hits[k]!.bare) && !apart) {
        // a word in his sentence: it stays where it is, and is read only when he asks
        for (const k of members) {
          const url = hits[k]!.url;
          if (!mentioned.some((m) => addressKey(m) === addressKey(url))) mentioned.push(url);
          if (asked.has(addressKey(url))) take(url, false, true);
        }
        continue;
      }
      for (const k of members) take(hits[k]!.url, apart);
      cut = true;
      changed = true;
      if (!pointing) {
        for (const k of members) out[k] = `${hits[k]!.before}${GAP}${hits[k]!.after}`;
        continue;
      }
      // the clause did nothing but lead up to the link ("see ...", "my site is ..."): it goes with it
      let keep = "";
      const last = toks[c.end];
      if (c.right === "bracket") {
        keep = last.slice(Math.max(last.lastIndexOf(")"), last.lastIndexOf("]"), last.lastIndexOf("}"), last.lastIndexOf(">")) + 1);
      } else if (c.right === "sentence" && c.start > 0 && (c.left === "comma" || c.left === "colon" || c.left === "semi" || c.left === "dash")) {
        // the sentence it closed still ends where it ended
        const mark = [...last].reverse().find((ch) => ENDS.includes(ch)) ?? ".";
        let p = c.start - 1;
        if (c.left === "dash") out[p--] = "";
        if (p >= 0 && out[p]) out[p] = out[p].replace(/[,:;]+$/, "") + mark;
      }
      for (let k = c.start; k <= c.end; k++) out[k] = "";
      out[c.start] = GAP + keep;
    }
    return changed ? out.filter(Boolean).join(" ") : asTyped;
  });
  const read = new Set(found.filter((a) => !a.asked).map((a) => addressKey(a.url)));
  return { found, mentioned: mentioned.filter((m) => !read.has(addressKey(m))), near, description: tidy(lines.join("\n"), cut) };
}

/**
 * The addresses to read and the description, out of whatever was typed or pasted into the box. A site named inside
 * a sentence is listed under mentioned and left unread, unless options.include asks for it.
 */
export function splitQuickInput(raw: string, options: QuickOptions = {}): QuickInput {
  const { found, mentioned, near, description } = scan(raw ?? "", options);
  const site = (found.find((a) => a.apart) ?? found.find((a) => !a.asked))?.url ?? null;
  // inside the limit, the links he gave come before the sites he only named and asked to have read
  const read = [...found.filter((a) => !a.asked), ...found.filter((a) => a.asked)];
  return { urls: read.slice(0, QUICK_MAX_URLS).map((a) => a.url), description, mentioned, near, site };
}

/** Every address that would be read, before the limit: the box says so when some are left unread. */
export function quickAddressCount(raw: string, options: QuickOptions = {}): number {
  return scan(raw ?? "", options).found.length;
}

export function quickWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Enough to start from: an address, or a description of a few words. */
export function quickInputReady(input: QuickInput): boolean {
  return input.urls.length > 0 || quickWords(input.description) >= QUICK_MIN_WORDS;
}

/** The site's name as a person says it: the host without www. */
export function quickHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** An address as the box names it under the text: the host and its path, cut when long. */
export function quickAddressLabel(url: string, max = 48): string {
  let label = url;
  try {
    const u = new URL(url);
    label = `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    // shown as typed
  }
  return label.length > max ? `${label.slice(0, max - 3)}...` : label;
}

/**
 * The description asks for a piece ("write a cold email for...") instead of saying what is sold. What to write is
 * picked on the cards, so these words are no product sentence: they still go in as a source, and the page is read.
 */
const REQUEST = new RegExp(
  "^(?:please\\s+)?(?:(?:can|could|would|will)\\s+you\\s+(?:please\\s+)?)?" +
    "(?:(?:i|we)\\s+(?:need|want|would\\s+like)\\s+(?:you\\s+to\\s+)?(?:(?:write|create|make|generate|draft|get|have)\\s+)?" +
    "|(?:i|we)['\\u2019]d\\s+like\\s+(?:you\\s+to\\s+)?(?:(?:write|create|make|generate|draft|get|have)\\s+)?" +
    "|(?:write|create|make|generate|draft|compose|produce|give)\\s+)" +
    "(?:me\\s+|us\\s+)?(?:\\S+\\s+){0,4}?" +
    "(?:e-?mails?|sales\\s+pages?|sales\\s+letters?|landing\\s+pages?|ads?|copy|scripts?|vsl|sequences?|posts?|headlines?|subject\\s+lines?)(?![a-z0-9-])",
  "i",
);
export function quickLooksLikeRequest(description: string): boolean {
  return REQUEST.test(description.replace(/\s+/g, " ").trim());
}

/** A full stop after one of these is not the end of a sentence. */
const ABBREVIATION = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st|no|inc|ltd|co|jr|sr|[a-z])$/i;
/** A label in front of a colon ("Offer: ...") is not the product's name. */
const LABELS = new Set("offer product service selling link url site website description about note notes name what who for audience reader summary overview".split(" "));
/** A name never ends on one of these. */
const TRAILING = new Set("a an the and or for to of that with in on at by my our your who which is are it its from as".split(" "));

/**
 * The owner talking about himself. The setup's sentence reaches the writer word for word as what the product is, and
 * the name as what it is called, so "I", "we", "my" or "our" there puts the owner in front of the piece, not the
 * product. "US" and "ME" in capitals are places, and "i.e.", "I-9" and "I/O" are not a person.
 */
const FIRST_PERSON = /(?:^|[^a-z0-9])(?:i(?!\.e\.?|[-\/])|we|my|our|myself|ourselves)(?![a-z0-9])/i;
const FIRST_PERSON_OBJECT = /(?:^|[^A-Za-z0-9])(?:me|us)(?![A-Za-z0-9])/;
const firstPerson = (s: string) => FIRST_PERSON.test(s) || FIRST_PERSON_OBJECT.test(s);

/** The name an offer carries when the words give it none. The server falls back to the same one. */
export const QUICK_NEUTRAL_NAME = "Untitled offer";

/** The owner opening a sentence: "I", "We've", "I also", "We are now". */
const OWNER = "(?:i|we)(?:['’](?:m|re|ve)|\\s+(?:am|are|have|also|now|just))*";
/** What an owner calls the thing he sells when he does not name it. */
const KINDS = "(?:product|service|company|business|agency|shop|store|app|tool|software|course|program|programme|offer)";

/**
 * The owner introducing what he sells in the words that say so outright ("I sell", "We offer", "Our shop sells"):
 * what follows is the product, whatever letter it starts with ("We sell backlinks to SEO agencies"), unless it
 * starts like something else (startsLikeProduct).
 */
const STRONG_FRAMES: readonly RegExp[] = [
  new RegExp(`^${OWNER}\\s+(?:sell|selling|offer|offering|provide|providing)\\s+`, "i"),
  new RegExp(`^(?:my|our)\\s+${KINDS}\\s+(?:sells|offers|provides)\\s+`, "i"),
];
/**
 * The same in words that also tell his own story ("We made 4,000 sales", "I run every morning"): what follows is
 * only taken as the product when it starts like a thing, with an article or a capital.
 */
const WEAK_FRAMES: readonly RegExp[] = [
  new RegExp(`^${OWNER}\\s+(?:make|making|build|building|built|run|running|own|created|made|launched|developed|designed)\\s+`, "i"),
  /^(?:i\s+am|i['’]m|we\s+are|we['’]re)\s+(?=(?:a|an|the)\s)/i,
  new RegExp(`^(?:my|our)\\s+${KINDS}\\s+(?:is|makes|builds)\\s+`, "i"),
];
const THING_START = /^(?:(?:a|an|the)\s|[A-Z])/;
/**
 * A first word that says what follows a selling word is not the product: where he sells or to whom ("We sell direct
 * to consumers", "I sell on Etsy"), how much ("We sell hundreds a week"), a perk ("We offer free shipping") or a
 * word that stands for it ("We sell it online").
 */
const NOT_A_PRODUCT = new Set(
  (
    "it this that these those them you your everything anything something nothing all both some many more most lots what whatever " +
    "to for on in at with through via by from into across over about around under as up and or but so because when if since while " +
    "direct directly only mostly mainly exclusively primarily wholesale retail here there online offline worldwide nationwide locally globally internationally " +
    "free discounts discount shipping delivery support refunds refund guarantees guarantee " +
    "one two three four five six seven eight nine ten several few hundreds thousands dozens millions tons nearly almost"
  ).split(" "),
);
/** What follows reads as the thing sold: it does not start with a count or a price ("3D printers" is neither) or with one of the words above. */
function startsLikeProduct(rest: string): boolean {
  if (/^[#$£€]?\d[\d.,]*[%+km]?(?:\s|$)/i.test(rest) || /^[#$£€]/.test(rest)) return false;
  const first = wordOf(rest.split(/\s+/)[0] ?? "");
  return !!first && !NOT_A_PRODUCT.has(first);
}

/** "I sell a booking page for groomers" as "A booking page for groomers". Anything it is not sure of is left as typed. */
function withoutSellingFrame(sentence: string): string {
  const after = (frames: readonly RegExp[], reads: (rest: string) => boolean): string | null => {
    for (const frame of frames) {
      const rest = sentence.slice(frame.exec(sentence)?.[0].length ?? 0);
      if (rest.length < sentence.length && reads(rest)) return rest[0].toUpperCase() + rest.slice(1);
    }
    return null;
  };
  return after(STRONG_FRAMES, startsLikeProduct) ?? after(WEAK_FRAMES, (rest) => THING_START.test(rest)) ?? sentence;
}

/** The text cut into sentences. A full stop after an abbreviation or an initial does not end one. */
function sentencesOf(flat: string): string[] {
  const out: string[] = [];
  let from = 0;
  const ends = /[.!?]["')\]\u201d\u2019]?(?=\s)/g;
  for (let m = ends.exec(flat); m; m = ends.exec(flat)) {
    if (m[0][0] === "." && ABBREVIATION.test(flat.slice(0, m.index))) continue;
    out.push(flat.slice(from, m.index + m[0].length).trim());
    from = m.index + m[0].length;
  }
  const rest = flat.slice(from).trim();
  if (rest) out.push(rest);
  return out;
}

function trimName(words: string[]): string {
  const w = [...words];
  while (w.length > 2 && TRAILING.has(w[w.length - 1].toLowerCase().replace(/[^a-z]/g, ""))) w.pop();
  return w.join(" ").replace(/[.,;:!?\-\u2013\u2014(\s]+$/, "").slice(0, NAME_MAX).trim();
}

/**
 * A name given in front of a mark: "Clipboard: a booking page", "Clipboard - a booking page". With the owner's own
 * words off the front ("I own Legiit, a marketplace"), in front of a comma and an article too.
 */
function givenName(line: string, lifted: boolean): string {
  const lead = /^(.{2,60}?)(?::\s|\s[-\u2013\u2014]\s)/.exec(line)?.[1].trim();
  if (lead && quickWords(lead) <= 4 && !LABELS.has(lead.toLowerCase())) return trimName(lead.split(/\s+/));
  const called = lifted ? /^([^,]{2,60}),\s+(?:a|an|the)\s/i.exec(line)?.[1].trim() : "";
  return called && quickWords(called) <= 4 ? trimName(called.split(/\s+/)) : "";
}

/** The first words of a line, about six, stopping where its first sentence ends. */
function firstWords(line: string): string {
  const sentence = /^(.*?[.!?])(?:\s|$)/.exec(line)?.[1] ?? line;
  // "Dr. Reyes runs a clinic" stops at a title, not at a sentence: too short to be the name, so the line is used
  const from = quickWords(sentence) >= QUICK_MIN_WORDS ? sentence : line;
  return trimName(from.split(/\s+/).slice(0, NAME_WORDS));
}

/** A name that is not the owner talking: "" when it is. */
const cleanName = (name: string) => (name && !firstPerson(name) ? name : "");

/** "write me a cold email for my SEO agency that helps plumbers" as "SEO agency that helps plumbers": what the piece is asked for. */
function nameFromRequest(flat: string): string {
  const asked = REQUEST.exec(flat);
  if (!asked) return "";
  const rest = flat
    .slice(asked[0].length)
    .replace(/^[\s,:;.]+/, "")
    .replace(/^(?:(?:for|about|on)\s+|(?:to\s+(?:sell|promote)|selling|promoting|that\s+(?:sells|promotes))\s+)+/i, "")
    .replace(/^(?:my|our|the|a|an)\s+/i, "");
  if (!startsLikeProduct(rest)) return "";
  const named = firstWords(rest);
  return cleanName(givenName(rest, true)) || (quickWords(named) >= 2 ? cleanName(named) : "");
}

/** Words that stand for the product without naming it ("It is a marketplace"): no name when his site can give one. */
const STANDS_FOR_IT = /^(?:it|this|that|these|those|they|here|there)(?:['’]s)?\s/i;

/** Where the owner starts again inside a sentence: "My name is Chris and I own Legiit". */
const OWNER_AGAIN = /(?:[,;]\s+|\s(?:and|but|so)\s+)(?=(?:i|we)(?:['’]|\s))/gi;

/** The name in what the owner says he sells: "I sell a booking page for groomers" as "A booking page for groomers". "" when he says no such thing. */
function nameOfWhatIsSold(said: string): string {
  const sold = withoutSellingFrame(said);
  return sold === said ? "" : cleanName(givenName(sold, true) || firstWords(sold));
}

/**
 * A short name for the offer. It is never the owner talking ("I'm Dana and I run") and never his request ("write me
 * a cold email"): the name is what the offers list shows, and what the engine is told the offer is called. In order:
 * a name he gives, the first words of what he sells (about six), his own site's host, the first thing he says he
 * sells further on, and when none of those is there the neutral name.
 */
export function quickOfferName(input: QuickInput): string {
  const host = input.site ? quickHost(input.site) : "";
  const flat = input.description.replace(/\s+/g, " ").trim();
  if (!flat) return host;
  // a request names a piece, not the offer: his site names it, else what the piece is asked for
  if (quickLooksLikeRequest(flat)) return host || nameFromRequest(flat) || QUICK_NEUTRAL_NAME;
  // the first line he typed, without the mark of a list item in front
  let line = (input.description.split("\n").map((l) => l.trim()).find(Boolean) ?? "").replace(/^(?:[-*•·>]+|\(?\d{1,3}[.)])\s+/, "");
  // "Offer: a booking page for groomers": the label goes, and the name is taken from what follows it
  const labelled = /^([a-z]{2,24})\s*:\s+(\S.*)$/i.exec(line);
  if (labelled && LABELS.has(labelled[1].toLowerCase())) line = labelled[2];
  // "Legiit.com is a marketplace for agencies", "Legiit.com, a marketplace": he calls it by its address, and so does the name
  const subject = /^(\S+?)(?:\s+(?:is|are)\s|,\s+(?:a|an|the)\s)/i.exec(line)?.[1] ?? "";
  if (subject && readToken(subject)?.bare && bareParts(subject)?.core === subject) return subject.slice(0, NAME_MAX);
  // "I sell a booking page": the offer is named after the page, not after the owner saying so
  const sold = withoutSellingFrame(line);
  const named = cleanName(givenName(sold, sold !== line) || firstWords(sold));
  if (named && !(host && STANDS_FOR_IT.test(named))) return named;
  if (host) return host;
  // the owner talking about himself, and no site to name it after: the first thing he says he sells, wherever he says it
  const sentences = sentencesOf(flat);
  for (const sentence of sentences) {
    const name = nameOfWhatIsSold(sentence);
    if (name) return name;
  }
  for (const sentence of sentences) {
    for (const again of sentence.matchAll(OWNER_AGAIN)) {
      const name = nameOfWhatIsSold(sentence.slice((again.index ?? 0) + again[0].length));
      if (name) return name;
    }
  }
  // or the first sentence that is not about him
  for (const sentence of sentences) {
    const name = startsLikeProduct(sentence) ? cleanName(firstWords(sentence)) : "";
    if (quickWords(name) >= 2) return name;
  }
  return QUICK_NEUTRAL_NAME;
}

/**
 * The description as the setup's product sentence: all of it when it fits in 500 characters, otherwise its leading
 * sentences that fit (cut at a sentence end, else at a word). The whole description still goes in as a source.
 */
export function quickProductSentence(description: string): string {
  const flat = description.replace(/\s+/g, " ").trim();
  if (flat.length <= QUICK_SENTENCE_MAX) return flat;
  let cut = -1;
  const ends = /[.!?]["')\]”’]?(?=\s)/g;
  for (let m = ends.exec(flat); m && m.index + m[0].length <= QUICK_SENTENCE_MAX; m = ends.exec(flat)) {
    if (m[0][0] === "." && ABBREVIATION.test(flat.slice(0, m.index))) continue;
    cut = m.index + m[0].length;
  }
  if (cut > 0) return flat.slice(0, cut).trim();
  const space = flat.lastIndexOf(" ", QUICK_SENTENCE_MAX);
  return (space > 0 ? flat.slice(0, space) : flat.slice(0, QUICK_SENTENCE_MAX)).replace(/[\s,;:\-\u2013\u2014]+$/, "");
}

/**
 * What the description gives the offer's setup as "what it is, in your words": the product sentence, when the
 * description says what is sold in a few words or more. A lone word or a request for a piece gives none.
 *
 * The writer reads this sentence word for word as what the product is, so it only ever holds the product: "I sell"
 * in front goes, and it stops at the first sentence in which the owner talks about himself. When the description
 * opens that way and nothing is left, none is given and the engine writes its own from the brief. The whole
 * description still goes in as the owner's own source, so nothing typed is lost.
 */
export function quickSetupSentence(description: string): string {
  if (quickWords(description) < QUICK_MIN_WORDS || quickLooksLikeRequest(description)) return "";
  const all = sentencesOf(description.replace(/\s+/g, " ").trim());
  const product: string[] = [];
  for (let i = 0; i < all.length; i++) {
    const said = i === 0 ? withoutSellingFrame(all[i]) : all[i];
    if (firstPerson(said)) break;
    product.push(said);
  }
  const sentence = product.join(" ");
  return quickWords(sentence) >= QUICK_MIN_WORDS ? quickProductSentence(sentence) : "";
}
