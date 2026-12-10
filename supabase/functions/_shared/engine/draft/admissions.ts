/**
 * Weakening admissions (docs/04 rule 12): a line that says the product, its example or its maker has not launched,
 * sold, opened or gone live, is only planned, or has no site, customers, sales, reviews or results yet. The writer
 * never volunteers one when the claim stays true without it, and an edit may cut one. No edit may add one, or reword
 * one it found ("a planned subscription" into "a subscription that hasn't launched yet"): the tell edit refuses such
 * an edit and the revision's reconcile reverts the block.
 */

const A = "['’]";

export const ADMISSION_RE = new RegExp(
  [
    `\\b(?:has|have|had)n${A}t (?:yet )?(?:launched|opened|gone live|started selling|sold anything)`,
    `\\b(?:has|have) not (?:yet )?(?:launched|opened|gone live|started selling)`,
    `\\bnot (?:yet )?(?:launched|live|selling|open for business)\\b`,
    `\\byet to (?:launch|open|sell|go live)\\b`,
    `\\b(?:un|pre-?)launched\\b`,
    `\\bpre-?launch\\b`,
    `\\bplann?(?:s|ing)? to (?:sell|launch|open|go live)\\b`,
    `\\ba planned (?:[a-z][a-z'’-]* ){0,3}(?:subscription|business|store|shop|brand|product|company|site|website|service|launch|line|offer)s?\\b`,
    `\\bno (?:website|web site|online store|storefront|track record)(?: yet)?\\b`,
    `\\bno (?:customers|sales|reviews|results|testimonials|buyers|users|revenue) yet\\b`,
    `\\bwithout (?:a )?(?:website|online store|storefront)\\b`,
    `\\bnone (?:of them )?(?:paying|buying)(?: yet)?\\b`,
    `\\bbefore (?:it|they|the (?:brand|store|business|site|company)) (?:launch(?:es|ed)?|opens|opened|went live|goes live)\\b`,
  ].join("|"),
  "gi",
);

/**
 * The detector's subset: the admissions that weaken a proof in any piece. A launch announcement ("pre-launch price",
 * "before it launches", "yet to launch") is a fact of a launch campaign, so only the edit guards refuse those.
 */
export const ADMISSION_TELL_RE = new RegExp(
  [
    `\\b(?:has|have|had)n${A}t (?:yet )?(?:launched|gone live|started selling|sold anything)`,
    `\\bplan(?:s|ning) to (?:sell|go live)\\b`,
    `\\ba planned (?:[a-z][a-z'’-]* ){0,3}(?:subscription|business|store|shop|brand|product|company|site|website|service|line|offer)s?\\b`,
    `\\bno (?:website|web site|online store|storefront|track record)(?: yet)?\\b`,
    `\\bwithout (?:a )?(?:website|online store|storefront)\\b`,
    `\\bnone (?:of them )?(?:paying|buying)(?: yet)?\\b`,
  ].join("|"),
  "gi",
);

/**
 * The reader's own state (the owner's rule of 2026-12-10 for the cold email, docs/04 Section 9). Rule 12 is about the
 * product and its examples. A line that says what the reader lacks or has not done yet, as the user described him
 * ("Local business owner without a website"), is the fact that puts him on the list: for that offer it is no
 * admission, the detector does not count it and no guard refuses it. The exemption rides the offer's exempt terms:
 * beside the offer's own words they carry one marked term per reader state ("reader:website"), built from the reader
 * facts the user gave. An offer whose reader facts hold no such phrase has no marked term, and every admission reads
 * as it did before.
 */
export const READER_STATE = "reader:";

/** What an admission says is missing or not yet so: "no website yet" and "without a website" are both "website". */
export function admissionKey(match: string): string {
  const m = match.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ").trim();
  const lack = /^(?:no|without(?: an?| any)?)\s+(.+?)(?: yet)?$/.exec(m);
  if (lack) return lack[1].replace(/^web site$/, "website");
  if (/launch/.test(m)) return "launched";
  if (/\bopen/.test(m)) return "open";
  if (/\blive\b/.test(m)) return "live";
  if (/\bs(?:ell|old)/.test(m)) return "selling";
  if (/^a planned\b/.test(m)) return "planned";
  if (/^none\b/.test(m)) return "none paying";
  return m;
}

/** A reader described by what he does not have, in the words a user writes: "has no reviews", "doesn't have a website". */
const READER_LACK_RE = new RegExp(
  `\\b(?:no|without|lacks?|lacking|missing|(?:doesn${A}t|does not|don${A}t|do not) have)(?: an?| any)?\\s+(website|web site|online store|storefront|track record|customers|sales|reviews|results|testimonials|buyers|users|revenue)\\b`,
  "gi",
);

/**
 * The reader's state in the facts the user gave about him (the offer's reader, his situation, an answer), as marked
 * exempt terms. Pass only text that describes the reader: a sentence about the product ("a planned subscription with
 * no website yet") is the very thing rule 12 is about.
 */
export function readerStateTerms(...facts: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const f of facts) {
    if (!f) continue;
    for (const a of admissionsIn(f)) out.add(READER_STATE + admissionKey(a));
    for (const m of f.matchAll(new RegExp(READER_LACK_RE.source, "gi"))) out.add(READER_STATE + admissionKey(`no ${m[1]}`));
  }
  return Array.from(out);
}

/** True when an admission's words state the reader's own state for this offer (a marked term among the exempt terms). */
export function statesReader(match: string, exempt: Iterable<string> | undefined): boolean {
  if (!exempt) return false;
  const key = READER_STATE + admissionKey(match);
  for (const t of exempt) if (t === key) return true;
  return false;
}

// ---- whose lack it is: the seller's, or the reader's (rule 12 is about the seller and what he sells)

/** The reader named in a clause: "you", "your", "yours". */
const SECOND_PERSON_RE = new RegExp(`\\b(?:you|your|yours|yourself|yourselves|you${A}(?:re|ve|d|ll))\\b`, "i");
/** Where a sentence breaks into clauses: a comma, a semicolon, a colon, a spaced dash, or a joining word. */
const CLAUSE_BREAK_RE = /\s*[,;:]\s*|\s+[–—-]\s+|\s+(?:and|but|so|while|because|though|although|since|or|whereas)\s+/gi;
/** Words a clause may open with before its subject: "and", "but", "honestly", "right now". */
const CLAUSE_LEAD_RE = /^(?:(?:and|but|so|yet|or|then|because|since|while|though|although|also|still|honestly|frankly|truly|today|now|right now|for now)\s+)+/i;
/** A verb of having or being after the subject: the lack that follows is the subject's own ("we have no website"). */
const HAVING = `(?:(?:still|also|just|currently|really|now|too|even|already|simply)\\s+)*(?:has|have|had|is|are|was|were|am|lacks?|lacked|stays?|remains?|isn${A}t|hasn${A}t|wasn${A}t|got)\\b`;
/** The sender with a verb of having or being: "we have", "I still have", "I'm", "we've". */
const SELLER_HAS_RE = new RegExp(`\\b(?:I|we)\\s+(?:(?:still|also|just|currently|really|now|too|even|already|simply|honestly)\\s+)*(?:have|had|lack|lacked|am|are|was|were|got)\\b|\\b(?:I|we)${A}(?:m|ve|re)\\b`, "i");
/** Something of the seller's as the subject, with a verb of having or being: "our studio has", "my business is still". */
const SELLER_OWNS_RE = new RegExp(`^(?:my|our)\\s+(?:[a-z'’-]+\\s+){0,2}?[a-z'’-]+\\s+${HAVING}`, "i");
/** The seller's own business named as a firm: "the studio has", "this agency is". A word the user used of the reader is his, never the seller's. */
const SELLER_NOUN_RE = new RegExp(`^(?:the|this|that|our|my)\\s+(?:[a-z'’-]+\\s+){0,2}?(studio|agency|firm|company|team|crew|consultancy)\\s+${HAVING}`, "i");
/** A subject at the clause's start: "I", "we", "my ...", "our ...", or a firm as above with any verb. */
const SELLER_SUBJECT_RE = /^(?:I|we|my|our)\b|^(?:the|this|that)\s+(?:[a-z'’-]+\s+){0,2}?(?:studio|agency|firm|company|team|crew|consultancy)\b/i;
/** A clause with no subject of its own that has or is ("with no website yet", "and have no customers yet"): it takes the sentence's subject. */
const SUBJECTLESS_RE = new RegExp(`^(?:(?:still|also|just|now)\\s+)*(?:have|has|had|having|am|is|are|was|were|be|been|with|without|lacking|missing)\\b`, "i");
/** A clause that is the lack alone ("no website yet"): the seller's only beside a clause where he has or is something ("We're a new studio, no website yet."). */
const BARE_LACK_RE = /^(?:no|none|not|zero)\b/i;
/** The mark a reader word carries among the exempt terms (tells.ts READER_WORD); a term with a colon is never one of the offer's own words. */
const READER_WORD_MARK = "readerword:";
/** The marks the sender's own names carry (tells.ts SENDER_FIRST, SENDER_NAME): "Superstar SEO is new" is the seller's lack, as the offer's own name is. */
const SENDER_MARKS = ["senderfirst:", "sendername:"];

/** A crude stem, the detector's own (tells.ts): "covers" reads "cover". */
const stemOf = (w: string) => {
  const t = w.toLowerCase().replace(/['’]s$/, "");
  return t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
};

/** The clauses of a sentence with where each starts and ends. */
function clausesOf(sentence: string): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = [];
  let from = 0;
  for (const m of sentence.matchAll(new RegExp(CLAUSE_BREAK_RE.source, "gi"))) {
    out.push({ text: sentence.slice(from, m.index), start: from, end: m.index ?? 0 });
    from = (m.index ?? 0) + m[0].length;
  }
  out.push({ text: sentence.slice(from), start: from, end: sentence.length });
  return out;
}

/** The offer's own words and the sender's names among the exempt terms, stemmed, less any word the user used of the reader. */
function offerWordsOf(exempt: string[]): Set<string> {
  const reader = new Set(exempt.filter((t) => t.startsWith(READER_WORD_MARK)).map((t) => t.slice(READER_WORD_MARK.length)));
  const sender = exempt.filter((t) => SENDER_MARKS.some((m) => t.startsWith(m))).flatMap((t) => t.slice(t.indexOf(":") + 1).split(/\s+/));
  return new Set([...exempt.filter((t) => !t.includes(":")), ...sender].filter(Boolean).map(stemOf).filter((t) => !reader.has(t)));
}

/** The clause opens on the offer's own name ("Superstar SEO is new", "Superstar SEO has no site"): a capitalised word of what it sells. */
function opensOnOfferName(clause: string, offerWords: Set<string>, having: boolean): boolean {
  const first = /^([A-Z][A-Za-z'’-]*)/.exec(clause)?.[1];
  if (!first || !offerWords.has(stemOf(first))) return false;
  return !having || new RegExp(`^(?:[A-Z][A-Za-z0-9'’&.-]*\\s+){1,4}${HAVING}`).test(clause);
}

/** A clause that says the seller has or is something: his own lack when the lack is in it. */
function sellerClause(clause: string, offerWords: Set<string>, readerWords: Set<string>): boolean {
  const c = clause.trim().replace(CLAUSE_LEAD_RE, "");
  if (SELLER_HAS_RE.test(c) || /\b(?:mine|ours)\b/i.test(c) || SELLER_OWNS_RE.test(c)) return true;
  const firm = SELLER_NOUN_RE.exec(c);
  if (firm && !readerWords.has(stemOf(firm[1]))) return true;
  return opensOnOfferName(c, offerWords, true);
}

/** A clause whose subject is the seller, whatever its verb: "We launched last month", "Superstar SEO is new". */
function sellerSubject(clause: string, offerWords: Set<string>, readerWords: Set<string>): boolean {
  const c = clause.trim().replace(CLAUSE_LEAD_RE, "");
  const m = SELLER_SUBJECT_RE.exec(c);
  if (m) {
    const firm = /(studio|agency|firm|company|team|crew|consultancy)\b/i.exec(m[0]);
    return !firm || !readerWords.has(stemOf(firm[1]));
  }
  return opensOnOfferName(c, offerWords, false);
}

/** The sentence of a text that holds the span at `at`, `len` long, with where it starts. */
function sentenceSpan(text: string, at: number, len: number): { sentence: string; start: number } {
  const start = Math.max(...[".", "!", "?", "\n"].map((c) => text.lastIndexOf(c, at - 1))) + 1;
  const ends = [".", "!", "?", "\n"].map((c) => text.indexOf(c, at + len)).filter((i) => i >= 0);
  return { sentence: text.slice(start, ends.length ? Math.min(...ends) + 1 : text.length), start };
}

/**
 * True when the lack found at `at` in the text is the seller's, not the reader's. Whose it is is read in the clause
 * that holds it, never in the whole sentence: the reader named in that clause makes it his ("We found no website for
 * your business."); the seller with a verb of having or being makes it the seller's ("We have no website yet.", "Our
 * studio has no website yet, but your shop can.", "I have no website yet myself, but I'll build yours."), and so does
 * a firm or the offer's own name as its subject ("The studio has no website yet", "Superstar SEO has no site"). A
 * clause with no subject of its own ("Superstar SEO is new, with no website yet.") takes the sentence's, unless the
 * sentence speaks to the reader. The seller who looks and finds is never the owner of what he did not find ("I searched
 * online and found no website for the shop."). `exempt`: the offer's exempt terms, for its own name and the reader's words.
 */
export function sellersLackAt(text: string, at: number, len: number, exempt?: Iterable<string>): boolean {
  const { sentence, start } = sentenceSpan(text, at, len);
  const offset = at - start;
  const terms = Array.from(exempt ?? []);
  const offerWords = offerWordsOf(terms);
  const readerWords = new Set(terms.filter((t) => t.startsWith(READER_WORD_MARK)).map((t) => t.slice(READER_WORD_MARK.length)));
  const clauses = clausesOf(sentence);
  const i = Math.max(0, clauses.findIndex((c) => offset >= c.start && offset < Math.max(c.end, c.start + 1)));
  const own = clauses[i].text;
  if (SECOND_PERSON_RE.test(own)) return false;
  if (sellerClause(own, offerWords, readerWords)) return true;
  if (SECOND_PERSON_RE.test(sentence)) return false;
  const bare = own.trim().replace(CLAUSE_LEAD_RE, "");
  const others = clauses.filter((_, j) => j !== i).map((c) => c.text);
  if (SUBJECTLESS_RE.test(bare)) return others.some((c) => sellerSubject(c, offerWords, readerWords));
  if (BARE_LACK_RE.test(bare)) return others.some((c) => sellerClause(c, offerWords, readerWords));
  return false;
}

/** True when the admission found at `at` in the text states the reader's own state: his state, and the lack is not the seller's. */
function statesReaderAt(text: string, at: number, match: string, exempt: string[]): boolean {
  return statesReader(match, exempt) && !sellersLackAt(text, at, match.length, exempt);
}

/** The admissions of a text that state the reader's own state for this offer, lowercased, in order. */
export function readerStatesIn(text: string, exempt: Iterable<string> | undefined): string[] {
  if (!exempt) return [];
  const terms = Array.from(exempt);
  if (!terms.some((t) => t.startsWith(READER_STATE))) return [];
  return Array.from(text.matchAll(new RegExp(ADMISSION_RE.source, "gi"))).filter((m) => statesReaderAt(text, m.index ?? 0, m[0], terms)).map((m) => m[0].toLowerCase());
}

/** A word that says something is missing: "no", "not", "without", "couldn't". */
const LACK_WORD_RE = new RegExp(`\\b(?:no|not|without|never|none|nothing|missing|lacks?|lacking|cannot)\\b|n${A}t\\b`, "gi");

/**
 * True when a text still says the reader's own state: one of its admissions is his state, or it names the thing he
 * lacks beside a word of lack ("I couldn't find a website for your business."). The test for an edit or a rewrite of
 * the line that states the fact that puts him on the list: it may be said another way, never worded away.
 */
export function keepsReaderState(text: string, exempt: Iterable<string> | undefined): boolean {
  if (!exempt) return false;
  const terms = Array.from(exempt);
  const states = terms.filter((t) => t.startsWith(READER_STATE)).map((k) => k.slice(READER_STATE.length));
  if (!states.length) return false;
  if (readerStatesIn(text, terms).length) return true;
  // a word of lack and the thing he lacks in one sentence, the lack not the seller's
  const flat = text.replace(/’/g, "'");
  return Array.from(flat.matchAll(new RegExp(LACK_WORD_RE.source, "gi"))).some((m) => {
    const { sentence } = sentenceSpan(flat, m.index ?? 0, m[0].length);
    return states.some((k) => sentence.toLowerCase().includes(k)) && !sellersLackAt(flat, m.index ?? 0, m[0].length, terms);
  });
}

/** The admissions a text holds, lowercased, in order. `exempt`: the offer's exempt terms; the reader's own state is not an admission. */
export function admissionsIn(text: string, exempt?: Iterable<string>): string[] {
  const found = Array.from(text.matchAll(new RegExp(ADMISSION_RE.source, "gi")));
  const terms = exempt ? Array.from(exempt) : [];
  const reader = terms.some((t) => t.startsWith(READER_STATE));
  return found.filter((m) => !reader || !statesReaderAt(text, m.index ?? 0, m[0], terms)).map((m) => m[0].toLowerCase());
}

/** The admissions an edit brings in: in the new text and not, word for word, in the old one. Cutting one adds none. */
export function admissionsAdded(before: string, after: string, exempt?: Iterable<string>): string[] {
  const had = new Set(admissionsIn(before, exempt));
  return admissionsIn(after, exempt).filter((a) => !had.has(a));
}
