"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Link2 } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { QUICK_MAX_URLS, quickAddressCount, quickAddressLabel, quickLooksLikeRequest, splitQuickInput, type QuickInput } from "@/lib/quick-offer";

const NO_SITES: readonly string[] = [];
/** The most "looks like a web address" lines shown under the box. */
const NEAR_SHOWN = 3;

/**
 * The one box an offer starts from: a link, a sentence or two, or both. Under it, quiet lines say what will be read
 * and what will not, so nothing is fetched that the user did not expect:
 *   the links that will be read
 *   a site he only named in a sentence ("an alternative to Fiverr.com"): left in his words and not read, with one
 *   press to have it read as well (onInclude)
 *   a word that looks like an address on an ending that is also a word ("greatsoap.shop"): how to have it read
 * The text typed here is kept in this browser until the offer is made (useQuickDraft below), the way the brief form
 * keeps unsaved typing: a reload, a crash or an app update never loses it.
 */
export function QuickOfferBox({
  value,
  onChange,
  include = NO_SITES,
  onInclude,
  disabled,
  invalid,
  problem,
  autoFocus,
  id = "quick-offer",
}: {
  value: string;
  onChange: (text: string) => void;
  /** sites named inside a sentence that the user asked to have read as well */
  include?: readonly string[];
  /** read a named site as well (true), or leave it unread again (false) */
  onInclude?: (url: string, read: boolean) => void;
  disabled?: boolean;
  invalid?: boolean;
  /** what is wrong with what the box holds, said right under it (the screen's own alert may be a long way down) */
  problem?: string | null;
  autoFocus?: boolean;
  id?: string;
}) {
  const input: QuickInput = useMemo(() => splitQuickInput(value, { include }), [value, include]);
  const found = useMemo(() => (input.urls.length >= QUICK_MAX_URLS ? quickAddressCount(value, { include }) : input.urls.length), [input, value, include]);
  const names = input.urls.map((u) => quickAddressLabel(u)).join(", ");
  const describedBy = problem ? `${id}-hint ${id}-problem` : `${id}-hint`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-sm font-semibold text-ink">
        What are you selling, and who is it for?
      </Label>
      <Textarea
        id={id}
        rows={4}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        placeholder={"Example: clipboard.example.com\nA booking page that answers the phone and takes the deposit, for dog groomers with one shop who miss calls with their hands in the tub."}
        className="min-h-28 text-[15px]"
      />
      {problem && (
        <p id={`${id}-problem`} className="text-sm text-bad">
          {problem}
        </p>
      )}
      <p id={`${id}-hint`} className="text-xs text-ink-muted">
        Paste a link, describe it in a sentence or two, or both. Your words win over anything on the page.
      </p>
      {input.urls.length > 0 && (
        <p className="flex items-start gap-1.5 text-xs text-ink-muted" aria-live="polite">
          <Link2 className="mt-0.5 size-3.5 shrink-0 text-ink-soft" />
          <span className="min-w-0 break-words">
            {found > input.urls.length ? `The first ${input.urls.length} of ${found} links will be read: ${names}` : `${input.urls.length} ${input.urls.length === 1 ? "link" : "links"} will be read: ${names}`}
          </span>
        </p>
      )}
      {input.mentioned.map((url) => {
        const asked = include.includes(url);
        return (
          <p key={url} className="text-xs text-ink-muted">
            <span className="break-words">{asked ? `${quickAddressLabel(url)} is read as well.` : `${quickAddressLabel(url)} is named in your words, so it is not read.`}</span>{" "}
            {onInclude && (
              <button type="button" disabled={disabled} onClick={() => onInclude(url, !asked)} className="rounded font-medium text-ink underline underline-offset-2 hover:text-brand-strong disabled:opacity-60">
                {asked ? "Do not read it" : "Read it too"}
              </button>
            )}
          </p>
        );
      })}
      {input.near.slice(0, NEAR_SHOWN).map((word) => (
        <p key={word} className="break-words text-xs text-ink-muted">
          {word} looks like a web address. Put https:// in front to have it read.
        </p>
      ))}
      {quickLooksLikeRequest(input.description) && <p className="text-xs text-ink-muted">Say what it is and who buys it. The kind of piece is picked separately.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- the draft kept in this browser

const DRAFT_TTL_MS = 24 * 60 * 60_000;
const DRAFT_PREFIX = "quick-offer-draft:";
const storageKey = (key: string) => `${DRAFT_PREFIX}${key}`;

/**
 * The key a draft is kept under: whose it is, then what it is. A browser is shared (two accounts, or one person in
 * two clients' workspaces), so a draft is only ever put back for the account and the workspace it was typed in.
 */
export function quickDraftKey(scope: string | null | undefined, name: string): string {
  return `${scope?.trim() || "local"}:${name}`;
}

interface StoredDraft<T> {
  value: T;
  at: number;
  /** left behind when a piece was written from a saved offer: put back quietly, behind "Something new" */
  aside?: boolean;
}

function readDraft<T>(key: string): StoredDraft<T> | null {
  try {
    const raw = window.localStorage.getItem(storageKey(key));
    if (!raw) return null;
    const d = JSON.parse(raw) as Partial<StoredDraft<T>> | null;
    // a day-old draft is no longer what the user was in the middle of; it is dropped
    if (!d || typeof d !== "object" || typeof d.at !== "number" || !d.at || Date.now() - d.at > DRAFT_TTL_MS || d.value == null) {
      window.localStorage.removeItem(storageKey(key));
      return null;
    }
    return { value: d.value, at: d.at, aside: d.aside === true };
  } catch {
    return null;
  }
}

function writeDraft<T>(key: string, value: T | null, at: number = Date.now(), aside = false) {
  try {
    if (value != null) window.localStorage.setItem(storageKey(key), JSON.stringify(aside ? { value, at, aside } : { value, at }));
    else window.localStorage.removeItem(storageKey(key));
  } catch {
    // storage off (a private window) or full: the form still works, only the safety copy is lost
  }
}

/**
 * Removes every draft of this kind that is past its day, whoever typed it. A draft is only read back by its own
 * account and workspace, so one left by another account would otherwise never meet the check that drops it.
 */
function sweepDrafts() {
  try {
    const stale: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      let at = 0;
      try {
        const d = JSON.parse(window.localStorage.getItem(k) ?? "null") as { at?: unknown } | null;
        at = d && typeof d.at === "number" ? d.at : 0;
      } catch {
        at = 0;
      }
      if (!at || Date.now() - at > DRAFT_TTL_MS) stale.push(k);
    }
    for (const k of stale) window.localStorage.removeItem(k);
  } catch {
    // storage off: nothing is kept, so nothing needs removing
  }
}

/**
 * Keeps what the box (and whatever the form wants kept with it) holds in this browser for a day.
 *   key        quickDraftKey(scope, name): the account and workspace it belongs to, then which draft it is
 *   value      what to keep now; null when there is nothing worth keeping, which removes the stored copy
 *   onRestore  called once, after mount, with what was kept, when there is something. aside says it was put aside
 *              (setAside below): it comes back without a notice, for the caller to show out of the way
 *   notice     what to say when it was put back, with a way to discard it; false to say nothing (the fields are not
 *              on screen)
 *   onDiscard  the user pressed Discard on that notice
 * The stored value is whatever an older version of the app wrote: the caller checks its shape before using it.
 * The day runs from the last change the user made: a draft that is only looked at keeps its age, so it cannot
 * outlive its day by being visited.
 *
 * Returns forget, resume and setAside. forget() removes the stored copy at once and keeps nothing more: what the
 * form holds has been handed on (the offer is made, the page is on its way elsewhere), and a render still on its
 * way with the old values must not put the copy back. resume() is called when the user changes something.
 * setAside() marks the stored copy, at once, as left behind: the user wrote from something else while it sat here.
 */
export function useQuickDraft<T>(
  key: string,
  value: T | null,
  { onRestore, onDiscard, notice = "What you typed before was put back." }: { onRestore: (saved: unknown, info: { aside: boolean }) => void; onDiscard: () => void; notice?: string | false },
): { forget: () => void; resume: () => void; setAside: () => void } {
  const [live, setLive] = useState(false);
  const started = useRef(false);
  const handedOn = useRef(false);
  /** the time the restored copy was written, kept until the user changes something */
  const restoredAt = useRef<number | null>(null);
  const aside = useRef(false);
  useEffect(() => {
    // once per page load, however many times the effect runs
    if (started.current) return;
    started.current = true;
    sweepDrafts();
    const saved = readDraft<unknown>(key);
    if (saved != null) {
      restoredAt.current = saved.at;
      aside.current = !!saved.aside;
      onRestore(saved.value, { aside: !!saved.aside });
      if (notice && !saved.aside) {
        toast.info(notice, {
          duration: 10_000,
          action: {
            label: "Discard",
            onClick: () => {
              writeDraft(key, null);
              onDiscard();
            },
          },
        });
      }
    }
    setLive(true);
    // restore once; the handlers are read as they were on that first render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const json = value == null ? null : JSON.stringify(value);
  useEffect(() => {
    // not before the restore has had its turn: the first render's empty form must not wipe the stored copy
    if (!live || handedOn.current) return;
    writeDraft(key, json == null ? null : (JSON.parse(json) as T), restoredAt.current ?? Date.now(), aside.current);
  }, [live, key, json]);
  const forget = useCallback(() => {
    handedOn.current = true;
    writeDraft(key, null);
  }, [key]);
  const resume = useCallback(() => {
    handedOn.current = false;
    restoredAt.current = null;
    aside.current = false;
  }, []);
  const setAside = useCallback(() => {
    aside.current = true;
    // at once, not on the next render: the page is on its way elsewhere and that render may never come
    const kept = readDraft<unknown>(key);
    if (kept) writeDraft(key, kept.value, kept.at, true);
  }, [key]);
  return useMemo(() => ({ forget, resume, setAside }), [forget, resume, setAside]);
}
