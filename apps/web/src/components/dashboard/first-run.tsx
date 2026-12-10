import Link from "next/link";
import { Check, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Shown until the first piece is written. The first piece takes one screen (say what you are selling, pick what you
 * want written, press Write it), so that is the one thing asked for here; checking the facts is offered as something
 * to do after, never as a step in the way.
 */
export function FirstRunChecklist({ checklist, canEdit }: { checklist: { hasOffer: boolean; hasReadyOffer: boolean; hasGeneration: boolean }; canEdit: boolean }) {
  return (
    <section className="rounded-card border border-line bg-surface p-5 shadow-card md:p-6">
      <div className="flex flex-col gap-1 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-brand">Getting started</p>
          <h2 className="mt-1 text-lg font-bold text-ink">One screen to your first piece</h2>
        </div>
        <p className="max-w-md text-xs text-ink-muted">
          Copy here sells the result your offer produces and argues it from the offer&apos;s own facts. Every number, name, quote and price in a draft traces back to a fact read from what you gave it.
        </p>
      </div>
      <ol className="mt-5 grid gap-3 md:grid-cols-3">
        <li className="flex flex-col rounded-lg border border-brand-soft bg-brand-faint/40 p-4 md:col-span-2">
          <div className="flex items-center gap-2">
            <span className="brand-gradient inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white">1</span>
            <h3 className="text-sm font-semibold text-ink">Write your first piece</h3>
          </div>
          <p className="mt-2 flex-1 text-sm leading-relaxed text-ink-muted">
            {checklist.hasOffer
              ? "Pick your offer, pick what you want written and press Write it. Everything else is optional."
              : "Say what you are selling, pick what you want written and press Write it. A link, a sentence or two, or both is enough. It is saved as an offer along the way, and everything else is optional."}
          </p>
          {canEdit && (
            <Button asChild size="sm" className="mt-3 w-fit rounded-full shadow-glow">
              <Link href="/app/generations/new">
                Write copy <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          )}
        </li>
        <li className={cn("flex flex-col rounded-lg border border-line bg-surface-alt p-4", checklist.hasReadyOffer && "opacity-80")}>
          <div className="flex items-center gap-2">
            <span className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold", checklist.hasReadyOffer ? "bg-good text-white" : "bg-surface-sunken text-ink-muted")}>
              {checklist.hasReadyOffer ? <Check className="h-3.5 w-3.5" /> : 2}
            </span>
            <h3 className="text-sm font-semibold text-ink">Check the facts, when you like</h3>
          </div>
          <p className="mt-2 flex-1 text-xs leading-relaxed text-ink-muted">
            Optional. Each fact read from your offer gets a line: the claim, its evidence, its grade. Correct or drop any of them on the offer&apos;s page. Risky claims are flagged for you, never quietly softened.
          </p>
          {checklist.hasReadyOffer ? (
            <span className="mt-3 text-xs font-medium text-good">Done</span>
          ) : (
            canEdit &&
            checklist.hasOffer && (
              <Button asChild size="sm" variant="outline" className="mt-3 w-fit rounded-full">
                <Link href="/app/offers">
                  Open offers <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </Button>
            )
          )}
        </li>
      </ol>
      {!canEdit && <p className="mt-4 text-xs text-ink-soft">You have view access in this workspace. An owner or editor adds offers and writes copy.</p>}
    </section>
  );
}
