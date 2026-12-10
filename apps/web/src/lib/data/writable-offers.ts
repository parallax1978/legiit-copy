import type { createClient } from "@/lib/supabase/server";
import { OfferBrief } from "@engine/schemas/brief.ts";
import { setupSourceText } from "@/lib/setup-source";
import { nothingToWriteFrom } from "@/lib/source-read";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** What decides whether a piece can be written from an offer, as its row holds it. */
export interface OfferStanding {
  id: string;
  status: string;
  setup: unknown;
  /**
   * The stored brief, when the caller has it in hand (the action that starts a piece loads its one offer whole).
   * Left out by a list of offers, which does not load every brief: it is then looked up, and only for the offers
   * it decides.
   */
  brief?: unknown;
}

/** A source of one of those offers, as far as this decision reads it. */
export interface SourceStanding {
  offer_id: string;
  extraction_status: string;
  created_at: string;
}

/**
 * The most offers one lookup asks about: their ids travel in the request's address, which has a limit. Past it the
 * rest are taken to have something, which hides nothing. Lists come newest first, and the shell of a failed try is
 * new, so it is among the first.
 */
const LOOKUP_LIMIT = 100;
/** A source added this lately and not read yet is still being read (the engine waits on one for as long). */
const READ_WAIT_MS = 10 * 60_000;

/**
 * The stored brief as a run reads it (the engine's first step takes the offer's brief when it has the brief's
 * shape). An empty object, or one holding only the reason a build failed, is no brief.
 */
export function offerHasBrief(brief: unknown): boolean {
  return OfferBrief.safeParse(brief).success;
}

/**
 * The offers that have nothing to write from unless a source says otherwise: the ones worth looking sources up for.
 * An offer whose brief was not loaded stays in until the lookup has said whether it has one.
 */
export function offersToLookUp(rows: readonly OfferStanding[]): OfferStanding[] {
  return rows
    .filter((o) => nothingToWriteFrom({ status: o.status, hasBrief: o.brief !== undefined && offerHasBrief(o.brief), readSources: 0, saysWhatItIs: !!setupSourceText(o.setup) }))
    .slice(0, LOOKUP_LIMIT);
}

/**
 * Of those, the ones no source stands behind. A source stands when it was read, or was added lately and is still on
 * its way; one left waiting by a call that died counts for nothing, and neither does one that failed.
 */
export function offersNoSourceStandsBehind(candidates: readonly OfferStanding[], sources: readonly SourceStanding[], now: number): Set<string> {
  const stands = (s: SourceStanding) => s.extraction_status === "done" || ((s.extraction_status === "pending" || s.extraction_status === "processing") && now - Date.parse(s.created_at) <= READ_WAIT_MS);
  const behind = new Set(sources.filter(stands).map((s) => s.offer_id));
  return new Set(candidates.filter((o) => !behind.has(o.id)).map((o) => o.id));
}

/**
 * The offers among `rows` with nothing to write from (nothingToWriteFrom in lib/source-read.ts): no brief, no
 * source that was read or is being read, no build running and no setup answer saying what the product is. The
 * engine builds a brief from a read source or from that answer, and from nothing else, so a run on such an offer
 * can only fail. A try whose page could not be read leaves one behind; it is kept for the retry, and stays on the
 * offers list where its sources can be added.
 *
 * A brief the caller loaded is read whole, the way a run reads it. For a list, which loads none, the database is
 * asked which of the offers in question hold no brief at all: every brief names its product, and neither the empty
 * object a new offer starts with nor the note a failed build leaves does. So a list can only err towards showing an
 * offer, and the action that starts a piece, which reads the one brief whole, is the exact check.
 * A lookup that fails hides nothing: every offer is taken to have something.
 */
export async function offersWithNothingToWriteFrom(supabase: Supabase, rows: readonly OfferStanding[], now: number = Date.now()): Promise<Set<string>> {
  const candidates = offersToLookUp(rows);
  if (candidates.length === 0) return new Set();
  const unseen = candidates.filter((o) => o.brief === undefined).map((o) => o.id);
  const [sources, briefless] = await Promise.all([
    supabase
      .from("offer_sources")
      .select("offer_id, extraction_status, created_at")
      .in("offer_id", candidates.map((o) => o.id))
      .in("extraction_status", ["done", "pending", "processing"]),
    unseen.length > 0 ? supabase.from("offers").select("id").in("id", unseen).is("brief->product_name", null) : null,
  ]);
  if (sources.error || briefless?.error) return new Set();
  const without = new Set((briefless?.data ?? []).map((o) => o.id));
  return offersNoSourceStandsBehind(candidates.filter((o) => o.brief !== undefined || without.has(o.id)), sources.data ?? [], now);
}

/** The workspace has an offer a piece can be written from. Answers yes when it cannot tell. */
export async function hasWritableOffer(supabase: Supabase, workspaceId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("offers")
    .select("id, status, setup")
    .eq("workspace_id", workspaceId)
    .is("setup->video", null)
    .neq("status", "archived")
    .order("updated_at", { ascending: false })
    .limit(LOOKUP_LIMIT);
  if (error || !data) return true;
  if (data.length === 0) return false;
  const empty = await offersWithNothingToWriteFrom(supabase, data);
  return data.some((o) => !empty.has(o.id));
}
