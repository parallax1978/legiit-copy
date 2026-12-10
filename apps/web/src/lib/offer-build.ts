/**
 * Reading an offer's sources and starting its brief, as two separate asks of the backend. The reader (the
 * ingest-source function) is only ever asked to read: it answers with what happened to each source, and this module
 * decides what follows. The build (the extract-offer function) is started once, here, after the reads are known.
 * That keeps the web tier right whichever way the reader treats the offer's status, and makes a double start or an
 * offer left "extracting" with nothing running a thing only this file can cause. Server only; not a server action.
 */
import "server-only";
import { FunctionsHttpError } from "@supabase/supabase-js";
import type { createClient } from "@/lib/supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Calls an edge function; the error is the function's own message when it gave one, prefixed with the function's name. */
export async function invokeFunction<T = unknown>(supabase: Supabase, name: string, body: Record<string, unknown>): Promise<{ data: T | null; error: string | null }> {
  let res: { data: unknown; error: unknown };
  try {
    res = await supabase.functions.invoke(name, { body });
  } catch (e) {
    return { data: null, error: `${name}: ${e instanceof Error ? e.message : String(e)}` };
  }
  const { data, error } = res;
  if (!error) return { data: (data ?? null) as T | null, error: null };
  if (error instanceof FunctionsHttpError) {
    try {
      const j = (await error.context.json()) as { error?: string; message?: string };
      return { data: null, error: `${name}: ${j.error ?? j.message ?? error.message}` };
    } catch {
      return { data: null, error: `${name}: ${error.message}` };
    }
  }
  return { data: null, error: `${name}: ${error instanceof Error ? error.message : String(error)}` };
}

export interface SourceRead {
  /** the source's text was read and stored */
  done: boolean;
  /** the reader's own reason when it was not */
  error: string | null;
}

interface ReaderAnswer {
  extraction_status?: string;
  error?: string | null;
}

/**
 * Has each source read, and says how each one ended. The build is never asked for here. Pages the reader fetches
 * go one after another, because each also looks for the site's pricing, terms and about pages and a second fetch of
 * the same site should find them already stored; files and typed text hold no such step and are read together.
 * The source rows are the record: what the reader answered is only used when a row could not be looked up, and a
 * row the reader never settled (a call that died) is marked failed so nothing waits on it.
 */
export async function readSources(supabase: Supabase, sources: { id: string; kind: string }[]): Promise<Map<string, SourceRead>> {
  const answers = new Map<string, SourceRead>();
  const readOne = async (id: string) => {
    const r = await invokeFunction<ReaderAnswer>(supabase, "ingest-source", { source_id: id, run_extraction: false });
    if (r.error) answers.set(id, { done: false, error: r.error });
    else answers.set(id, { done: r.data?.extraction_status === "done", error: r.data?.extraction_status === "done" ? null : r.data?.error ?? "the reader gave no reason" });
  };
  const fetched = sources.filter((s) => s.kind === "url");
  const rest = sources.filter((s) => s.kind !== "url");
  await Promise.all([
    (async () => {
      for (const s of fetched) await readOne(s.id);
    })(),
    ...rest.map((s) => readOne(s.id)),
  ]);

  const out = new Map<string, SourceRead>();
  const ids = sources.map((s) => s.id);
  if (ids.length === 0) return out;
  const { data: rows } = await supabase.from("offer_sources").select("id, extraction_status, error").in("id", ids);
  const byId = new Map((rows ?? []).map((r) => [r.id, r]));
  for (const id of ids) {
    const row = byId.get(id);
    const answer = answers.get(id) ?? { done: false, error: "the reader gave no reason" };
    if (row?.extraction_status === "done") out.set(id, { done: true, error: null });
    else if (row?.extraction_status === "failed") out.set(id, { done: false, error: row.error ?? answer.error ?? "the reader gave no reason" });
    else if (!row || answer.done) out.set(id, answer);
    else {
      // still "pending" or "processing" after the call returned: the reader died on it, so nothing is left waiting
      const error = answer.error ?? "the reader did not finish";
      await supabase.from("offer_sources").update({ extraction_status: "failed", error }).eq("id", id).in("extraction_status", ["pending", "processing"]);
      out.set(id, { done: false, error });
    }
  }
  return out;
}

/**
 * Starts the brief build once. The offer is marked "extracting" before the ask, so whatever looks at it next (the
 * offer page, a run about to start) sees a build in progress instead of starting a second; when the ask fails the
 * offer goes back to where it was, so it is never left "extracting" with nothing running. Returns the reason the
 * build did not start, or null when it did.
 */
export async function startBriefBuild(supabase: Supabase, offer: { id: string; status: string }): Promise<string | null> {
  await supabase.from("offers").update({ status: "extracting" }).eq("id", offer.id);
  const { error } = await invokeFunction(supabase, "extract-offer", { offer_id: offer.id });
  if (!error) return null;
  // only while it still says "extracting": the function may already have moved it and recorded its own reason
  await supabase
    .from("offers")
    .update({ status: offer.status === "extracting" ? "draft" : offer.status })
    .eq("id", offer.id)
    .eq("status", "extracting");
  return error;
}
