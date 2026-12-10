"use client";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ArrowLeft, Check, Loader2, Lock, Plus, RefreshCw, SlidersHorizontal, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatCardsByFamily, itemCountLabel, SEQUENCE_TYPES, LENGTH_OPTIONS, MANNER_OPTIONS, defaultMannerName, isFormatId, isMannerId, skipsOfferByDefault, type FormatCard, type FormatId } from "@/lib/formats";
import { AWARENESS_OPTIONS, awarenessFromPurpose, isAwareness } from "@/lib/awareness";
import { type OfferOption, type GenerationInputValues } from "@/lib/data/generations";
import type { CreateGenerationInput } from "@/lib/actions/generations";
import { createGeneration } from "@/lib/actions/generations";
import { addOfferSources } from "@/lib/actions/offers";
import { asksForTheBox } from "@/lib/source-read";
import { didNotGoThrough, isNavigationSignal, isStaleAppError, staleAppMessage } from "@/lib/navigation-signal";
import { QuickOfferFields, useQuickOffer } from "@/components/offers/quick-offer-fields";
import { quickDraftKey, useQuickDraft } from "@/components/offers/quick-offer-box";

interface Props {
  offers: OfferOption[];
  voiceProfiles: { id: string; name: string; offer_id: string | null }[];
  initialOfferId: string | null;
  initialFormat: string | null;
  /** Settings of a previous piece to start from (Write another). */
  initial?: GenerationInputValues | null;
  /** The piece those settings come from: what is changed on top of them is kept under its name, apart from any other visit's. */
  fromId?: string | null;
  /** The name "Signed by" starts with when the user describes something new. */
  signerDefault?: string;
  /** The account and workspace the copies kept in this browser belong to. */
  draftScope?: string | null;
}

/**
 * What is set on this screen besides the offer, kept in this browser the way the box is: the kind of piece and the
 * options. Only what differs from how the page opened is kept, so a screen nobody touched keeps nothing.
 */
interface KeptOptions {
  format?: string;
  purpose?: string;
  cta?: string;
  deadline?: string;
  instructions?: string;
  control_text?: string;
  length?: string;
  manner?: string;
  awareness?: string;
  sequence_type?: string;
  voice?: string;
  skip?: boolean;
}

/** Saying what is sold and picking the piece is enough to write; every option has a default and sits behind the second step. */
const STEPS = ["The offer and the piece", "Options (optional)"];

/** What the button says while "Write it" works through its steps for something new. */
type Phase = "idle" | "saving" | "uploading" | "reading" | "starting";

const NOTHING_TO_SELL = "Paste a link or say what you are selling.";
/** The id of the box (QuickOfferBox's own default), so a missing answer can put the cursor in it. */
const BOX_ID = "quick-offer";

export function NewGenerationWizard({ offers, voiceProfiles, initialOfferId, initialFormat, initial = null, fromId = null, signerDefault = "", draftScope = null }: Props) {
  const linkedOffer = initialOfferId && offers.some((o) => o.id === initialOfferId) ? initialOfferId : null;
  /** The pick and the options as the page opened them: the defaults, or the previous piece's on Write another. */
  const [opened] = useState(() => ({
    format: initialFormat && isFormatId(initialFormat) ? initialFormat : null,
    purpose: initial?.purpose ?? "",
    awareness: initial?.awareness && isAwareness(initial.awareness) ? initial.awareness : "engine",
    awarenessSet: !!initial?.awareness,
    length: initial?.length ?? ("standard" as const),
    cta: initial?.cta ?? "",
    deadline: initial?.deadline ?? "",
    instructions: initial?.instructions ?? "",
    sequenceType: initial?.sequence_type || "launch",
    voice: initial?.voice_profile_id ?? "none",
    controlText: initial?.control_text ?? "",
    manner: initial?.manner && isMannerId(initial.manner) ? initial.manner : "engine",
    skip: initial ? !!initial.skip_offer : null,
  }));
  // Write another opens on the options, with the previous piece's offer and kind already chosen. When either is no
  // longer there to choose (the offer was archived), it opens on the first step instead, settings kept.
  const [step, setStep] = useState(initial && linkedOffer && opened.format ? 1 : 0);
  const [offerId, setOfferId] = useState<string | null>(linkedOffer ?? (offers.length === 1 ? offers[0].id : null));
  // with no offer saved there is nothing to pick: the box is the whole first question
  const [mode, setMode] = useState<"existing" | "new">(offers.length === 0 ? "new" : "existing");
  const [boxRevealed, setBoxRevealed] = useState(false);
  /** offers made on this screen, shown as cards before the page has loaded them itself */
  const [made, setMade] = useState<OfferOption[]>([]);
  const [format, setFormat] = useState<FormatId | null>(opened.format);
  const [purpose, setPurpose] = useState(opened.purpose);
  const [awareness, setAwareness] = useState<string>(opened.awareness);
  const [awarenessTouched, setAwarenessTouched] = useState(opened.awarenessSet);
  const awarenessShown = awarenessTouched ? awareness : awarenessFromPurpose(purpose) ?? "engine";
  const [length, setLength] = useState<"shorter" | "standard" | "longer">(opened.length);
  const [cta, setCta] = useState(opened.cta);
  const [deadline, setDeadline] = useState(opened.deadline);
  const [instructions, setInstructions] = useState(opened.instructions);
  const [sequenceType, setSequenceType] = useState(opened.sequenceType);
  const [voiceProfileId, setVoiceProfileId] = useState<string>(opened.voice);
  const [controlText, setControlText] = useState(opened.controlText);
  const [manner, setManner] = useState<string>(opened.manner);
  // offer construction follows the format's default (cold email and the like use the offer as written) until the user ticks the box
  const [skipChoice, setSkipChoice] = useState<boolean | null>(opened.skip);
  const [problem, setProblem] = useState<string | null>(null);
  /** the problem is about what the box holds: it is said under the box as well, which is where the cursor goes */
  const [problemAtBox, setProblemAtBox] = useState(false);
  /** the problem is an app update under the open page: only a reload gets past it */
  const [reload, setReload] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [pending, start] = useTransition();
  const wantsBoxFocus = useRef(false);

  // A link to one offer, or to a previous piece's settings, says what the user came for: text left in the box from
  // an earlier visit comes back quietly and waits behind "Something new". So does text he left there when he wrote
  // from a saved offer instead. Otherwise it comes back in front of him.
  const cameForAnOffer = !!linkedOffer || !!initial;
  const quick = useQuickOffer({
    scope: draftScope,
    signerDefault,
    restoreQuietly: cameForAnOffer,
    onRestored: ({ aside }) => {
      if (!cameForAnOffer && !aside) setMode("new");
    },
  });

  const groups = useMemo(() => formatCardsByFamily(), []);

  function resetOptions() {
    setFormat(opened.format);
    setPurpose(opened.purpose);
    setAwareness(opened.awareness);
    setAwarenessTouched(opened.awarenessSet);
    setLength(opened.length);
    setCta(opened.cta);
    setDeadline(opened.deadline);
    setInstructions(opened.instructions);
    setSequenceType(opened.sequenceType);
    setVoiceProfileId(opened.voice);
    setControlText(opened.controlText);
    setManner(opened.manner);
    setSkipChoice(opened.skip);
  }

  // The pick and the options are kept in this browser too: an app update forces a reload, and what was set on the
  // second step would be gone with it. They go when the piece starts, not before: if the last step fails and the
  // page is reloaded, they are still here.
  const changed: KeptOptions = {};
  if (format && format !== opened.format) changed.format = format;
  if (purpose !== opened.purpose) changed.purpose = purpose;
  if (cta !== opened.cta) changed.cta = cta;
  if (deadline !== opened.deadline) changed.deadline = deadline;
  if (instructions !== opened.instructions) changed.instructions = instructions;
  if (controlText !== opened.controlText) changed.control_text = controlText;
  if (length !== opened.length) changed.length = length;
  if (manner !== opened.manner) changed.manner = manner;
  if (awarenessTouched && (!opened.awarenessSet || awareness !== opened.awareness)) changed.awareness = awareness;
  if (sequenceType !== opened.sequenceType) changed.sequence_type = sequenceType;
  if (voiceProfileId !== opened.voice) changed.voice = voiceProfileId;
  if (skipChoice !== null && skipChoice !== opened.skip) changed.skip = skipChoice;
  // A visit that came for one piece's settings (Write another) or for one offer (its Write copy button) keeps a
  // copy of its own: the reload brings back what was set on that visit, and what was set for something else never
  // rides along on it.
  const optionsName = initial ? `options:${fromId ?? "previous"}` : linkedOffer ? `options:offer:${linkedOffer}` : "options";
  const optionsDraft = useQuickDraft<KeptOptions>(quickDraftKey(draftScope, optionsName), Object.keys(changed).length > 0 ? changed : null, {
    notice: false,
    onRestore: (saved) => {
      const d = saved && typeof saved === "object" && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {};
      const text = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : null);
      // What comes back on the second step is not on screen. It is said out loud below, with a way to discard it,
      // so yesterday's deadline never rides along on a new piece unseen.
      let unseen = 0;
      const put = (k: string, set: (v: string) => void, ok: (v: string) => boolean = () => true) => {
        const v = text(k);
        if (v == null || !ok(v)) return;
        set(v);
        unseen++;
      };
      // A kind of piece named in the page's own address wins over a kept pick. On Write another the kept copy is
      // that same piece's, so its pick comes back with the rest.
      const kind = text("format");
      if (kind && isFormatId(kind) && (opened.format === null || !!fromId) && groups.some((g) => g.formats.some((f) => f.id === kind && f.available))) setFormat(kind);
      put("purpose", setPurpose);
      put("cta", setCta);
      put("deadline", setDeadline);
      put("instructions", setInstructions);
      put("control_text", setControlText);
      put("length", (v) => setLength(v as "shorter" | "standard" | "longer"), (v) => LENGTH_OPTIONS.some((l) => l.id === v));
      put("manner", setManner, (v) => v === "engine" || isMannerId(v));
      put(
        "awareness",
        (v) => {
          setAwareness(v);
          setAwarenessTouched(true);
        },
        (v) => AWARENESS_OPTIONS.some((a) => a.id === v),
      );
      put("sequence_type", setSequenceType, (v) => SEQUENCE_TYPES.some((s) => s.id === v));
      // a voice that is still there, and not one saved for another offer
      put("voice", setVoiceProfileId, (v) => v === "none" || voiceProfiles.some((p) => p.id === v && (!p.offer_id || p.offer_id === linkedOffer)));
      if (typeof d.skip === "boolean") setSkipChoice(d.skip);
      if (unseen > 0) toast.info("The options you set before were put back.", { duration: 10_000, action: { label: "Discard", onClick: resetOptions } });
    },
    onDiscard: resetOptions,
  });
  /** A pick or an option the user sets: it is kept again, and its day runs from now. */
  const set = <V,>(setter: (v: V) => void) => (v: V) => {
    optionsDraft.resume();
    setter(v);
  };
  /** How many options are set on the second step, said beside its button so none goes out unseen. */
  const optionsSet =
    [purpose, cta, deadline, instructions, controlText].filter((v) => v.trim()).length +
    (length !== "standard" ? 1 : 0) +
    (manner !== "engine" ? 1 : 0) +
    (awarenessTouched && awareness !== "engine" ? 1 : 0) +
    (voiceProfileId !== "none" ? 1 : 0) +
    (format === "email_sequence" && sequenceType !== "launch" ? 1 : 0);

  // every offer there is to pick: the ones made on this screen first, then the page's own
  const allCards = useMemo(() => [...made.filter((m) => !offers.some((o) => o.id === m.id)), ...offers], [made, offers]);
  // with nothing to pick, the box is the whole first question, whatever was chosen before
  const shownMode: "existing" | "new" = allCards.length === 0 ? "new" : mode;
  // While the box is the way in, the offer a failed try made (or may have made: its answer never arrived) is the one
  // being filled in, so it is not offered as a card beside it. It is never hidden from the visit that came for it,
  // nor once it has been built on its own page (its status has moved on from draft): an offer that can be written
  // from can always be picked.
  const fillingIn = shownMode === "new" ? quick.made?.offerId ?? null : null;
  const maybeFillingIn = shownMode === "new" ? quick.askedOfferId : null;
  const offerCards = useMemo(() => allCards.filter((o) => (o.id !== fillingIn && o.id !== maybeFillingIn) || o.id === linkedOffer || o.status !== "draft"), [allCards, fillingIn, maybeFillingIn, linkedOffer]);
  const offer = shownMode === "existing" ? offerCards.find((o) => o.id === offerId) ?? null : null;
  const card: FormatCard | null = useMemo(() => (format ? groups.flatMap((g) => g.formats).find((f) => f.id === format) ?? null : null), [format, groups]);
  const voices = voiceProfiles.filter((v) => !v.offer_id || (shownMode === "existing" && v.offer_id === offerId));

  const skipOffer = skipChoice ?? skipsOfferByDefault(format);
  const busy = pending || phase !== "idle";
  const hasSubject = shownMode === "new" || !!offer;
  const canNext = hasSubject && !!card?.available;
  const linkCount = quick.input.urls.length;
  const buttonLabel =
    phase === "saving" ? "Saving your offer" : phase === "uploading" ? "Uploading documents" : phase === "reading" ? (linkCount > 1 ? "Reading the pages" : linkCount === 1 ? "Reading the page" : "Reading your words") : phase === "starting" ? "Starting the piece" : "Write it";

  // The cursor goes to the box once it can take it: while the button is still at work the box is switched off, and
  // a cursor put there then would land nowhere.
  useEffect(() => {
    if (!wantsBoxFocus.current || busy || step !== 0 || shownMode !== "new") return;
    wantsBoxFocus.current = false;
    document.getElementById(BOX_ID)?.focus();
  });

  function inputFor(targetOfferId: string, targetFormat: FormatId): CreateGenerationInput {
    return {
      offer_id: targetOfferId,
      format: targetFormat,
      purpose,
      length,
      cta,
      deadline,
      instructions,
      sequence_type: targetFormat === "email_sequence" ? sequenceType : "",
      control_text: controlText,
      manner: manner === "engine" ? "" : isMannerId(manner) ? manner : "",
      awareness: isAwareness(awarenessShown) ? awarenessShown : "",
      skip_offer: skipOffer,
      voice_profile_id: voiceProfileId === "none" ? null : voiceProfileId,
    };
  }

  /**
   * A problem with what the first step asks: said beside the button, with that step on screen. atBox: it is about
   * what the box holds, so it is said under the box too and the cursor goes there (the box is at the top of a long
   * screen, the button at the bottom).
   */
  function stop(message: string, atBox = false) {
    setStep(0);
    setProblem(message);
    setProblemAtBox(atBox);
    setReload(false);
    setPhase("idle");
    wantsBoxFocus.current = atBox;
  }

  /** The work behind the button ended in a problem that is not the first step's: said where the user is. */
  function fail(message: string, needsReload = false) {
    setProblem(message);
    setProblemAtBox(false);
    setReload(needsReload);
    setPhase("idle");
  }

  const submit = () => {
    setProblem(null);
    setProblemAtBox(false);
    setReload(false);
    if (shownMode === "existing" && !offer) return stop("Pick an offer, or choose Something new.");
    if (shownMode === "new" && !quick.ready) return stop(NOTHING_TO_SELL, true);
    if (!format || !card) return stop("Pick what you want written.");
    if (!card.available) return stop("That kind of piece is not ready yet. Pick another.");
    if (shownMode === "new" && quick.hasInvalidFiles) {
      quick.setMoreOpen(true);
      return stop("Remove the documents that cannot be uploaded first.");
    }
    const existingId = shownMode === "existing" ? offer?.id ?? null : null;
    // What the box's kept copy is to a piece written from a saved offer, read now, while the form is as he left it.
    // The box still holds exactly what made that very offer: it has been handed on, and goes when the piece starts.
    // It holds anything else: it is his, so it is kept, and comes back out of the way instead of in front.
    const boxMadeThisOffer = !!existingId && existingId === quick.made?.offerId && quick.unchangedSinceSent;
    const boxLeftBehind = !!existingId && !boxMadeThisOffer && (!!quick.text.trim() || !!quick.made || !!quick.askedOfferId);
    const pieceStarted = () => {
      optionsDraft.forget();
      if (boxMadeThisOffer) quick.forgetDraft();
      else if (boxLeftBehind) quick.setAside();
    };
    // The first step is named here, before the work starts: an update made inside the transition below, ahead of its
    // first await, is held back until the whole of it has finished, and the button would say nothing meanwhile.
    setPhase(existingId ? "starting" : "saving");
    start(async () => {
      // Documents picked on this screen are lost by a reload until the offer holds them: a message that advises a
      // reload says so, and stops saying so once they have been handed on.
      let documentsHeld = quick.files.length > 0;
      try {
        let targetId = existingId;
        if (!targetId) {
          // 1. the offer, once: a retry fills in the one the first try made. 2. the documents, once each.
          const prepared = await quick.prepare(() => setPhase("uploading"));
          // the offer or a document could not be saved: both are asked on the first step
          if (!prepared.ok) return stop(prepared.error);
          // 3. the sources, once: the links, his own words, the documents. Read here, and the brief starts building.
          setPhase("reading");
          const added = await addOfferSources({ offerId: prepared.offerId, urls: prepared.urls, text: prepared.text, replaces: prepared.replaces, files: prepared.files, once: true });
          // what could not be read is fixed in the box ("paste its text into the box"): the box comes back on screen
          if (!added.ok) return stop(added.error, asksForTheBox(added.error));
          if (added.data.note) toast.info(added.data.note, { duration: 12_000 });
          // From here it is a saved offer like any other: selected, the box empty, its kept copy gone. If the last
          // step fails, pressing Write it again starts the piece and adds nothing twice.
          setMade((list) => [{ id: prepared.offerId, name: prepared.name || "Your offer", status: "extracting", hasResearch: false, hasApprovedOffer: false }, ...list.filter((o) => o.id !== prepared.offerId)]);
          setOfferId(prepared.offerId);
          setMode("existing");
          quick.reset();
          documentsHeld = false;
          targetId = prepared.offerId;
        }
        // 4. the piece. On success the action redirects to it and never answers.
        setPhase("starting");
        const res = await createGeneration(inputFor(targetId, format));
        if (res && !res.ok) return fail(res.error);
        // no answer: the browser is on its way to the piece
        pieceStarted();
      } catch (e) {
        // the redirect to the piece arrives here as a thrown error: it is thrown on untouched (lib/navigation-signal.ts)
        if (isNavigationSignal(e)) {
          pieceStarted();
          throw e;
        }
        if (isStaleAppError(e)) fail(staleAppMessage(documentsHeld), true);
        else fail(didNotGoThrough("Write it", documentsHeld));
      }
    });
  };

  return (
    <div className="space-y-6">
      <ol className="flex flex-wrap items-center gap-2 text-sm">
        {STEPS.map((label, i) => (
          <li key={label} className="flex items-center gap-2">
            <span className={cn("flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold", i < step ? "bg-good text-white" : i === step ? "bg-brand text-white" : "bg-surface-sunken text-ink-muted")}>{i < step ? <Check className="h-3.5 w-3.5" /> : i + 1}</span>
            <span className={cn(i === step ? "font-medium text-ink" : "text-ink-muted")}>{label}</span>
            {i < STEPS.length - 1 && <span className="mx-1 hidden h-px w-8 bg-line sm:block" />}
          </li>
        ))}
      </ol>

      {step === 0 && (
        <div className="space-y-6">
          <section className="rounded-card border border-line bg-surface p-5 shadow-card">
            {/* with no offer to pick, the box's own label is the question: it is not asked twice in a row */}
            {offerCards.length > 0 && (
              <>
                <h2 className="text-sm font-semibold text-ink">What are you selling?</h2>
                <p className="mb-3 mt-1 text-xs text-ink-muted">Pick an offer you saved before, or start from something new.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {offerCards.map((o) => {
                    const picked = shownMode === "existing" && offerId === o.id;
                    return (
                      <button
                        key={o.id}
                        type="button"
                        disabled={busy}
                        aria-pressed={picked}
                        onClick={() => {
                          setMode("existing");
                          setOfferId(o.id);
                          setProblem(null);
                        }}
                        className={cn("rounded-lg border p-3 text-left transition-colors", picked ? "border-brand bg-brand-faint" : "border-line hover:border-line-strong hover:bg-surface-alt")}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-ink">{o.name}</span>
                          {picked && <Check className="h-4 w-4 shrink-0 text-brand-strong" />}
                        </div>
                        {/* said only when true: what is still to come is no fault of the offer, and is not listed as one */}
                        {(o.hasResearch || o.hasApprovedOffer) && (
                          <div className="mt-1 flex flex-wrap gap-1.5 text-[11px]">
                            {o.hasResearch && <span className="rounded-full bg-good-soft px-1.5 py-0.5 text-good">Researched</span>}
                            {o.hasApprovedOffer && <span className="rounded-full bg-good-soft px-1.5 py-0.5 text-good">Approved version</span>}
                          </div>
                        )}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={shownMode === "new"}
                    onClick={() => {
                      setMode("new");
                      setBoxRevealed(true);
                      setProblem(null);
                    }}
                    className={cn("rounded-lg border border-dashed p-3 text-left transition-colors", shownMode === "new" ? "border-brand bg-brand-faint" : "border-line-strong hover:border-brand hover:bg-surface-alt")}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                        <Plus className="h-4 w-4 text-brand-strong" /> Something new
                      </span>
                      {shownMode === "new" && <Check className="h-4 w-4 shrink-0 text-brand-strong" />}
                    </div>
                    <p className="mt-1 text-[11px] text-ink-muted">{shownMode !== "new" && quick.text.trim() ? "What you typed is kept here." : "Paste a link or describe it. It is saved as an offer, so next time it is one click."}</p>
                  </button>
                </div>
              </>
            )}
            {shownMode === "new" && (
              <div className={cn(offerCards.length > 0 && "mt-5 border-t border-line pt-5")}>
                <QuickOfferFields quick={quick} disabled={busy} withName={quick.nameKept} invalid={problem === NOTHING_TO_SELL} problem={problemAtBox ? problem : null} autoFocus={boxRevealed || offers.length === 0} />
              </div>
            )}
          </section>

          <section className="space-y-5">
            <div>
              <h2 className="text-sm font-semibold text-ink">What do you want written?</h2>
              <p className="mt-1 text-xs text-ink-muted">Pick one. Each kind of piece has its own length and structure.</p>
            </div>
            {groups.map((g) => (
              <div key={g.family}>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-muted">{g.label}</h3>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {g.formats.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      disabled={!f.available || busy}
                      onClick={() => {
                        set(setFormat)(f.id);
                        setProblem(null);
                      }}
                      className={cn(
                        "flex h-full flex-col rounded-lg border p-3 text-left transition-colors",
                        !f.available && "cursor-not-allowed opacity-60",
                        format === f.id ? "border-brand bg-brand-faint" : "border-line bg-surface hover:border-line-strong hover:bg-surface-alt",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-medium text-ink">{f.name}</span>
                        {f.available ? format === f.id && <Check className="h-4 w-4 shrink-0 text-brand-strong" /> : <span className="shrink-0 rounded-full bg-surface-sunken px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">Coming soon</span>}
                      </div>
                      <p className="mt-1 flex-1 text-xs text-ink-muted">{f.description}</p>
                      {f.length_band_words && (
                        <p className="mt-2 text-[11px] text-ink-soft">
                          {f.length_band_words[0].toLocaleString()} to {f.length_band_words[1].toLocaleString()} words
                          {f.multi_item ? ` · ${itemCountLabel(f.multi_item)}` : ""}
                        </p>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
          {card && hasSubject && (
            <label className={cn("flex items-start gap-3 rounded-lg border border-line bg-surface p-3", offer?.hasApprovedOffer && "opacity-60")}>
              <Checkbox checked={skipOffer || !!offer?.hasApprovedOffer} disabled={!!offer?.hasApprovedOffer || busy} onCheckedChange={(v) => set(setSkipChoice)(v === true)} className="mt-0.5" />
              <span className="text-sm">
                <span className="font-medium text-ink">Use the offer as written</span>
                <span className="block text-xs text-ink-muted">
                  {offer?.hasApprovedOffer
                    ? "This offer already has an approved version, and it will be used."
                    : skipOffer
                      ? "The copy states your offer as it stands and goes straight to the draft."
                      : "Tick to go straight to the draft. Left unticked, a guarantee, a deadline and bonuses are proposed first, and the piece waits for your approval before it is drafted."}
                </span>
              </span>
            </label>
          )}
        </div>
      )}

      {step === 1 && card && (
        <div className="grid gap-5 lg:grid-cols-[2fr_1fr]">
          <section className="space-y-5 rounded-card border border-line bg-surface p-5 shadow-card">
            <p className="text-sm text-ink-muted">All optional. Anything left blank comes from the offer&apos;s brief and research.</p>
            <div className="space-y-2">
              <Label htmlFor="purpose">Purpose</Label>
              <Textarea
                id="purpose"
                value={purpose}
                onChange={(e) => set(setPurpose)(e.target.value)}
                rows={3}
                placeholder={
                  format === "cold_email"
                    ? "Who it is going to, and one thing you know about them. Example: first email to dog groomers with one shop who still take bookings by phone."
                    : "What this piece has to do, for whom, where it runs. Example: launch email to the warm list, three days before cart close."
                }
              />
              <p className="text-xs text-ink-muted">
                {format === "cold_email"
                  ? "Plain words. Say who it is going to and one thing you know about them: the first line is written about them, from what you say here."
                  : "Plain words. The engine turns this into a job for each section, and the copy chief keeps what you ask it to stress."}
              </p>
            </div>
            <div className="space-y-2">
              <Label>Who lands on it</Label>
              <Select value={awarenessShown} onValueChange={(v) => { optionsDraft.resume(); setAwareness(v); setAwarenessTouched(true); }}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {AWARENESS_OPTIONS.map((a) => (
                    <SelectItem key={a.id} value={a.id}>{a.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-ink-muted">{AWARENESS_OPTIONS.find((a) => a.id === awarenessShown)?.hint}{!awarenessTouched && awarenessFromPurpose(purpose) ? " Set from the purpose; change it if that is wrong." : ""}</p>
            </div>
            {format === "email_sequence" && (
              <div className="space-y-2">
                <Label>Sequence type</Label>
                <Select value={sequenceType} onValueChange={set(setSequenceType)}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {SEQUENCE_TYPES.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        <span className="font-medium">{s.label}</span> <span className="text-ink-muted">· {s.description}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="cta">Call to action</Label>
                <Input id="cta" value={cta} onChange={(e) => set(setCta)(e.target.value)} placeholder="Start the 14-day trial" />
                <p className="text-xs text-ink-muted">The literal action and where it leads.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="deadline">Deadline</Label>
                <Input id="deadline" value={deadline} onChange={(e) => set(setDeadline)(e.target.value)} placeholder="Friday 11:59pm ET, price rises after" />
                <p className="text-xs text-ink-muted">Only a real one, with its mechanism. Leave blank for none.</p>
              </div>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Length</Label>
                <Select value={length} onValueChange={(v) => set(setLength)(v as typeof length)}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {LENGTH_OPTIONS.map((l) => (
                      <SelectItem key={l.id} value={l.id}>{l.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {card.length_band_words && <p className="text-xs text-ink-muted">Usual length: {card.length_band_words[0].toLocaleString()} to {card.length_band_words[1].toLocaleString()} words.</p>}
              </div>
              <div className="space-y-2">
                <Label>Voice profile</Label>
                <Select value={voiceProfileId} onValueChange={set(setVoiceProfileId)}>
                  <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Default voice (from the offer)</SelectItem>
                    {voices.map((v) => (
                      <SelectItem key={v.id} value={v.id}>{v.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-2">
              <Label>Written like</Label>
              <Select value={manner} onValueChange={set(setManner)}>
                <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="engine">Engine picks for this format ({defaultMannerName(card.id)})</SelectItem>
                  {MANNER_OPTIONS.map((m) => (
                    <SelectItem key={m.id} value={m.id}>{m.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-ink-muted">
                {manner === "engine"
                  ? `One master's way in, shape of proof and voice for the whole piece. ${defaultMannerName(card.id)} is the usual choice for this kind of piece; the three openings are written as three masters' ways in and the cold read picks.`
                  : MANNER_OPTIONS.find((m) => m.id === manner)?.description ?? ""}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="instructions">One-off instructions</Label>
              <Textarea id="instructions" value={instructions} onChange={(e) => set(setInstructions)(e.target.value)} rows={3} placeholder="Anything specific to this piece: mention the webinar replay closes Sunday; do not reference the old price." />
            </div>
            <div className="space-y-2">
              <Label htmlFor="control">Your current copy (optional)</Label>
              <Textarea id="control" value={controlText} onChange={(e) => set(setControlText)(e.target.value)} rows={5} placeholder="Paste the email or page you use today for this job." className="font-mono text-xs" />
              <p className="text-xs text-ink-muted">If you paste it, the copy chief says whether the new piece is likely to beat it. Leave it empty and you get the verdict on the piece alone.</p>
            </div>
          </section>
          <aside className="space-y-3 text-sm">
            <div className="rounded-card border border-line bg-surface p-4 shadow-card">
              <div className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Format</div>
              <div className="mt-1 font-medium text-ink">{card.name}</div>
              <p className="mt-1 text-xs text-ink-muted">{card.description}</p>
              {card.spec && (
                <ul className="mt-3 space-y-1 text-xs text-ink-muted">
                  {card.spec.sections.map((s) => (
                    <li key={s.id} className="flex gap-2">
                      <span className="text-ink-soft">·</span>
                      <span><span className="text-ink">{s.name}</span>{s.optional ? " (optional)" : ""}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </aside>
        </div>
      )}


      {problem && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-bad-soft bg-bad-soft/40 px-3 py-2 text-sm text-bad">
          <p role="alert" className="min-w-0 flex-1">
            {problem}
          </p>
          {reload && (
            <Button type="button" size="sm" variant="outline" className="shrink-0 rounded-full" onClick={() => window.location.reload()}>
              <RefreshCw className="h-3.5 w-3.5" /> Reload
            </Button>
          )}
        </div>
      )}
      {/* the row wraps: on a phone the button's label while it works ("Uploading documents") is wider than what is left beside Back and Options */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Button variant="ghost" onClick={() => setStep((s) => Math.max(0, s - 1))} disabled={step === 0 || busy}>
          <ArrowLeft className="h-4 w-4" /> Back
        </Button>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {step === 0 && (
            <Button variant="outline" onClick={() => setStep(1)} disabled={!canNext || busy} className="rounded-full">
              <SlidersHorizontal className="h-4 w-4" /> Options{optionsSet > 0 ? ` (${optionsSet} set)` : ""}
            </Button>
          )}
          <Button onClick={submit} disabled={busy} className="rounded-full shadow-glow">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />} {buttonLabel}
          </Button>
        </div>
      </div>
      {phase === "reading" && linkCount > 0 && <p className="text-right text-xs text-ink-muted">{linkCount > 1 ? "Reading the pages can take a minute or two." : "Reading the page can take up to a minute."} Stay on this screen.</p>}
      {step === 0 && card && !card.available && (
        <p className="flex items-center gap-1.5 text-xs text-ink-muted"><Lock className="h-3 w-3" /> That kind of piece is not ready yet. Pick another.</p>
      )}
    </div>
  );
}
