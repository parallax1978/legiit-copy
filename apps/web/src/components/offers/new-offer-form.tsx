"use client";
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowRight, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { submitOfferSources } from "@/lib/actions/offers";
import { didNotGoThrough, isNavigationSignal, isStaleAppError, staleAppMessage } from "@/lib/navigation-signal";
import { QuickOfferFields, useQuickOffer } from "./quick-offer-fields";

/** What the button says while Create offer works through its steps. */
type Phase = "idle" | "saving" | "uploading" | "reading" | "opening";

const NOTHING_TO_SELL = "Paste a link or say what you are selling.";

/**
 * A new offer from one box: a link, a sentence or two, or both. Who signs is prefilled, and everything else sits
 * closed under "More details (optional)". Create offer saves it, has the sources read and goes to the offer's page,
 * where the brief builds. The same fields make an offer on the New copy screen (quick-offer-fields.tsx), and what is
 * typed on one screen is there on the other.
 */
export function NewOfferForm({ signerDefault = "", draftScope = null }: { signerDefault?: string; /** the account and workspace the kept copy belongs to */ draftScope?: string | null }) {
  const router = useRouter();
  const quick = useQuickOffer({ scope: draftScope, signerDefault });
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState<string | null>(null);
  /** the problem is an app update under the open page: only a reload gets past it */
  const [reload, setReload] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = pending || phase !== "idle";
  const linkCount = quick.input.urls.length;
  const label =
    phase === "saving" ? "Saving your offer" : phase === "uploading" ? "Uploading documents" : phase === "reading" ? (linkCount > 1 ? "Reading the pages" : linkCount === 1 ? "Reading the page" : "Reading your words") : phase === "opening" ? "Opening your offer" : "Create offer";

  function fail(message: string, needsReload = false) {
    setProblem(message);
    setReload(needsReload);
    setPhase("idle");
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);
    setReload(false);
    if (!quick.ready) {
      setProblem(NOTHING_TO_SELL);
      document.getElementById("quick-offer")?.focus();
      return;
    }
    if (quick.hasInvalidFiles) {
      quick.setMoreOpen(true);
      setProblem("Remove the documents that cannot be uploaded first.");
      return;
    }
    // The first step is named here, before the work starts: an update made inside the transition below, ahead of its
    // first await, is held back until the whole of it has finished, and the button would say nothing meanwhile.
    setPhase("saving");
    startTransition(async () => {
      try {
        // the offer, once (a retry fills in the one the first try made), then the documents, once each
        const prepared = await quick.prepare(() => setPhase("uploading"));
        if (!prepared.ok) return fail(prepared.error);
        // the sources, once: read here, and the brief starts building
        setPhase("reading");
        const result = await submitOfferSources({ offerId: prepared.offerId, urls: prepared.urls, text: prepared.text, replaces: prepared.replaces, files: prepared.files, once: true });
        // Only this answer says the offer is made. Anything else (an error, no answer at all) keeps what was typed.
        if (!result || !result.ok) return fail(result ? result.error : didNotGoThrough("Create offer", quick.files.length > 0));
        if (result.data.note) toast.info(result.data.note, { duration: 12_000 });
        // what was typed has been handed on: the kept copy goes, and the page goes to the offer
        quick.forgetDraft();
        setPhase("opening");
        router.push(`/app/offers/${prepared.offerId}`);
      } catch (err) {
        // A redirect (signed out, no workspace left) arrives here as a thrown error. It is thrown on untouched
        // (lib/navigation-signal.ts), and the kept copy stays: it is there again when the user comes back.
        if (isNavigationSignal(err)) throw err;
        if (isStaleAppError(err)) fail(staleAppMessage(quick.files.length > 0), true);
        else fail(didNotGoThrough("Create offer", quick.files.length > 0));
      }
    });
  }

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      <div className="rounded-card border border-line bg-surface p-5 shadow-card sm:p-6">
        <QuickOfferFields quick={quick} disabled={busy} withName invalid={problem === NOTHING_TO_SELL} autoFocus />
      </div>
      {problem && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-bad-soft bg-bad-soft/40 px-3 py-2 text-sm text-bad">
          <p role="alert" className="min-w-0 flex-1">
            {problem}
          </p>
          {reload && (
            <Button type="button" size="sm" variant="outline" className="shrink-0 rounded-full" onClick={() => window.location.reload()}>
              <RefreshCw className="size-3.5" /> Reload
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-col-reverse items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-ink-muted">
          {phase === "reading" && linkCount > 0 ? (
            <>{linkCount > 1 ? "Reading the pages can take a minute or two." : "Reading the page can take up to a minute."} Stay on this screen.</>
          ) : (
            <>
              Next is the offer&apos;s page, where its brief and facts are built from what was read. Want the copy straight away?{" "}
              <Link className="underline hover:text-ink" href="/app/generations/new">
                Start from New copy
              </Link>
              : what you typed here is there too, and it saves the offer along the way.{quick.files.length > 0 ? " Documents need picking again there." : ""}
            </>
          )}
        </p>
        <Button type="submit" disabled={busy} className="shrink-0 rounded-full shadow-glow">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRight className="size-4" />}
          {label}
        </Button>
      </div>
    </form>
  );
}
