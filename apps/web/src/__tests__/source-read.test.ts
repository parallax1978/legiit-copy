import { describe, expect, it } from "vitest";
import { asksForTheBox, buildFollows, buildNotStartedMessage, nothingReadMessage, nothingToWriteFrom, pageIsThin, partialReadNote, plainReadReason, retryMayReuse, settleReads, sourceLabel, thinReadReason, type ReadSource, type SettleFacts, type UnreadSource } from "@/lib/source-read";

describe("plainReadReason", () => {
  it("turns the reader's own words into plain ones", () => {
    const cases: [string, string, string?][] = [
      ["fetch failed: HTTP 403", "the site refused the request"],
      ["fetch failed: HTTP 401", "the site refused the request"],
      ["fetch failed: HTTP 404", "there is no page at that address"],
      ["fetch failed: HTTP 429", "the site is turning requests away for now"],
      ["fetch failed: HTTP 503", "the site answered with an error"],
      ["fetch failed: HTTP 418", "the site answered with error 418"],
      ["host could not be resolved to a public address", "no site answers at that address"],
      ["host is not public", "that address is not on the public web"],
      ["host resolves to a private address", "that address is not on the public web"],
      ["more than 3 redirects", "the address keeps redirecting"],
      ["redirect without location (HTTP 302)", "the site answered with error 302"],
      ["page exceeds 5 MB", "it is larger than 5 MB, the most that can be read"],
      ["file exceeds 5 MB", "it is larger than 5 MB, the most that can be read", "file"],
      ["no text could be extracted", "there is no text on it to read"],
      ["no text could be extracted", "no text could be read from it", "file"],
      ["text source is empty", "it is empty", "text"],
      ["invalid url", "it is not a web address that can be opened"],
      ["only http(s) urls are fetched", "it is not a web address that can be opened"],
      ["download failed: Object not found", "the upload could not be opened", "file"],
      ["The signal has been aborted", "the site took too long to answer"],
      ["Signal timed out.", "the site took too long to answer"],
      ["error sending request for url (https://example.com/): client error (Connect)", "the site did not answer"],
      ["invalid peer certificate: UnknownIssuer", "the site's security certificate was refused"],
      ["ingest-source: Edge Function returned a non-2xx status code", "our page reader did not respond"],
    ];
    for (const [raw, plain, kind] of cases) expect(plainReadReason(raw, kind ?? "url"), raw).toBe(plain);
  });

  it("keeps an unknown reason, shortened and fit for a sentence", () => {
    expect(plainReadReason("Password protected PDF.", "file")).toBe("password protected PDF");
    expect(plainReadReason("PDF is encrypted", "file")).toBe("PDF is encrypted");
    expect(plainReadReason("x".repeat(400)).length).toBeLessThanOrEqual(140);
    expect(plainReadReason("")).toBe("no reason was given");
    expect(plainReadReason(null)).toBe("no reason was given");
  });

  it("never shows the user a dash, an emoji or a function name it knows", () => {
    for (const raw of ["fetch failed: HTTP 403", "ingest-source: Edge Function returned a non-2xx status code", "host is not public"]) {
      expect(plainReadReason(raw)).not.toMatch(/\u2014|ingest-source|HTTP/);
    }
  });
});

describe("sourceLabel", () => {
  it("names a page by site and path, a file by its name, typed text as the description", () => {
    expect(sourceLabel({ kind: "url", url: "https://www.example.com/offer/", title: "Example" })).toBe("example.com/offer");
    expect(sourceLabel({ kind: "text", url: "https://example.com", title: "Read in a browser" })).toBe("example.com");
    expect(sourceLabel({ kind: "file", url: null, title: "brief.pdf" })).toBe("brief.pdf");
    expect(sourceLabel({ kind: "file", url: null, title: null })).toBe("the document");
    expect(sourceLabel({ kind: "text", url: null, title: "Typed description" })).toBe("your description");
  });
});

describe("nothingReadMessage", () => {
  const page: UnreadSource = { kind: "url", label: "example.com", reason: "the site refused the request" };
  const file: UnreadSource = { kind: "file", label: "brief.pdf", reason: "no text could be read from it" };

  it("names the reason and what to do for one page", () => {
    expect(nothingReadMessage([page])).toBe("That page could not be read (the site refused the request). Paste its text into the box or describe the offer in a sentence.");
  });

  it("says document for a file", () => {
    expect(nothingReadMessage([file])).toBe("That document could not be read (no text could be read from it). Paste its text into the box or describe the offer in a sentence.");
  });

  it("gives one reason when several pages share it", () => {
    expect(nothingReadMessage([page, { ...page, label: "example.org" }])).toBe("None of those pages could be read (the site refused the request). Paste their text into the box or describe the offer in a sentence.");
  });

  it("lists each when the reasons differ, three at most", () => {
    const msg = nothingReadMessage([page, file, { kind: "url", label: "a.example.com", reason: "no site answers at that address" }, { kind: "url", label: "b.example.com", reason: "the site did not answer" }]);
    expect(msg).toBe("None of that could be read (example.com: the site refused the request; brief.pdf: no text could be read from it; a.example.com: no site answers at that address; and 1 more). Paste their text into the box or describe the offer in a sentence.");
  });

  it("still says what to do when no reason came back", () => {
    expect(nothingReadMessage([])).toBe("Nothing could be read. Paste its text into the box or describe the offer in a sentence.");
  });
});

describe("asksForTheBox", () => {
  const page: UnreadSource = { kind: "url", label: "example.com", reason: "the site refused the request" };
  const file: UnreadSource = { kind: "file", label: "prices.pdf", reason: "no text could be read from it" };

  it("knows every message that tells the user to change what the box holds", () => {
    for (const unread of [[], [page], [file], [page, file], [page, { ...page, label: "example.org" }]]) {
      const message = nothingReadMessage(unread);
      expect(asksForTheBox(message), message).toBe(true);
    }
  });

  it("leaves every other problem where the button is", () => {
    for (const message of [
      "Our side could not read anything just now. Nothing you typed is lost. Try again in a minute.",
      "One document could not be uploaded. Remove it or try again.",
      "Viewers cannot change copy in this workspace.",
      "Offer not found.",
      "example.com could not be read (the site refused the request). The rest was read, and the copy is written from that.",
      "",
    ]) {
      expect(asksForTheBox(message), message).toBe(false);
    }
  });
});

describe("partialReadNote", () => {
  it("is null when everything was read", () => {
    expect(partialReadNote([])).toBeNull();
  });

  it("says which one was left out and that the rest went through", () => {
    expect(partialReadNote([{ kind: "url", label: "example.com/pricing", reason: "there is no page at that address" }])).toBe("example.com/pricing could not be read (there is no page at that address). The rest was read, and the copy is written from that.");
  });

  it("says a thin page was read short", () => {
    expect(partialReadNote([{ kind: "url", label: "example.com", reason: thinReadReason(12), thin: true }])).toBe("example.com was read, but it gave back only 12 words, so it probably draws itself in the browser or sits behind a login. The copy leans on the rest.");
  });

  it("counts several", () => {
    expect(partialReadNote([{ kind: "url", label: "a.example.com", reason: "the site did not answer" }, { kind: "file", label: "brief.pdf", reason: "no text could be read from it" }])).toBe("2 sources could not be read (a.example.com: the site did not answer; brief.pdf: no text could be read from it). The rest was read, and the copy is written from that.");
  });
});

describe("pageIsThin", () => {
  it("calls a page under eighty words thin", () => {
    expect(pageIsThin(0)).toBe(true);
    expect(pageIsThin(79)).toBe(true);
    expect(pageIsThin(80)).toBe(false);
    expect(thinReadReason(1)).toContain("only 1 word,");
  });
});

describe("buildNotStartedMessage", () => {
  it("says there is nothing to build from, and what to add", () => {
    expect(buildNotStartedMessage("extract-offer: add at least one ingested source (or a typed description) before extracting")).toBe(
      "There is nothing to build the brief from yet. Add a source that can be read, or describe the offer in a sentence, then build the brief.",
    );
  });

  it("says who cannot build", () => {
    expect(buildNotStartedMessage("extract-offer: editor role required")).toContain("read-only");
    expect(buildNotStartedMessage("extract-offer: offer not found")).toContain("could not be found");
  });

  it("never passes the builder's own error text on", () => {
    for (const raw of ["extract-offer: Edge Function returned a non-2xx status code", "extract-offer: Failed to send a request to the Edge Function", "", null, undefined]) {
      expect(buildNotStartedMessage(raw)).toBe("The brief did not start building: our side did not respond. Try again in a minute.");
    }
  });
});

describe("settleReads", () => {
  const page = (over: Partial<ReadSource> = {}): ReadSource => ({ id: "page", kind: "url", label: "example.com", done: true, error: null, words: 900, ...over });
  const words: ReadSource = { id: "words", kind: "text", label: "your description", done: true, error: null };
  const doc = (over: Partial<ReadSource> = {}): ReadSource => ({ id: "doc", kind: "file", label: "prices.pdf", done: true, error: null, ...over });
  const facts = (sources: ReadSource[], over: Partial<SettleFacts> = {}): SettleFacts => ({ sources, held: 0, hasBrief: false, setupSaysWhat: false, otherRead: false, ...over });

  it("counts what was read and lists nothing when all of it was", () => {
    expect(settleReads(facts([page(), words, doc()]))).toEqual({ read: ["page", "words", "doc"], unread: [] });
  });

  it("leaves a page that could not be read out, with the reason in plain words", () => {
    const r = settleReads(facts([page({ done: false, error: "fetch failed: HTTP 403", words: undefined }), words]));
    expect(r.read).toEqual(["words"]);
    expect(r.unread).toEqual([{ kind: "url", label: "example.com", reason: "the site refused the request" }]);
  });

  it("reads nothing when the only page failed: the caller answers with the dead-end message", () => {
    const r = settleReads(facts([page({ done: false, error: "host could not be resolved to a public address", words: undefined })]));
    expect(r.read).toEqual([]);
    expect(nothingReadMessage(r.unread)).toBe("That page could not be read (no site answers at that address). Paste its text into the box or describe the offer in a sentence.");
  });

  it("does not build on a page that came back with next to nothing when it is all there is", () => {
    const r = settleReads(facts([page({ words: 12 })]));
    expect(r.read).toEqual([]);
    expect(r.unread).toHaveLength(1);
    expect(r.unread[0]).toMatchObject({ kind: "url", label: "example.com", thin: true });
    expect(nothingReadMessage(r.unread)).toMatch(/^That page could not be read \(it gave back only 12 words/);
  });

  it("keeps a short page as one more source when the offer has something else to stand on, and says it came back short", () => {
    const cases: [string, SettleFacts][] = [
      ["his own words beside it", facts([page({ words: 12 }), words])],
      ["a document beside it", facts([page({ words: 12 }), doc()])],
      ["a source the offer already held", facts([page({ words: 12 })], { held: 1 })],
      ["a brief", facts([page({ words: 12 })], { hasBrief: true })],
      ["setup answers that say what the product is", facts([page({ words: 12 })], { setupSaysWhat: true })],
      ["pages the reader found from it", facts([page({ words: 12 })], { otherRead: true })],
    ];
    for (const [name, f] of cases) {
      const r = settleReads(f);
      expect(r.read, name).toContain("page");
      expect(r.unread.filter((u) => u.thin), name).toHaveLength(1);
      expect(partialReadNote(r.unread), name).toMatch(/^example\.com was read, but it gave back only 12 words/);
    }
  });

  it("never calls a document, typed text or a page read in the browser short", () => {
    const browserRead: ReadSource = { id: "shown", kind: "text", label: "example.com", done: true, error: null };
    expect(settleReads(facts([doc({ words: 3 }), browserRead])).unread).toEqual([]);
  });

  it("lists every source that failed when none was read", () => {
    const r = settleReads(facts([page({ done: false, error: "fetch failed: HTTP 404", words: undefined }), doc({ done: false, error: "file exceeds 5 MB" })]));
    expect(r.read).toEqual([]);
    expect(r.unread.map((u) => u.kind)).toEqual(["url", "file"]);
    expect(nothingReadMessage(r.unread)).toMatch(/^None of that could be read \(/);
  });
});

describe("buildFollows", () => {
  it("starts the build when something new was read, whatever the offer's state", () => {
    for (const status of ["draft", "ready", "needs_review", "extracting"]) {
      expect(buildFollows({ fresh: true, hasBrief: false, status }), status).toBe(true);
      expect(buildFollows({ fresh: true, hasBrief: true, status }), status).toBe(true);
    }
  });

  it("starts nothing twice when the same press is repeated", () => {
    // the first press read the sources and started the build; the second finds them read and the build running
    expect(buildFollows({ fresh: false, hasBrief: false, status: "extracting" })).toBe(false);
    // or finished
    expect(buildFollows({ fresh: false, hasBrief: true, status: "ready" })).toBe(false);
    expect(buildFollows({ fresh: false, hasBrief: true, status: "needs_review" })).toBe(false);
  });

  it("starts the build an earlier call read the sources for and never reached", () => {
    expect(buildFollows({ fresh: false, hasBrief: false, status: "draft" })).toBe(true);
  });
});

describe("retryMayReuse", () => {
  const facts = (over: Partial<Parameters<typeof retryMayReuse>[0]> = {}) => ({ hasGeneration: false, basicsAsSent: true, builtOut: false, sameDescription: false, sameAddresses: false, ...over });

  it("fills in the empty shell a failed try left, whatever is sent now", () => {
    expect(retryMayReuse(facts())).toBe(true);
    // the page could not be read, so he describes it instead: still the same offer
    expect(retryMayReuse(facts({ sameDescription: false, sameAddresses: false }))).toBe(true);
  });

  it("fills in a built offer only when it holds what is being sent again", () => {
    // the first try finished on the server after the browser gave up, and the same press is repeated
    expect(retryMayReuse(facts({ builtOut: true, sameDescription: true }))).toBe(true);
    expect(retryMayReuse(facts({ builtOut: true, sameAddresses: true }))).toBe(true);
    // a different product typed over a kept draft: a new offer, and the built one is left alone
    expect(retryMayReuse(facts({ builtOut: true }))).toBe(false);
  });

  it("never writes over an offer that was changed on its own page", () => {
    expect(retryMayReuse(facts({ basicsAsSent: false }))).toBe(false);
    expect(retryMayReuse(facts({ basicsAsSent: false, builtOut: true, sameDescription: true, sameAddresses: true }))).toBe(false);
  });

  it("never writes over an offer a piece was written from", () => {
    expect(retryMayReuse(facts({ hasGeneration: true }))).toBe(false);
    expect(retryMayReuse(facts({ hasGeneration: true, builtOut: true, sameDescription: true, sameAddresses: true }))).toBe(false);
  });
});

describe("nothingToWriteFrom", () => {
  const facts = (over: Partial<Parameters<typeof nothingToWriteFrom>[0]> = {}) => ({ status: "draft", hasBrief: false, readSources: 0, saysWhatItIs: false, ...over });

  it("is the shell a try that read nothing leaves behind", () => {
    expect(nothingToWriteFrom(facts())).toBe(true);
  });

  it("is not an offer with a brief, a read source, a build running or a sentence saying what it is", () => {
    expect(nothingToWriteFrom(facts({ hasBrief: true }))).toBe(false);
    expect(nothingToWriteFrom(facts({ readSources: 1 }))).toBe(false);
    expect(nothingToWriteFrom(facts({ status: "extracting" }))).toBe(false);
    expect(nothingToWriteFrom(facts({ saysWhatItIs: true }))).toBe(false);
  });

  it("goes by what the offer holds, not by its status alone", () => {
    for (const status of ["draft", "ready", "needs_review"]) expect(nothingToWriteFrom(facts({ status })), status).toBe(true);
  });
});
