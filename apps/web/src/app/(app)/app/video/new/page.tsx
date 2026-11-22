import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireWorkspace, canEdit } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, EmptyState } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { VideoForm, type VideoFormValues } from "@/components/video/video-form";
import { videoBriefOf } from "@engine/video/brief.ts";

export const metadata = { title: "YouTube script" };
export const dynamic = "force-dynamic";
/** Reference links are opened in a headless browser from the server action: a launch and a page load or two. */
export const maxDuration = 120;

/** The brief of the video a run was written from, to write another like it. */
async function briefFrom(generationId: string, workspaceId: string): Promise<VideoFormValues | null> {
  const supabase = await createClient();
  const { data: g } = await supabase.from("generations").select("offer_id").eq("id", generationId).eq("workspace_id", workspaceId).maybeSingle();
  if (!g) return null;
  const { data: o } = await supabase.from("offers").select("setup").eq("id", g.offer_id).maybeSingle();
  const v = videoBriefOf(o);
  if (!v) return null;
  return { topic: v.topic, takeaway: v.takeaway ?? "", audience: v.audience ?? "", speaker: v.speaker ?? "", channel: v.channel ?? "", length: v.length, video_type: v.video_type ?? "", cta: v.cta ?? "", notes: v.notes ?? "", urls: "" };
}

export default async function NewVideoPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const { role, workspace } = await requireWorkspace();
  if (!canEdit(role)) {
    return (
      <>
        <PageHeader title="YouTube script" />
        <EmptyState title="View-only access" description="Only owners and editors can write scripts in this workspace." action={<Button asChild variant="outline"><Link href="/app/generations">Back to copy</Link></Button>} />
      </>
    );
  }
  const initial = from && /^[0-9a-f-]{36}$/i.test(from) ? await briefFrom(from, workspace.id) : null;
  return (
    <div className="mx-auto max-w-3xl">
      <Link href="/app/generations" className="mb-3 inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink">
        <ArrowLeft className="h-3.5 w-3.5" /> All copy
      </Link>
      <PageHeader title="YouTube script" description="An organic video script, no offer needed. The app researches the topic (what viewers ask, what the videos already on it say, the facts with their sources), picks the title and the angle, and writes the script." />
      <VideoForm initial={initial} />
    </div>
  );
}
