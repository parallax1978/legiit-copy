import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { getUser, requireWorkspace, canEdit } from "@/lib/auth";
import { getGenerationSettings, listOfferOptions, listVoiceProfiles, settingsToInput } from "@/lib/data/generations";
import { getSignerDefault } from "@/lib/data/signer";
import { PageHeader } from "@/components/app/page-header";
import { NewGenerationWizard } from "@/components/generations/new-generation-wizard";

/** "Write it" for something new reads the pasted pages from the server action before the piece starts: a browser launch and a page load or two fit in two minutes. */
export const maxDuration = 120;

export const metadata = { title: "New copy" };
export const dynamic = "force-dynamic";

export default async function NewGenerationPage({ searchParams }: { searchParams: Promise<{ offer?: string; format?: string; from?: string }> }) {
  const params = await searchParams;
  const current = await requireWorkspace();
  if (!canEdit(current.role)) redirect("/app/generations");
  const [offers, voiceProfiles, source, signerDefault] = await Promise.all([
    listOfferOptions(current.workspace.id),
    listVoiceProfiles(current.workspace.id),
    params.from ? getGenerationSettings(params.from, current.workspace.id) : Promise.resolve(null),
    getSignerDefault(current.workspace.id),
  ]);
  const initial = source ? settingsToInput(source) : null;
  // what is typed and left unsent is kept in the browser under the account and the workspace it was typed in
  const user = await getUser();
  const draftScope = user ? `${user.id}:${current.workspace.id}` : null;
  return (
    <>
      <Link href="/app/generations" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" /> All copy
      </Link>
      <PageHeader
        title="New copy"
        description={initial ? "Everything from the previous piece is filled in. Change what you want, then write it." : "Say what you are selling, pick what you want written, press Write it. Everything else is optional."}
      />
      <NewGenerationWizard offers={offers} voiceProfiles={voiceProfiles} initialOfferId={initial?.offer_id ?? params.offer ?? null} initialFormat={initial?.format ?? params.format ?? null} initial={initial} fromId={source ? params.from ?? null : null} signerDefault={signerDefault} draftScope={draftScope} />
    </>
  );
}
