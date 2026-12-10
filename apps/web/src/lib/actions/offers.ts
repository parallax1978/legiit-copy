"use server";
import { revalidatePath } from "next/cache";
import { setupSourceText } from "@/lib/setup-source";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { requireWorkspace, getUser, canEdit } from "@/lib/auth";
import type { Json, Database } from "@/lib/supabase/database.types";

type J = NonNullable<Json>;
type ClaimUpdate = Database["public"]["Tables"]["offer_claims"]["Update"];
import { OfferBrief as OfferBriefSchema } from "@engine/schemas/brief.ts";
import { ClaimType } from "@engine/schemas/common.ts";
import { stripNeverTells } from "@engine/draft/never_tells.ts";
import { type ActionResult, normalizeBrief, chosenFromBrief, hostOf } from "@/components/offers/normalize";
import { CLAIM_ROLES, EVIDENCE_GRADES, CLAIM_STATUSES, EDGE_TOLERANCES } from "@/components/offers/constants";
import { renderPage } from "@/lib/render-page";
import { MIN_PAGE_WORDS, pageWords } from "@/lib/page-format";
import { invokeFunction, readSources, startBriefBuild } from "@/lib/offer-build";
import { buildFollows, buildNotStartedMessage, nothingReadMessage, pageIsThin, partialReadNote, plainReadReason, retryMayReuse, settleReads, sourceLabel, type SourceKind, type SourcesAdded, type UnreadSource } from "@/lib/source-read";

type Supabase = Awaited<ReturnType<typeof createClient>>;
type Ctx = { supabase: Supabase; workspaceId: string; userId: string };

const fail = (error: string): ActionResult<never> => ({ ok: false, error });
const done = <T>(data: T): ActionResult<T> => ({ ok: true, data });

/** Editors and owners only. requireWorkspace redirects when signed out; the read-only case returns an error for a toast. */
async function editor(): Promise<{ ok: true; ctx: Ctx } | { ok: false; error: string }> {
  const { role, workspace } = await requireWorkspace();
  if (!canEdit(role)) return { ok: false, error: "You have read-only access to this workspace." };
  const user = await getUser();
  if (!user) return { ok: false, error: "Not signed in." };
  const supabase = await createClient();
  return { ok: true, ctx: { supabase, workspaceId: workspace.id, userId: user.id } };
}

async function loadOffer(ctx: Ctx, offerId: string) {
  const { data, error } = await ctx.supabase.from("offers").select("*").eq("id", offerId).eq("workspace_id", ctx.workspaceId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

async function invokeFn(supabase: Supabase, name: string, body: Record<string, unknown>): Promise<string | null> {
  return (await invokeFunction(supabase, name, body)).error;
}

function revalidateOffer(offerId: string) {
  revalidatePath("/app/offers");
  revalidatePath(`/app/offers/${offerId}`, "layout");
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- create + sources

const SourceFile = z.object({ name: z.string().min(1), storage_path: z.string().min(1).max(400), mime_type: z.string().nullable() });

/** Uploads land at <workspace_id>/<offer_id>/<file> (source-inputs.tsx). A path pointing anywhere else is refused before it is stored and later downloaded by ingest-source. */
function storagePathBelongsTo(path: string, workspaceId: string, offerId: string): boolean {
  const parts = path.split("/");
  return parts.length === 3 && parts[0] === workspaceId && parts[1] === offerId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/.test(parts[2]);
}
const SourcesInput = z.object({
  offerId: z.string().uuid(),
  urls: z.array(z.string().url()).default([]),
  text: z.string().trim().default(""),
  files: z.array(SourceFile).default([]),
  /** open each address in the headless browser first (off for a caller whose browser read already failed) */
  browser: z.boolean().default(true),
  /** build the brief from the sources once they are read (off for a video's references: a video has no offer brief) */
  extract: z.boolean().default(true),
  /**
   * The one-box flow's call, which may be sent again after a dropped connection or a time limit: an address or a file
   * the offer already holds is not added a second time, and the typed description replaces the one sent before.
   */
  once: z.boolean().default(false),
  /**
   * With once: the description the same form sent on an earlier try, when it remembers one. That one, and only that
   * one, is replaced by the description sent now. A description added on the offer's own page is never touched.
   */
  replaces: z.string().trim().default(""),
  /**
   * Leave a source that could not be read on the offer and answer ok (the rewrite flow opens that page in a browser
   * next, and needs the row to know which page). Without it, a call that read nothing removes what it added and fails.
   */
  keepUnread: z.boolean().default(false),
});

/** The browser reads' share of an add-sources call: the rest of the addresses go to the plain fetch. */
const BROWSER_BUDGET_MS = 45_000;
const BROWSER_MIN_LEFT_MS = 15_000;

/**
 * Each address opened in the headless browser and read as a reader sees it, within the budget: a page that draws
 * itself (a Legiit gig, an app) gives its real copy here, where the plain fetch saw only its hidden popups. An
 * address the browser could not read, or read short, goes to the plain fetch (which also finds the pricing,
 * terms and about pages).
 */
async function browserReads(urls: string[], enabled: boolean): Promise<{ read: { url: string; title: string; text: string }[]; fetch: string[] }> {
  const read: { url: string; title: string; text: string }[] = [];
  const fetch: string[] = [];
  const started = Date.now();
  for (const url of urls) {
    const left = BROWSER_BUDGET_MS - (Date.now() - started);
    if (!enabled || left < BROWSER_MIN_LEFT_MS) {
      fetch.push(url);
      continue;
    }
    try {
      const page = await renderPage(url, Math.min(38_000, left));
      if (pageWords(page.text) >= MIN_PAGE_WORDS) {
        read.push({ url, title: page.title || hostOf(url), text: page.text });
        continue;
      }
    } catch (e) {
      console.warn(`browser read of ${url} fell back to the fetch: ${e instanceof Error ? e.message : String(e)}`);
    }
    fetch.push(url);
  }
  return { read, fetch };
}
export type SourcesInput = z.input<typeof SourcesInput>;

/** The setup answers and the most characters each keeps; an over-long answer is cut to its limit, never refused. */
const SETUP_LIMITS = { product_sentence: 500, leave_out: 1000, speaker_name: 120, speaker_role: 120, reader: 500, lead_offer: 500, refund_policy: 1000, proof_on_hand: 4000 } as const;
export type SetupInput = Partial<Record<keyof typeof SETUP_LIMITS, string>>;
/** The answers as stored: each trimmed and cut to its limit, blank ones null. A bad value in one field never empties the others. */
function setupJson(raw: unknown): J {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(Object.entries(SETUP_LIMITS).map(([k, max]) => {
    const v = typeof o[k] === "string" ? (o[k] as string).trim().slice(0, max) : "";
    return [k, v || null];
  })) as J;
}

/** The page a rewrite started from is kept in the offer's setup (see lib/rewrite-marker.ts); a setup save keeps it. */
function rewriteMarker(setup: unknown): { rewrite?: J; video?: J } {
  const o = setup && typeof setup === "object" ? (setup as Record<string, unknown>) : {};
  const out: { rewrite?: J; video?: J } = {};
  if (o.rewrite && typeof o.rewrite === "object") out.rewrite = o.rewrite as J;
  // a video's topic record (lib/video.ts) keeps its brief through a setup save too
  if (o.video && typeof o.video === "object") out.video = o.video as J;
  return out;
}

/** Makes a new record a video's topic: the brief the video steps read (engine video/brief.ts), ready to write from. */
export async function markVideo(offerId: string, video: Record<string, string | null>): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const current = offer.setup && typeof offer.setup === "object" && !Array.isArray(offer.setup) ? (offer.setup as Record<string, J>) : {};
  const { error } = await g.ctx.supabase.from("offers").update({ setup: { ...current, video: video as unknown as J }, status: "ready" }).eq("id", offer.id);
  if (error) return fail(error.message);
  return done(undefined);
}

/** Marks an offer as a page being rewritten (the Rewrite page lists these until a piece is written from them). */
export async function markRewrite(offerId: string, rewrite: { url: string | null; pasted: boolean }): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const marker: J = { url: rewrite.url, pasted: rewrite.pasted, started_at: new Date().toISOString() };
  const current = offer.setup && typeof offer.setup === "object" && !Array.isArray(offer.setup) ? (offer.setup as Record<string, J>) : {};
  const { error } = await g.ctx.supabase.from("offers").update({ setup: { ...current, rewrite: marker } }).eq("id", offer.id);
  if (error) return fail(error.message);
  return done(undefined);
}

/** The setup answers (who signs, the reader, the lead offer, refunds, proof). Optionally reads the sources again so the brief and ledger use them. */
export async function saveSetup(offerId: string, raw: SetupInput, reextract = false): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const { error } = await g.ctx.supabase.from("offers").update({ setup: { ...(setupJson(raw) as Record<string, J>), ...rewriteMarker(offer.setup) } }).eq("id", offer.id);
  if (error) return fail(error.message);
  revalidateOffer(offer.id);
  if (reextract) return reextractOffer(offer.id);
  return done(undefined);
}

/**
 * The first step of making an offer: the record itself, so documents can be uploaded under its id and sources attached to it.
 * id: the one-box form picks the new offer's id before it asks, so a try whose answer never arrived can find the offer
 * it may have made (updateOfferBasics) instead of making a second. Anything but a well-formed id is left to the database.
 */
export async function createOffer(input: { id?: string; name?: string; firstUrl?: string; firstFile?: string; description?: string; setup?: SetupInput }): Promise<ActionResult<{ offerId: string; workspaceId: string }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId, userId } = g.ctx;
  const id = input.id && z.string().uuid().safeParse(input.id).success ? input.id : undefined;
  let name = (input.name ?? "").trim();
  if (!name && input.firstUrl) name = hostOf(input.firstUrl);
  if (!name && input.firstFile) name = input.firstFile.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ");
  if (!name && input.description) name = input.description.trim().split(/\s+/).slice(0, 6).join(" ");
  if (!name && input.setup?.product_sentence) name = input.setup.product_sentence.trim().split(/\s+/).slice(0, 6).join(" ");
  if (!name) name = "Untitled offer";
  const { data, error } = await supabase
    .from("offers")
    .insert({ ...(id ? { id } : {}), workspace_id: workspaceId, name: name.slice(0, 120), status: "draft", created_by: userId, setup: setupJson(input.setup) })
    .select("id")
    .single();
  // An id already taken: the form never sends one twice, so nothing is said about the row that holds it. Pressed
  // again, the form asks with a new one.
  if (error) return fail(error.code === "23505" ? "The offer could not be saved. Try again." : error.message);
  revalidatePath("/app/offers");
  return done({ offerId: data.id, workspaceId });
}

/** What the one-box form sends when it tries again: the answers now, what it sent the first time, and what it is about to add. */
const BasicsInput = z.object({
  name: z.string().optional(),
  setup: z.record(z.string(), z.unknown()).optional(),
  /** the name and answers this form last sent for the offer, as it remembers them */
  sent: z.object({ name: z.string(), setup: z.record(z.string(), z.unknown()) }).nullish(),
  /** the addresses and the description about to be added as sources */
  urls: z.array(z.string()).max(50).default([]),
  text: z.string().default(""),
});
export type BasicsInput = z.input<typeof BasicsInput>;

/**
 * The one-box flow sent again after a failure: the offer made on the first try takes the name and the answers as
 * they stand now, so a retry never makes a second offer. That holds only while the offer is still this form's to
 * fill in (retryMayReuse in lib/source-read.ts): the form's kept copy lives for a day in the browser, and by then
 * the offer may have been renamed, answered, built out or written from on its own page. Answers null when it is no
 * longer this form's, or no longer in this workspace (removed, or the workspace was switched); the caller then makes
 * a new offer and this one is left exactly as it is.
 */
export async function updateOfferBasics(offerId: string, raw: BasicsInput): Promise<ActionResult<{ offerId: string; workspaceId: string } | null>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = BasicsInput.safeParse(raw);
  if (!parsed.success || !z.string().uuid().safeParse(offerId).success) return done(null);
  const input = parsed.data;
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer || offer.status === "archived") return done(null);
  const { supabase } = g.ctx;

  const [pieces, sources] = await Promise.all([
    supabase.from("generations").select("id", { count: "exact", head: true }).eq("offer_id", offer.id),
    supabase.from("offer_sources").select("id, kind, url, title, extraction_status").eq("offer_id", offer.id),
  ]);
  if (pieces.error) return fail(pieces.error.message);
  if (sources.error) return fail(sources.error.message);
  const rows = sources.data ?? [];
  const stored = setupJson(offer.setup) as Record<string, J>;
  const sent = input.sent ? (setupJson(input.sent.setup) as Record<string, J>) : null;
  const basicsAsSent = !!input.sent && !!sent && offer.name === input.sent.name.trim().slice(0, 120) && Object.keys(SETUP_LIMITS).every((k) => (stored[k] ?? null) === (sent[k] ?? null));
  const text = input.text.trim();
  let sameDescription = false;
  const typed = rows.filter((r) => r.kind === "text" && !r.url && r.title === TYPED_TITLE);
  if (text && typed.length > 0) {
    const { data: texts } = await supabase.from("offer_sources").select("id, extracted_text").in("id", typed.map((r) => r.id));
    sameDescription = (texts ?? []).some((r) => sameWords(r.extracted_text ?? "", text));
  }
  const reuse = retryMayReuse({
    hasGeneration: (pieces.count ?? 0) > 0,
    basicsAsSent,
    builtOut: briefHolds(offer.brief) || rows.some((r) => r.extraction_status === "done"),
    sameDescription,
    sameAddresses: input.urls.length > 0 && input.urls.every((u) => rows.some((r) => r.url === u)),
  });
  if (!reuse) return done(null);

  const patch: { name?: string; setup?: J } = {};
  const name = (input.name ?? "").trim();
  if (name) patch.name = name.slice(0, 120);
  if (input.setup) patch.setup = { ...(setupJson(input.setup) as Record<string, J>), ...rewriteMarker(offer.setup) };
  if (Object.keys(patch).length > 0) {
    const { error } = await supabase.from("offers").update(patch).eq("id", offer.id);
    if (error) return fail(error.message);
    revalidateOffer(offer.id);
  }
  return done({ offerId: offer.id, workspaceId: g.ctx.workspaceId });
}

const READER_SILENT = "Our side could not read anything just now. Nothing you typed is lost. Try again in a minute.";
const TYPED_TITLE = "Typed description";
const SETUP_TITLE = "Your setup answers";

type SourceRef = { id: string; kind: string; url: string | null; title: string | null };

/** The same text, however its spaces and line breaks were stored. */
const sameWords = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const briefHolds = (brief: unknown) => !!brief && typeof brief === "object" && !Array.isArray(brief) && Object.keys(brief as object).length > 0;
const kindOf = (kind: string): SourceKind => (kind === "file" || kind === "text" ? kind : "url");
/** A label that starts a sentence: "your description" and "the document" take a capital, a site or a file name stays as typed. */
const sentenceStart = (label: string) => (/^(?:your|the) /.test(label) ? label[0].toUpperCase() + label.slice(1) : label);

/**
 * Adds sources to an offer and has each one read, then decides once what follows. The reader is only asked to read
 * (never to build), so the outcome is known here before anything is started:
 *   something was read        the brief build is started once, and what could not be read comes back as a note
 *   nothing could be read     what this call added is removed, the offer is left as it was, and the answer is a plain
 *                             error naming the reason and what to do; nothing is left "extracting"
 * A page the reader fetched that came back with next to nothing (an app that draws itself, a login wall) counts as
 * unread unless the offer has something else to stand on. A video's references (extract off) build nothing.
 */
async function insertAndIngest(ctx: Ctx, input: z.output<typeof SourcesInput>, opts: { setupStandsIn?: boolean } = {}): Promise<ActionResult<SourcesAdded>> {
  const { supabase, workspaceId } = ctx;
  const offer = await loadOffer(ctx, input.offerId);
  if (!offer) return fail("Offer not found.");
  if (input.files.some((f) => !storagePathBelongsTo(f.storage_path, workspaceId, offer.id))) return fail("One of the uploaded files is not in this offer's folder. Upload it again.");
  const base = { offer_id: offer.id, workspace_id: workspaceId };

  let urls = [...new Set(input.urls)];
  let files = input.files;
  let text = input.text;
  /** addresses and files of this call the offer had already read */
  let held = 0;
  /** rows an earlier call that died left waiting: read again, not added again */
  const again: SourceRef[] = [];
  /** typed rows this call takes the place of. They go once the new ones are read, so a retry that fails removes nothing. */
  let replaced: string[] = [];
  if (input.once) {
    const { data: have, error } = await supabase.from("offer_sources").select("id, kind, url, storage_path, title, extraction_status").eq("offer_id", offer.id);
    if (error) return fail(error.message);
    const rows = have ?? [];
    // The description is his word as it stands now: the one this form sent before is replaced, never kept beside it.
    // Sent again unchanged (the same press repeated), the one already read stays, so nothing new is read and no
    // second build is started over a build that is running. A description added on the offer's own page is not
    // this form's to replace: it stays, whatever is sent here.
    const typed = rows.filter((r) => r.kind === "text" && !r.url && r.title === TYPED_TITLE);
    const standIns = rows.filter((r) => r.kind === "text" && !r.url && r.title === SETUP_TITLE);
    const words = new Map<string, string>();
    if (typed.length > 0 && (text || input.replaces)) {
      const { data: earlier } = await supabase.from("offer_sources").select("id, extracted_text").in("id", typed.map((r) => r.id));
      for (const r of earlier ?? []) words.set(r.id, r.extracted_text ?? "");
    }
    const says = (id: string, what: string) => !!what && words.has(id) && sameWords(words.get(id) ?? "", what);
    const kept = typed.find((r) => r.extraction_status === "done" && says(r.id, text))?.id ?? null;
    if (kept) {
      held++;
      text = "";
    }
    const mine = (id: string) => says(id, input.replaces) || says(id, input.text);
    replaced = [
      // what this form sent before, once it was read
      ...typed.filter((r) => r.id !== kept && r.extraction_status === "done" && says(r.id, input.replaces)).map((r) => r.id),
      // the answers that stood in for a description when nothing else could be read
      ...standIns.map((r) => r.id),
    ];
    // a call of this form that died left its description unread: that row goes now, and the text is read afresh below
    const drop: string[] = typed.filter((r) => r.id !== kept && r.extraction_status !== "done" && mine(r.id)).map((r) => r.id);
    const covered = (same: typeof rows): boolean => {
      drop.push(...same.filter((r) => r.extraction_status === "failed").map((r) => r.id));
      if (same.some((r) => r.extraction_status === "done")) {
        held++;
        return true;
      }
      const waiting = same.find((r) => r.extraction_status === "pending" || r.extraction_status === "processing");
      if (waiting) again.push(waiting);
      return !!waiting;
    };
    urls = urls.filter((u) => !covered(rows.filter((r) => r.url === u)));
    files = files.filter((f) => !covered(rows.filter((r) => r.storage_path === f.storage_path)));
    if (drop.length > 0) await supabase.from("offer_sources").delete().in("id", drop);
  }

  const pages = await browserReads(urls, input.browser);
  const rows = [
    ...pages.read.map((p) => ({ ...base, kind: "text", url: p.url, title: p.title.slice(0, 200), extracted_text: p.text })),
    ...pages.fetch.map((url) => ({ ...base, kind: "url", url, title: hostOf(url) })),
    ...files.map((f) => ({ ...base, kind: "file", storage_path: f.storage_path, title: f.name, mime_type: f.mime_type })),
    ...(text ? [{ ...base, kind: "text", title: TYPED_TITLE, extracted_text: text }] : []),
  ];
  // an offer whose setup says what the product is can be built from those answers when nothing else is read
  const standIn = input.extract && opts.setupStandsIn ? setupSourceText(offer.setup) : null;
  if (rows.length === 0 && again.length === 0 && held === 0 && !standIn) {
    return fail(opts.setupStandsIn ? "Paste a link or say what you are selling." : "Add at least one source: a URL, a file or a description.");
  }
  let all: SourceRef[] = again;
  if (rows.length > 0) {
    const { data: inserted, error } = await supabase.from("offer_sources").insert(rows).select("id, kind, url, title");
    if (error) return fail(error.message);
    all = [...(inserted ?? []), ...again];
  }
  const reads = await readSources(supabase, all);
  const isRead = (r: SourceRef) => !!reads.get(r.id)?.done;
  const failed = all.filter((r) => !isRead(r));
  const unreadOf = (r: SourceRef): UnreadSource => ({ kind: kindOf(r.kind), label: sourceLabel(r), reason: plainReadReason(reads.get(r.id)?.error, r.kind) });

  // the reader itself never answered (down, or the connection to it): no source is at fault, and pasting text would not help
  const readerSilent = all.length > 0 && failed.length === all.length && failed.every((r) => (reads.get(r.id)?.error ?? "").startsWith("ingest-source:"));

  // a video's references: nothing is built from them and none is required, so only a reader that never answered fails the call
  if (!input.extract) {
    revalidateOffer(offer.id);
    if (readerSilent) return fail(READER_SILENT);
    const unread = failed.map(unreadOf);
    return done({ count: all.length - failed.length + held, unread, note: partialReadNote(unread), building: false });
  }

  const words = new Map<string, number>();
  const fetched = all.filter((r) => r.kind === "url" && isRead(r)).map((r) => r.id);
  if (fetched.length > 0) {
    const { data: texts } = await supabase.from("offer_sources").select("id, extracted_text").in("id", fetched);
    for (const t of texts ?? []) words.set(t.id, pageWords(t.extracted_text ?? ""));
  }
  // a page that came back short is no ground to build on by itself: what else the offer holds decides (settleReads)
  let otherRead = false;
  if ([...words.values()].some(pageIsThin)) {
    const mine = new Set(all.map((r) => r.id));
    const { data: others } = await supabase.from("offer_sources").select("id").eq("offer_id", offer.id).eq("extraction_status", "done");
    otherRead = (others ?? []).some((r) => !mine.has(r.id) && !replaced.includes(r.id));
  }
  const settled = settleReads({
    sources: all.map((r) => ({ id: r.id, kind: kindOf(r.kind), label: sourceLabel(r), done: isRead(r), error: reads.get(r.id)?.error ?? null, words: words.get(r.id) })),
    held,
    hasBrief: briefHolds(offer.brief),
    setupSaysWhat: !!setupSourceText(offer.setup),
    otherRead,
  });
  const readNow = settled.read;
  const unread = settled.unread;

  let standInRead = false;
  if (readNow.length === 0 && held === 0 && standIn) {
    const { data: row } = await supabase.from("offer_sources").insert({ ...base, kind: "text", title: SETUP_TITLE, extracted_text: standIn }).select("id, kind, url, title").single();
    if (row) {
      standInRead = !!(await readSources(supabase, [row])).get(row.id)?.done;
      if (!standInRead) await supabase.from("offer_sources").delete().eq("id", row.id);
    }
  }
  const count = readNow.length + held + (standInRead ? 1 : 0);

  if (count === 0) {
    if (input.keepUnread) {
      revalidateOffer(offer.id);
      return done({ count: 0, unread, note: null, building: false });
    }
    // A retry starts clean: what this call added goes (an uploaded file stays in storage, where the retry finds it).
    // The offer's status has no putting back: it was never marked as building, because nothing was asked to build.
    if (all.length > 0) await supabase.from("offer_sources").delete().in("id", all.map((r) => r.id));
    revalidateOffer(offer.id);
    return fail(readerSilent ? READER_SILENT : nothingReadMessage(unread));
  }

  // the new ones are in: what they take the place of goes now, before the build reads the offer's sources
  if (replaced.length > 0) await supabase.from("offer_sources").delete().in("id", replaced);

  // the build, once: when something new was read, or when nothing is new and the offer was never built
  const fresh = readNow.length > 0 || standInRead;
  let building = offer.status === "extracting";
  let buildNote: string | null = null;
  if (buildFollows({ fresh, hasBrief: briefHolds(offer.brief), status: offer.status })) {
    const err = await startBriefBuild(supabase, offer);
    building = !err;
    if (err) {
      console.warn(`offer ${offer.id}: the brief build did not start: ${err}`);
      buildNote = "The sources were read, but the brief did not start building. It starts when you write a piece, or press Build the brief on the offer page.";
    }
  }
  revalidateOffer(offer.id);
  return done({ count, unread, note: [partialReadNote(unread), buildNote].filter(Boolean).join(" ") || null, building });
}

/**
 * The new-offer page: attach the sources and start the brief. Unread sources show in the offer's sources list. It
 * answers and does not redirect: the form drops its kept copy and goes to the offer only on this answer, so a
 * redirect for any other reason (signed out, no workspace left) is never taken for the offer being made.
 */
export async function submitOfferSources(raw: SourcesInput): Promise<ActionResult<SourcesAdded>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = SourcesInput.safeParse(raw);
  if (!parsed.success) return fail("Check the URLs: each line must be a full address starting with http:// or https://.");
  try {
    return await insertAndIngest(g.ctx, parsed.data, { setupStandsIn: true });
  } catch (e) {
    return fail(`The sources could not be added (${msg(e)}). Nothing you typed is lost. Try again.`);
  }
}

/** Add sources to an existing offer (no redirect). What could not be read comes back with the count of what was. */
export async function addOfferSources(raw: SourcesInput): Promise<ActionResult<SourcesAdded>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = SourcesInput.safeParse(raw);
  if (!parsed.success) return fail("Check the URLs: each line must be a full address starting with http:// or https://.");
  try {
    return await insertAndIngest(g.ctx, parsed.data);
  } catch (e) {
    return fail(`The sources could not be added (${msg(e)}). Nothing you typed is lost. Try again.`);
  }
}

/** Reads a source again. The brief is rebuilt only when the read works; a read that fails leaves the offer as it was. */
export async function retrySource(sourceId: string): Promise<ActionResult<{ rebuilding: boolean }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId } = g.ctx;
  const { data: src } = await supabase.from("offer_sources").select("id, offer_id, kind, url, title").eq("id", sourceId).eq("workspace_id", workspaceId).maybeSingle();
  if (!src) return fail("Source not found.");
  const offer = await loadOffer(g.ctx, src.offer_id);
  if (!offer) return fail("Offer not found.");
  await supabase.from("offer_sources").update({ extraction_status: "pending", error: null }).eq("id", src.id);
  const read = (await readSources(supabase, [src])).get(src.id);
  if (!read?.done) {
    revalidateOffer(offer.id);
    return fail(`${sentenceStart(sourceLabel(src))} could not be read (${plainReadReason(read?.error, src.kind)}).`);
  }
  // a video's references feed its research: there is no brief to rebuild
  const isVideo = !!offer.setup && typeof offer.setup === "object" && !Array.isArray(offer.setup) && !!(offer.setup as Record<string, unknown>).video;
  const err = isVideo ? null : await startBriefBuild(supabase, offer);
  revalidateOffer(offer.id);
  return err ? fail("The source was read, but the brief did not start rebuilding. Use Re-run extraction in the offer's menu.") : done({ rebuilding: !isVideo });
}

export async function deleteSource(sourceId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId } = g.ctx;
  const { data: src } = await supabase.from("offer_sources").select("id, offer_id, storage_path").eq("id", sourceId).eq("workspace_id", workspaceId).maybeSingle();
  if (!src) return fail("Source not found.");
  if (src.storage_path) await supabase.storage.from("offer-sources").remove([src.storage_path]);
  const { error } = await supabase.from("offer_sources").delete().eq("id", src.id);
  if (error) return fail(error.message);
  revalidateOffer(src.offer_id);
  return done(undefined);
}

/** Re-run the brief + ledger extraction over the sources already ingested. */
export async function reextractOffer(offerId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const err = await startBriefBuild(g.ctx.supabase, offer);
  revalidateOffer(offer.id);
  return err ? fail(buildNotStartedMessage(err)) : done(undefined);
}

// ---------------------------------------------------------------- brief + questions

export async function saveBrief(offerId: string, input: { name: string; brief: unknown }): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = OfferBriefSchema.safeParse(input.brief);
  if (!parsed.success) return fail(`Brief is incomplete: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  const brief = parsed.data;
  const name = input.name.trim() || brief.product_name || "Untitled offer";
  const { error } = await g.ctx.supabase
    .from("offers")
    .update({
      name: name.slice(0, 120),
      brief: brief as unknown as J,
      audience: brief.audience.who || null,
      price: brief.price.text || null,
      guarantee: brief.guarantee.text,
      positioning: brief.positioning,
    })
    .eq("id", offerId)
    .eq("workspace_id", g.ctx.workspaceId);
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done(undefined);
}

export async function setOfferStatus(offerId: string, status: "draft" | "ready" | "archived" | "needs_review"): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { error } = await g.ctx.supabase.from("offers").update({ status }).eq("id", offerId).eq("workspace_id", g.ctx.workspaceId);
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done(undefined);
}

export async function addQuestion(offerId: string, question: string, why: string | null): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const q = question.trim();
  if (!q) return fail("Write the question first.");
  const { error } = await g.ctx.supabase.from("offer_questions").insert({ offer_id: offerId, workspace_id: g.ctx.workspaceId, question: q, why });
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done(undefined);
}

/**
 * Save answers to open questions. With reextract, the answers become a text source
 * (kind 'text', extracted_text holds the Q&A), the reader stores it, and the brief is rebuilt.
 */
export async function answerQuestions(
  offerId: string,
  input: { answers: { id: string; answer: string }[]; note: string; reextract: boolean },
): Promise<ActionResult<{ reextracted: boolean }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId } = g.ctx;
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const { data: questions } = await supabase.from("offer_questions").select("id, question").eq("offer_id", offer.id);
  const byId = new Map((questions ?? []).map((q) => [q.id, q.question]));
  const answered: { q: string; a: string }[] = [];
  for (const { id, answer } of input.answers) {
    if (!byId.has(id)) continue;
    const a = answer.trim();
    const { error } = await supabase.from("offer_questions").update({ answer: a || null, answered_at: a ? new Date().toISOString() : null }).eq("id", id);
    if (error) return fail(error.message);
    if (a) answered.push({ q: byId.get(id)!, a });
  }
  const note = input.note.trim();
  if (!input.reextract) {
    revalidateOffer(offer.id);
    return done({ reextracted: false });
  }
  if (answered.length === 0 && !note) {
    const err = await startBriefBuild(supabase, offer);
    revalidateOffer(offer.id);
    return err ? fail(buildNotStartedMessage(err)) : done({ reextracted: true });
  }
  const text = [
    "Answers to open questions, supplied by the offer owner.",
    ...answered.map(({ q, a }) => `Q: ${q}\nA: ${a}`),
    ...(note ? [`Additional notes:\n${note}`] : []),
  ].join("\n\n");
  const { data: src, error } = await supabase
    .from("offer_sources")
    .insert({ offer_id: offer.id, workspace_id: workspaceId, kind: "text", title: `Answers to open questions (${new Date().toLocaleDateString("en-US")})`, extracted_text: text })
    .select("id, kind")
    .single();
  if (error) return fail(error.message);
  // read first, build after: the offer is only marked as building once the build has been asked for
  const read = (await readSources(supabase, [src])).get(src.id);
  if (!read?.done) {
    revalidateOffer(offer.id);
    return fail(`Your answers were saved, but could not be read into the brief (${plainReadReason(read?.error, "text")}). Use Re-run extraction in the offer's menu to try again.`);
  }
  const err = await startBriefBuild(supabase, offer);
  revalidateOffer(offer.id);
  return err ? fail(`Your answers were saved. ${buildNotStartedMessage(err)}`) : done({ reextracted: true });
}

// ---------------------------------------------------------------- research

export async function refreshResearch(offerId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const err = await invokeFn(g.ctx.supabase, "refresh-research", { offer_id: offer.id });
  revalidateOffer(offer.id);
  return err ? fail(err) : done(undefined);
}

/** Makes an earlier dossier the one the writer uses; the others are kept. */
export async function activateResearch(offerId: string, researchId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const { data: row } = await g.ctx.supabase.from("offer_research").select("id, active").eq("id", researchId).eq("offer_id", offer.id).maybeSingle();
  if (!row) return fail("That research version is not on this offer.");
  if (row.active) return done(undefined);
  const off = await g.ctx.supabase.from("offer_research").update({ active: false }).eq("offer_id", offer.id).eq("active", true);
  if (off.error) return fail(off.error.message);
  const on = await g.ctx.supabase.from("offer_research").update({ active: true }).eq("id", row.id);
  if (on.error) return fail(on.error.message);
  revalidateOffer(offer.id);
  return done(undefined);
}

// ---------------------------------------------------------------- claims ledger

const ClaimInput = z.object({
  claim_text: z.string().trim().min(1, "Write the claim."),
  claim_type: ClaimType,
  role: z.enum(CLAIM_ROLES).nullable(),
  evidence_grade: z.enum(EVIDENCE_GRADES).nullable(),
  evidence: z.object({
    source_ref: z.string().nullable(),
    quote: z.string().nullable(),
    endpoint: z.string().nullable(),
    population: z.string().nullable(),
    dose: z.string().nullable(),
    duration: z.string().nullable(),
    effect_size: z.string().nullable(),
  }),
  precision: z.string().nullable(),
  typical_result: z.string().nullable(),
  status: z.enum(CLAIM_STATUSES),
  material_connection: z.boolean(),
  story_claim: z.boolean(),
  establishment_signal: z.boolean(),
});
export type ClaimInput = z.input<typeof ClaimInput>;

export async function saveClaim(offerId: string, claimId: string | null, raw: ClaimInput): Promise<ActionResult<{ id: string }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = ClaimInput.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid claim.");
  const { supabase, workspaceId } = g.ctx;
  const v = parsed.data;
  const fields = {
    claim_text: v.claim_text,
    claim_type: v.claim_type,
    role: v.role,
    evidence_grade: v.evidence_grade,
    evidence: v.evidence as unknown as J,
    precision: v.precision,
    typical_result: v.typical_result,
    status: v.status,
    material_connection: v.material_connection,
    story_claim: v.story_claim,
    establishment_signal: v.establishment_signal,
  };
  if (claimId) {
    const { data, error } = await supabase.from("offer_claims").update(fields).eq("id", claimId).eq("workspace_id", workspaceId).select("id").single();
    if (error) return fail(error.message);
    revalidateOffer(offerId);
    return done({ id: data.id });
  }
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const { data, error } = await supabase
    .from("offer_claims")
    .insert({ ...fields, offer_id: offer.id, workspace_id: workspaceId, created_by: "user" })
    .select("id")
    .single();
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done({ id: data.id });
}

export async function deleteClaim(offerId: string, claimId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { error } = await g.ctx.supabase.from("offer_claims").delete().eq("id", claimId).eq("workspace_id", g.ctx.workspaceId);
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done(undefined);
}

/**
 * The user's decision on a flagged claim. The flag stays on the row for the record.
 * keep: the claim stands as written (status unverified unless the user later verifies it).
 * rewrite: suggested_rewrite replaces claim_text.
 * drop: the row stays visible, marked dropped; the engine never uses it.
 */
export async function decideClaim(offerId: string, claimId: string, decision: "keep" | "rewrite" | "drop"): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId } = g.ctx;
  const { data: claim } = await supabase.from("offer_claims").select("id, flag").eq("id", claimId).eq("workspace_id", workspaceId).maybeSingle();
  if (!claim) return fail("Claim not found.");
  const flag = (claim.flag ?? {}) as { suggested_rewrite?: string | null };
  const update: ClaimUpdate = { user_decision: decision };
  if (decision === "rewrite") {
    if (!flag.suggested_rewrite) return fail("This flag has no suggested rewrite. Edit the claim instead.");
    // the ledger's words go into the copy as written: no em dash, emoji or hashtag rides in with a rewrite (docs/04 §7.1)
    update.claim_text = stripNeverTells(flag.suggested_rewrite);
    update.status = "unverified";
  } else if (decision === "keep") {
    update.status = "unverified";
  } else {
    update.status = "flagged";
  }
  const { error } = await supabase.from("offer_claims").update(update).eq("id", claim.id);
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done(undefined);
}

// ---------------------------------------------------------------- offer variants

async function requeueWaiting(ctx: Ctx, offerId: string, variantIds: string[], newVariantId: string): Promise<string[]> {
  if (variantIds.length === 0) return [];
  const { data: waiting } = await ctx.supabase.from("generations").select("id, variant_id").eq("offer_id", offerId).eq("status", "needs_input").in("variant_id", variantIds);
  const requeued: string[] = [];
  for (const gen of waiting ?? []) {
    if (gen.variant_id !== newVariantId) await ctx.supabase.from("generations").update({ variant_id: newVariantId }).eq("id", gen.id);
    const { error } = await ctx.supabase.rpc("requeue_generation", { p_generation_id: gen.id, p_from_step: "argument" });
    if (!error) requeued.push(gen.id);
  }
  return requeued;
}

export async function approveVariant(offerId: string, variantId: string): Promise<ActionResult<{ requeued: number }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId, userId } = g.ctx;
  const { data: v, error } = await supabase
    .from("offer_variants")
    .update({ status: "approved", approved_by: userId, approved_at: new Date().toISOString() })
    .eq("id", variantId)
    .eq("workspace_id", workspaceId)
    .select("id, offer_id")
    .single();
  if (error) return fail(error.message);
  const requeued = await requeueWaiting(g.ctx, v.offer_id, [v.id], v.id);
  revalidateOffer(offerId);
  revalidatePath("/app/generations");
  return done({ requeued: requeued.length });
}

export async function rejectVariant(offerId: string, variantId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { error } = await g.ctx.supabase.from("offer_variants").update({ status: "rejected", approved_by: null, approved_at: null }).eq("id", variantId).eq("workspace_id", g.ctx.workspaceId);
  if (error) return fail(error.message);
  revalidateOffer(offerId);
  return done(undefined);
}

/** Approve a variant copied from the brief: the offer exactly as the sources describe it. */
export async function skipOfferConstruction(offerId: string): Promise<ActionResult<{ requeued: number }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { supabase, workspaceId, userId } = g.ctx;
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const brief = normalizeBrief(offer.brief);
  const chosen = chosenFromBrief(brief);
  const { data: proposed } = await supabase.from("offer_variants").select("id").eq("offer_id", offer.id).eq("status", "proposed");
  const { data: v, error } = await supabase
    .from("offer_variants")
    .insert({
      offer_id: offer.id,
      workspace_id: workspaceId,
      options_sheet: [],
      chosen: chosen as unknown as J,
      reasons: chosen.reasons as string,
      guarantee: chosen.guarantee,
      deadline: null,
      // the note says what arrives when; a skipped construction has none (the reasons above already say it was skipped)
      gap_note: null,
      status: "approved",
      approved_by: userId,
      approved_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (error) return fail(error.message);
  const requeued = await requeueWaiting(g.ctx, offer.id, (proposed ?? []).map((p) => p.id), v.id);
  revalidateOffer(offer.id);
  revalidatePath("/app/generations");
  return done({ requeued: requeued.length });
}

// ---------------------------------------------------------------- voice profiles

const VoiceCreate = z.object({
  offerId: z.string().uuid().nullable(),
  name: z.string().trim().min(1, "Name the voice."),
  samples: z.array(z.object({ title: z.string().nullable(), text: z.string().trim().min(1) })).min(3, "Paste at least three samples.").max(10, "Ten samples at most."),
});
export type VoiceCreateInput = z.input<typeof VoiceCreate>;

export async function createVoiceProfile(raw: VoiceCreateInput, revalidateOfferId: string): Promise<ActionResult<{ id: string }>> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = VoiceCreate.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid voice profile.");
  const { supabase, workspaceId } = g.ctx;
  const { data, error } = await supabase
    .from("voice_profiles")
    .insert({ workspace_id: workspaceId, offer_id: parsed.data.offerId, name: parsed.data.name, samples: parsed.data.samples as unknown as J })
    .select("id")
    .single();
  if (error) return fail(error.message);
  const err = await invokeFn(supabase, "voice-profile", { voice_profile_id: data.id });
  revalidateOffer(revalidateOfferId);
  if (err) return fail(`Profile saved, but analysis did not start. ${err}`);
  return done({ id: data.id });
}

const VoiceUpdate = z.object({
  name: z.string().trim().min(1),
  greeting: z.string().nullable(),
  readability_band: z.string().nullable(),
  idiom_bank: z.array(z.string()),
  dead_words: z.array(z.string()),
  exemplar_paragraphs: z.array(z.object({ label: z.string(), text: z.string() })),
  story_inventory: z.array(z.string()),
  samples: z.array(z.object({ title: z.string().nullable(), text: z.string().trim().min(1) })).max(10),
});
export type VoiceUpdateInput = z.input<typeof VoiceUpdate>;

export async function updateVoiceProfile(id: string, raw: VoiceUpdateInput, revalidateOfferId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = VoiceUpdate.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid voice profile.");
  const v = parsed.data;
  const { error } = await g.ctx.supabase
    .from("voice_profiles")
    .update({
      name: v.name,
      greeting: v.greeting,
      readability_band: v.readability_band,
      idiom_bank: v.idiom_bank,
      dead_words: v.dead_words,
      exemplar_paragraphs: v.exemplar_paragraphs as unknown as J,
      story_inventory: v.story_inventory,
      samples: v.samples as unknown as J,
    })
    .eq("id", id)
    .eq("workspace_id", g.ctx.workspaceId);
  if (error) return fail(error.message);
  revalidateOffer(revalidateOfferId);
  return done(undefined);
}

export async function rerunVoiceProfile(id: string, revalidateOfferId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { data } = await g.ctx.supabase.from("voice_profiles").select("id").eq("id", id).eq("workspace_id", g.ctx.workspaceId).maybeSingle();
  if (!data) return fail("Voice profile not found.");
  const err = await invokeFn(g.ctx.supabase, "voice-profile", { voice_profile_id: id });
  revalidateOffer(revalidateOfferId);
  return err ? fail(err) : done(undefined);
}

export async function deleteVoiceProfile(id: string, revalidateOfferId: string): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const { error } = await g.ctx.supabase.from("voice_profiles").delete().eq("id", id).eq("workspace_id", g.ctx.workspaceId);
  if (error) return fail(error.message);
  revalidateOffer(revalidateOfferId);
  return done(undefined);
}

// ---------------------------------------------------------------- per-offer config

const ConfigInput = z.object({
  vertical: z.string().trim().nullable(),
  business_opportunity: z.boolean(),
  notice_recipient: z.boolean(),
  humor_policy: z.object({ allowed: z.boolean(), notes: z.string().nullable() }),
  greeting: z.string().nullable(),
  edge_tolerance: z.enum(EDGE_TOLERANCES).nullable(),
  refund_window_days: z.number().int().min(0).nullable(),
  first_week_experience: z.string().nullable(),
});
export type ConfigInput = z.input<typeof ConfigInput>;

export async function saveOfferConfig(offerId: string, raw: ConfigInput): Promise<ActionResult> {
  const g = await editor();
  if (!g.ok) return fail(g.error);
  const parsed = ConfigInput.safeParse(raw);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "Invalid settings.");
  const offer = await loadOffer(g.ctx, offerId);
  if (!offer) return fail("Offer not found.");
  const v = parsed.data;
  const { error } = await g.ctx.supabase.from("offer_config").upsert(
    {
      offer_id: offer.id,
      workspace_id: g.ctx.workspaceId,
      vertical: v.vertical || null,
      business_opportunity: v.business_opportunity,
      notice_recipient: v.notice_recipient,
      humor_policy: v.humor_policy as unknown as J,
      greeting: v.greeting,
      edge_tolerance: v.edge_tolerance,
      refund_window_days: v.refund_window_days,
      first_week_experience: v.first_week_experience,
    },
    { onConflict: "offer_id" },
  );
  if (error) return fail(error.message);
  revalidateOffer(offer.id);
  return done(undefined);
}
