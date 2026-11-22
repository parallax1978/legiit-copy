"use client";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Loader2, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { startVideo, type VideoInput } from "@/lib/actions/video";
import { LENGTH_LABEL, VIDEO_LENGTHS, VIDEO_TYPE_LABEL, VIDEO_TYPES, type VideoLength } from "@engine/video/brief.ts";

export interface VideoFormValues {
  topic: string;
  takeaway: string;
  audience: string;
  speaker: string;
  channel: string;
  length: VideoLength;
  video_type: string;
  cta: string;
  notes: string;
  /** reference links, one per line */
  urls: string;
}

const EMPTY: VideoFormValues = { topic: "", takeaway: "", audience: "", speaker: "", channel: "", length: "8_12", video_type: "", cta: "", notes: "", urls: "" };

export function VideoForm({ initial }: { initial?: VideoFormValues | null }) {
  const [v, setV] = useState<VideoFormValues>(initial ?? EMPTY);
  const [pending, start] = useTransition();
  const set = <K extends keyof VideoFormValues>(k: K, value: VideoFormValues[K]) => setV((x) => ({ ...x, [k]: value }));
  const urls = v.urls.split(/\s+/).map((u) => u.trim()).filter(Boolean);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      const r = await startVideo({ ...v, video_type: (v.video_type === "engine" ? "" : v.video_type) as VideoInput["video_type"], urls });
      if (r && !r.ok) toast.error(r.error);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-5 rounded-xl border border-line bg-surface p-5">
      <div className="space-y-2">
        <Label htmlFor="topic">What is the video about?</Label>
        <Input id="topic" value={v.topic} onChange={(e) => set("topic", e.target.value)} placeholder="How to get a local business into Google's map pack" required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="takeaway">What should the viewer walk away with? (optional)</Label>
        <Input id="takeaway" value={v.takeaway} onChange={(e) => set("takeaway", e.target.value)} placeholder="The three fixes that move a listing into the top three" />
      </div>
      <div className="space-y-2">
        <Label htmlFor="audience">Who is it for? (optional)</Label>
        <Input id="audience" value={v.audience} onChange={(e) => set("audience", e.target.value)} placeholder="Owners of one local shop who do their own marketing" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label>Length</Label>
          <Select value={v.length} onValueChange={(x) => set("length", x as VideoLength)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              {VIDEO_LENGTHS.map((l) => <SelectItem key={l} value={l}>{LENGTH_LABEL[l].charAt(0).toUpperCase() + LENGTH_LABEL[l].slice(1)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Kind of video</Label>
          <Select value={v.video_type || "engine"} onValueChange={(x) => set("video_type", x === "engine" ? "" : x)}>
            <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="engine">Let the research decide</SelectItem>
              {VIDEO_TYPES.map((t) => <SelectItem key={t} value={t}>{VIDEO_TYPE_LABEL[t].charAt(0).toUpperCase() + VIDEO_TYPE_LABEL[t].slice(1)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="speaker">Who is on camera? (optional)</Label>
          <Input id="speaker" value={v.speaker} onChange={(e) => set("speaker", e.target.value)} placeholder="Chris Walker, founder of Legiit" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="channel">The channel (optional)</Label>
          <Input id="channel" value={v.channel} onChange={(e) => set("channel", e.target.value)} placeholder="Local SEO for small business owners" />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="cta">What should the viewer do at the end? (optional)</Label>
        <Input id="cta" value={v.cta} onChange={(e) => set("cta", e.target.value)} placeholder="Grab the free checklist in the description. Leave blank for none." />
        <p className="text-xs text-ink-muted">One ask, after the payoff. Blank: the video ends on the payoff and points to your next video.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="notes">Your notes (optional)</Label>
        <Textarea id="notes" rows={4} value={v.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Points you want made, a story of your own, something to avoid. The script uses them as your own word." />
      </div>
      <div className="space-y-2">
        <Label htmlFor="urls">Reference links (optional, up to 5, one per line)</Label>
        <Textarea id="urls" rows={2} value={v.urls} onChange={(e) => set("urls", e.target.value)} placeholder="https://example.com/a-page-with-facts-you-want-used" className="font-mono text-xs" />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-ink-muted">Research, the angle and the script take about 10 to 15 minutes. You can leave the page.</p>
        <Button type="submit" disabled={pending || v.topic.trim().length < 3 || urls.length > 5} className="rounded-full shadow-glow">
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />} {pending ? (urls.length ? "Reading your links" : "Starting") : "Write the script"}
        </Button>
      </div>
    </form>
  );
}
