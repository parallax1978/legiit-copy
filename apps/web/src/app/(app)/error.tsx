"use client";
import { useEffect } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * A page that throws shows this instead of a blank screen. The usual cause is an app update landing while the page
 * was open; a reload loads the new version, and the brief form restores any unsaved typing from this browser.
 */
export default function AppError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div className="mx-auto max-w-lg py-24 text-center">
      <h1 className="text-xl font-semibold text-ink">This page needs a reload</h1>
      <p className="mt-2 text-sm text-ink-muted">Usually the app was updated while the page was open. Reload to get the new version. Unsaved brief edits are kept in this browser and come back.</p>
      <Button className="mt-6 rounded-full" onClick={() => window.location.reload()}>
        <RefreshCw className="size-4" /> Reload
      </Button>
    </div>
  );
}
