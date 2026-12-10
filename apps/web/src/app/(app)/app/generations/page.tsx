import Link from "next/link";
import { Suspense } from "react";
import { Plus, Globe, Video } from "lucide-react";
import { requireWorkspace, canEdit } from "@/lib/auth";
import { listGenerations, listOfferOptions } from "@/lib/data/generations";
import { listRewrites } from "@/lib/data/offers";
import { allFormatCards } from "@/lib/formats";
import { PageHeader, EmptyState } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { GenerationList } from "@/components/generations/generation-list";
import { GenerationFilters } from "@/components/generations/generation-filters";
import { LiveRefresh } from "@/components/generations/use-live-refresh";

export const metadata = { title: "Copy" };
export const dynamic = "force-dynamic";

type Search = { offer?: string; status?: string; format?: string };

export default async function GenerationsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const current = await requireWorkspace();
  const editor = canEdit(current.role);
  const [items, offers, rewrites] = await Promise.all([listGenerations(current.workspace.id, params), listOfferOptions(current.workspace.id), listRewrites(current.workspace.id)]);
  const waiting = rewrites.filter((r) => !r.generation).length;
  const filtered = !!(params.offer || params.status || params.format);
  const anyLive = items.some((g) => g.status === "running" || g.status === "queued");
  const formats = allFormatCards().map((f) => ({ id: f.id, name: f.name }));

  return (
    <>
      <LiveRefresh workspaceId={current.workspace.id} polling={anyLive} />
      <PageHeader
        title="Copy"
        description="Every piece of copy written from your offers, with its argument, reviews and versions."
        actions={
          editor ? (
            <>
              <Button asChild variant="outline" className="rounded-full">
                <Link href="/app/video/new"><Video className="h-4 w-4" /> YouTube script</Link>
              </Button>
              <Button asChild variant="outline" className="rounded-full">
                <Link href="/app/rewrite"><Globe className="h-4 w-4" /> Rewrite a page{waiting ? ` (${waiting} read, not written)` : ""}</Link>
              </Button>
              <Button asChild className="rounded-full shadow-glow">
                <Link href="/app/generations/new"><Plus className="h-4 w-4" /> New copy</Link>
              </Button>
            </>
          ) : null
        }
      />
      <div className="mb-4">
        <Suspense>
          <GenerationFilters offers={offers.map((o) => ({ id: o.id, name: o.name }))} formats={formats} />
        </Suspense>
      </div>
      {items.length === 0 ? (
        filtered ? (
          <EmptyState title="Nothing matches these filters" description="Clear a filter or two to see the rest of your copy." />
        ) : offers.length === 0 ? (
          <EmptyState
            title="Write your first piece"
            description="Say what you are selling, pick what you want written, press Write it. A link, a sentence or two, or both is enough, and it is saved as an offer along the way. Everything else is optional."
            action={editor ? <Button asChild className="rounded-full shadow-glow"><Link href="/app/generations/new"><Plus className="h-4 w-4" /> Write the first piece</Link></Button> : <p className="text-xs text-ink-muted">You have view-only access. Ask an owner or editor to write the first piece.</p>}
          />
        ) : (
          <EmptyState
            title="No copy yet"
            description="Pick an offer and what you want written, then press Write it. The argument is chosen first, the draft stays within the offer's facts, and persuasion and facts are reviewed separately."
            action={editor ? <Button asChild className="rounded-full shadow-glow"><Link href="/app/generations/new"><Plus className="h-4 w-4" /> Write the first piece</Link></Button> : null}
          />
        )
      ) : (
        <GenerationList items={items} />
      )}
    </>
  );
}
