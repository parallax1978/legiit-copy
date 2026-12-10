/**
 * Which offers a piece can be written from. An offer a failed first try left behind (no brief, nothing read, no
 * sentence saying what it sells) is kept for the retry, but it is not offered as a pick and no run is started on it.
 */
import { describe, expect, it } from "vitest";
import { emptyBrief } from "@/components/offers/normalize";
import { offerHasBrief, offersNoSourceStandsBehind, offersToLookUp, offersWithNothingToWriteFrom, hasWritableOffer, type OfferStanding, type SourceStanding } from "@/lib/data/writable-offers";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
/** An offer with its brief in hand, the way the action that starts a piece loads it. */
const offer = (id: string, over: Partial<OfferStanding> = {}): OfferStanding => ({ id, status: "draft", brief: {}, setup: { speaker_name: "Dana Reyes" }, ...over });
/** An offer as a list loads it: no brief. */
const listed = (id: string, over: Partial<OfferStanding> = {}): OfferStanding => ({ id, status: "draft", setup: { speaker_name: "Dana Reyes" }, ...over });
const source = (offer_id: string, extraction_status: string, minutesAgo = 60): SourceStanding => ({ offer_id, extraction_status, created_at: ago(minutesAgo) });

describe("offerHasBrief", () => {
  it("is the brief a run can read: the whole shape, whatever it holds", () => {
    expect(offerHasBrief(emptyBrief())).toBe(true);
    expect(offerHasBrief({ ...emptyBrief(), product_name: "Clipboard" })).toBe(true);
  });

  it("is not the empty object a new offer starts with, nor the reason a failed build left", () => {
    expect(offerHasBrief({})).toBe(false);
    expect(offerHasBrief(null)).toBe(false);
    expect(offerHasBrief({ unknowns: ["Extraction error: none of its sources could be read."] })).toBe(false);
  });
});

describe("offersToLookUp", () => {
  it("is only the offers with no brief, no build running and no answer saying what the product is", () => {
    const rows = [
      offer("shell"),
      offer("built", { brief: emptyBrief(), status: "ready" }),
      offer("building", { status: "extracting" }),
      offer("said", { setup: { product_sentence: "A booking page for dog groomers" } }),
      offer("failed-build", { brief: { unknowns: ["Extraction error: it took too long."] } }),
    ];
    expect(offersToLookUp(rows).map((o) => o.id)).toEqual(["shell", "failed-build"]);
  });

  it("keeps an offer whose brief was not loaded in question, unless its status or its answers already settle it", () => {
    const rows = [listed("unknown"), listed("ready-unknown", { status: "ready" }), listed("building", { status: "extracting" }), listed("said", { setup: { product_sentence: "A booking page for dog groomers" } })];
    expect(offersToLookUp(rows).map((o) => o.id)).toEqual(["unknown", "ready-unknown"]);
  });
});

describe("offersNoSourceStandsBehind", () => {
  const candidates = [offer("a"), offer("b"), offer("c"), offer("d"), offer("e")];

  it("clears an offer with a source that was read, or one added lately and still being read", () => {
    const sources = [source("a", "done"), source("b", "pending", 2), source("c", "processing", 9)];
    expect([...offersNoSourceStandsBehind(candidates, sources, NOW)].sort()).toEqual(["d", "e"]);
  });

  it("counts nothing for a source that failed, or one a call that died left waiting", () => {
    const sources = [source("a", "failed", 1), source("b", "pending", 11), source("c", "processing", 600)];
    expect([...offersNoSourceStandsBehind(candidates, sources, NOW)].sort()).toEqual(["a", "b", "c", "d", "e"]);
  });
});

type Call = [method: string, ...args: unknown[]];
/**
 * A stand-in for the reads the lookups make: offers by workspace, sources by offer, and "which of these offers hold
 * no brief" (the offers table asked for a brief with no product name). `briefless` is the database's answer to that
 * last one, cut down to the ids asked about.
 */
function db(tables: { offers?: OfferStanding[]; sources?: SourceStanding[]; briefless?: string[]; fail?: "offers" | "offer_sources" | "briefless" }) {
  const asked: { what: "offers" | "offer_sources" | "briefless"; calls: Call[] }[] = [];
  const client = {
    from(table: "offers" | "offer_sources") {
      const calls: Call[] = [];
      const entry: (typeof asked)[number] = { what: table, calls };
      asked.push(entry);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "neq", "is", "in", "order", "limit"]) {
        q[m] = (...args: unknown[]) => {
          calls.push([m, ...args]);
          if (table === "offers" && m === "is" && args[0] === "brief->product_name" && args[1] === null) entry.what = "briefless";
          return q;
        };
      }
      q.then = (resolve: (v: { data: unknown; error: { message: string } | null }) => unknown) => {
        let data: unknown;
        if (entry.what === "briefless") {
          const ids = (calls.find(([m, column]) => m === "in" && column === "id")?.[2] ?? []) as string[];
          data = (tables.briefless ?? []).filter((id) => ids.includes(id)).map((id) => ({ id }));
        } else data = entry.what === "offers" ? tables.offers ?? [] : tables.sources ?? [];
        return Promise.resolve(tables.fail === entry.what ? { data: null, error: { message: "down" } } : { data, error: null }).then(resolve);
      };
      return q;
    },
  };
  return { client: client as unknown as Parameters<typeof offersWithNothingToWriteFrom>[0], asked };
}

describe("offersWithNothingToWriteFrom, with each brief in hand", () => {
  it("names the offer a failed first try left behind, and no other", async () => {
    const rows = [offer("shell"), offer("read"), offer("built", { brief: emptyBrief(), status: "ready" })];
    const { client, asked } = db({ sources: [source("read", "done")] });
    expect([...(await offersWithNothingToWriteFrom(client, rows, NOW))]).toEqual(["shell"]);
    // the briefs were read whole: the database is asked for the sources only
    expect(asked.map((a) => a.what)).toEqual(["offer_sources"]);
  });

  it("asks for nothing when every offer has a brief or says what it sells", async () => {
    const { client, asked } = db({});
    expect((await offersWithNothingToWriteFrom(client, [offer("built", { brief: emptyBrief() }), offer("said", { setup: { product_sentence: "Soap for dry skin" } })], NOW)).size).toBe(0);
    expect(asked).toEqual([]);
  });

  it("hides nothing when the sources cannot be looked up", async () => {
    const { client } = db({ fail: "offer_sources" });
    expect((await offersWithNothingToWriteFrom(client, [offer("shell")], NOW)).size).toBe(0);
  });
});

describe("offersWithNothingToWriteFrom, for a list that loads no brief", () => {
  it("asks which of the offers in question hold no brief, and names the one with nothing else either", async () => {
    const rows = [listed("shell"), listed("built", { status: "ready" }), listed("read"), listed("said", { setup: { product_sentence: "Soap for dry skin" } }), listed("building", { status: "extracting" })];
    const { client, asked } = db({ briefless: ["shell", "read", "said", "building"], sources: [source("read", "done")] });
    expect([...(await offersWithNothingToWriteFrom(client, rows, NOW))]).toEqual(["shell"]);
    // only the offers neither their status nor their answers settle are asked about, and no brief is loaded for it
    const briefless = asked.find((a) => a.what === "briefless");
    expect(briefless?.calls).toEqual([["select", "id"], ["in", "id", ["shell", "built", "read"]], ["is", "brief->product_name", null]]);
    expect(asked.find((a) => a.what === "offer_sources")?.calls).toContainEqual(["in", "offer_id", ["shell", "built", "read"]]);
  });

  it("asks nothing when the statuses and the answers settle every offer", async () => {
    const { client, asked } = db({});
    expect((await offersWithNothingToWriteFrom(client, [listed("building", { status: "extracting" }), listed("said", { setup: { product_sentence: "Soap for dry skin" } })], NOW)).size).toBe(0);
    expect(asked).toEqual([]);
  });

  it("hides nothing when either lookup fails", async () => {
    expect((await offersWithNothingToWriteFrom(db({ briefless: ["shell"], fail: "briefless" }).client, [listed("shell")], NOW)).size).toBe(0);
    expect((await offersWithNothingToWriteFrom(db({ briefless: ["shell"], fail: "offer_sources" }).client, [listed("shell")], NOW)).size).toBe(0);
    expect((await offersWithNothingToWriteFrom(db({ briefless: ["shell"] }).client, [listed("shell")], NOW)).size).toBe(1);
  });

  it("reads a brief that is in hand whole, and looks up only the ones that are not", async () => {
    const rows = [offer("in-hand-empty"), offer("in-hand-built", { brief: emptyBrief() }), listed("not-loaded")];
    const { client, asked } = db({ briefless: [] });
    expect([...(await offersWithNothingToWriteFrom(client, rows, NOW))]).toEqual(["in-hand-empty"]);
    expect(asked.find((a) => a.what === "briefless")?.calls).toContainEqual(["in", "id", ["not-loaded"]]);
  });
});

describe("hasWritableOffer", () => {
  const recent = (offer_id: string): SourceStanding => ({ offer_id, extraction_status: "done", created_at: new Date().toISOString() });

  it("is no when the only offer is the shell of a failed try, yes once something stands behind one", async () => {
    expect(await hasWritableOffer(db({ offers: [listed("shell")], briefless: ["shell"] }).client, "ws-1")).toBe(false);
    expect(await hasWritableOffer(db({ offers: [listed("shell"), listed("built", { status: "ready" })], briefless: ["shell"] }).client, "ws-1")).toBe(true);
    expect(await hasWritableOffer(db({ offers: [listed("read")], briefless: ["read"], sources: [recent("read")] }).client, "ws-1")).toBe(true);
    expect(await hasWritableOffer(db({ offers: [listed("said", { setup: { product_sentence: "Soap for dry skin" } })], briefless: ["said"] }).client, "ws-1")).toBe(true);
  });

  it("loads no brief to find out", async () => {
    const { client, asked } = db({ offers: [listed("shell")], briefless: ["shell"] });
    await hasWritableOffer(client, "ws-1");
    expect(asked[0].calls[0]).toEqual(["select", "id, status, setup"]);
  });

  it("is no with no offer, and yes when it cannot tell", async () => {
    expect(await hasWritableOffer(db({ offers: [] }).client, "ws-1")).toBe(false);
    expect(await hasWritableOffer(db({ fail: "offers" }).client, "ws-1")).toBe(true);
    expect(await hasWritableOffer(db({ offers: [listed("shell")], briefless: ["shell"], fail: "briefless" }).client, "ws-1")).toBe(true);
  });
});
