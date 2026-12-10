"use client";
import { useId, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { createOffer, updateOfferBasics } from "@/lib/actions/offers";
import { quickInputReady, quickOfferName, quickSetupSentence, splitQuickInput, type QuickInput } from "@/lib/quick-offer";
import { MAX_FILE_LABEL } from "./constants";
import { Field } from "./fields";
import { QuickOfferBox, quickDraftKey, useQuickDraft } from "./quick-offer-box";
import { EMPTY_SETUP, SetupFields, setupFromJson, type SetupKey, type SetupValues } from "./setup-fields";
import { DocumentsPicker, uploadPendingFiles, type PendingFile, type UploadedFile } from "./source-inputs";

/**
 * Everything the one-box screens ask, shared by the wizard's "Something new" and the new-offer page: the box, who
 * signs, and a closed "More details (optional)" holding the rest of the setup answers and a documents picker. What
 * the product is comes from the box and who signs from its own field, so neither is asked again under the fold.
 */

/** The setup answers under "More details", in the order asked. What the product is and who signs are asked above. */
const DETAIL_FIELDS: readonly SetupKey[] = ["speaker_role", "reader", "lead_offer", "leave_out", "refund_policy", "proof_on_hand"];
/** One kept copy for both screens: what is typed on New offer is there on New copy, and the other way round. */
const DRAFT_NAME = "offer";

interface MadeOffer {
  offerId: string;
  workspaceId: string;
}

/**
 * What this form last sent for the offer it made. A later try says so, and the server lets it fill that offer in
 * only while the offer still holds this (updateOfferBasics): by then it may have been changed on its own page.
 */
interface SentBefore {
  name: string;
  setup: SetupValues;
  /** the words sent as the offer's typed description; empty when only links were sent */
  text: string;
  /** everything the box held when it was sent */
  box: string;
}

/**
 * An offer a try asked to have made and never heard back about: the answer can be lost after the row was saved. The
 * form picks the id, so the next try asks for that offer (updateOfferBasics, with the name and answers asked for)
 * before it makes another.
 */
interface AskedOffer {
  offerId: string;
  name: string;
  setup: SetupValues;
}

/** What is kept in this browser between a failed try and the next: the text, the answers, and the offer already made. */
interface KeptDraft {
  text: string;
  /** null while the signer is still the default, so a changed profile name is picked up */
  signer: string | null;
  details: Partial<Record<SetupKey, string>>;
  name: string;
  /** sites named in the words that the user asked to have read as well */
  include: string[];
  made: MadeOffer | null;
  sent: SentBefore | null;
  asked: AskedOffer | null;
}

/** A new offer's id, picked here; null where the browser cannot make one (the database then picks it, as before). */
function newOfferId(): string | null {
  try {
    return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : null;
  } catch {
    return null;
  }
}

export interface QuickPrepared {
  ok: true;
  offerId: string;
  workspaceId: string;
  /** the name the offer was given */
  name: string;
  urls: string[];
  /** his words, whole and as typed, to be added as the offer's description */
  text: string;
  /** the description this form sent for this offer on an earlier try: the one sent now takes its place */
  replaces: string;
  files: UploadedFile[];
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

export function useQuickOffer({
  scope,
  signerDefault,
  restoreQuietly = false,
  onRestored,
}: {
  /** whose kept copy this is: the account and the workspace (the server page gives both) */
  scope?: string | null;
  signerDefault: string;
  restoreQuietly?: boolean;
  /** something kept was put back. aside: it was left behind when a piece was written from a saved offer */
  onRestored?: (info: { aside: boolean }) => void;
}) {
  const [text, setText] = useState("");
  const [include, setInclude] = useState<string[]>([]);
  const [signer, setSignerValue] = useState(signerDefault);
  const [signerTouched, setSignerTouched] = useState(false);
  const [details, setDetails] = useState<SetupValues>(EMPTY_SETUP);
  const [name, setName] = useState("");
  /** the kept copy came with a name (typed on the New offer page): the field is shown wherever the form is */
  const [nameKept, setNameKept] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [moreOpen, setMoreOpen] = useState(false);
  /** the offer the first try made: a retry fills this one in, it never makes a second */
  const [made, setMade] = useState<MadeOffer | null>(null);
  const [sent, setSent] = useState<SentBefore | null>(null);
  const [asked, setAsked] = useState<AskedOffer | null>(null);
  const uploadedRef = useRef<Map<string, UploadedFile>>(new Map());

  const input: QuickInput = useMemo(() => splitQuickInput(text, { include }), [text, include]);
  const detailsFilled = DETAIL_FIELDS.filter((k) => details[k].trim()).length + (name.trim() ? 1 : 0) + files.length;

  function clear() {
    setText("");
    setInclude([]);
    setSignerValue(signerDefault);
    setSignerTouched(false);
    setDetails(EMPTY_SETUP);
    setName("");
    setNameKept(false);
    setFiles([]);
    setMoreOpen(false);
    setMade(null);
    setSent(null);
    setAsked(null);
    uploadedRef.current.clear();
  }

  // Files are not kept (a browser cannot store them); everything typed is.
  const worthKeeping = !!text.trim() || signerTouched || !!name.trim() || DETAIL_FIELDS.some((k) => details[k].trim()) || !!made || !!asked;
  const kept: KeptDraft | null = worthKeeping ? { text, signer: signerTouched ? signer : null, details: Object.fromEntries(DETAIL_FIELDS.map((k) => [k, details[k]])), name, include, made, sent: made ? sent : null, asked } : null;
  const draft = useQuickDraft<KeptDraft>(quickDraftKey(scope, DRAFT_NAME), kept, {
    notice: restoreQuietly ? false : "What you typed before was put back.",
    onRestore: (saved, info) => {
      const d = rec(saved) ?? {};
      const savedDetails = rec(d.details) ?? {};
      const nextDetails = { ...EMPTY_SETUP, ...Object.fromEntries(DETAIL_FIELDS.map((k) => [k, str(savedDetails[k])])) };
      const m = rec(d.made);
      const s = rec(d.sent);
      const a = rec(d.asked);
      const madeBefore = m && typeof m.offerId === "string" && typeof m.workspaceId === "string" ? { offerId: m.offerId, workspaceId: m.workspaceId } : null;
      setAsked(a && typeof a.offerId === "string" && a.offerId ? { offerId: a.offerId, name: str(a.name), setup: setupFromJson(a.setup) } : null);
      setText(str(d.text));
      setInclude(Array.isArray(d.include) ? d.include.filter((u): u is string => typeof u === "string") : []);
      if (typeof d.signer === "string") {
        setSignerValue(d.signer);
        setSignerTouched(true);
      }
      setDetails(nextDetails);
      setName(str(d.name));
      setNameKept(!!str(d.name).trim());
      setMade(madeBefore);
      setSent(madeBefore && s ? { name: str(s.name), setup: setupFromJson(s.setup), text: str(s.text), box: str(s.box) } : null);
      // answers given under the fold are shown, not hidden behind a closed panel
      if (str(d.name).trim() || DETAIL_FIELDS.some((k) => nextDetails[k].trim())) setMoreOpen(true);
      onRestored?.(info);
    },
    onDiscard: clear,
  });

  function patchFile(id: string, patch: Partial<PendingFile>) {
    setFiles((list) => list.map((f) => (f.id === id ? { ...f, ...patch } : f)));
  }

  /** The answers as the offer's setup: what it is from the box, who signs from its field, the rest from the details. */
  function setupNow(): SetupValues {
    return { ...details, product_sentence: quickSetupSentence(input.description), speaker_name: signer.trim() };
  }

  /**
   * Makes the offer (once: a retry fills in the one already made, while it is still this form's to fill in) and
   * uploads the documents (once each). The caller shows "saving" before it calls; onUploading says when the
   * documents start going up. Returns what the next step needs, or a plain message; nothing typed is touched.
   */
  async function prepare(onUploading: () => void): Promise<QuickPrepared | { ok: false; error: string }> {
    // the press is his: the kept copy's day runs from here
    draft.resume();
    const offerName = name.trim() || quickOfferName(input);
    const setup = setupNow();
    // His words go in whole, as typed: an address he wrote into a sentence stays in the sentence. Links alone are
    // no description, so nothing is added beside the pages themselves.
    const box = text.trim();
    const words = input.description ? box : "";
    let ids = made;
    let before = made ? sent : null;
    if (ids) {
      const r = await updateOfferBasics(ids.offerId, { name: offerName, setup: { ...setup }, sent: before ? { name: before.name, setup: { ...before.setup } } : null, urls: input.urls, text: words });
      if (!r.ok) return r;
      ids = r.data;
      // That offer is no longer this form's to fill in (changed, built out or written from on its own page, removed,
      // or another workspace is open now): it is left as it is, a new one is made, and the files go up under it.
      if (!ids) {
        uploadedRef.current.clear();
        before = null;
      }
    }
    // A try that never heard back may have made its offer all the same. That one is filled in when it was made and
    // still holds only what the try asked for (the server checks, as above); otherwise a new one is made.
    if (!ids && asked) {
      const r = await updateOfferBasics(asked.offerId, { name: offerName, setup: { ...setup }, sent: { name: asked.name, setup: { ...asked.setup } }, urls: input.urls, text: words });
      if (!r.ok) return r;
      ids = r.data;
    }
    if (!ids) {
      // The id is picked here and remembered, so a lost answer leaves the next try something to look for.
      const offerId = newOfferId();
      setAsked(offerId ? { offerId, name: offerName, setup } : null);
      const r = await createOffer({ ...(offerId ? { id: offerId } : {}), name: offerName, firstUrl: input.site ?? undefined, setup });
      if (!r.ok) {
        setMade(null);
        setSent(null);
        setAsked(null);
        return r;
      }
      ids = r.data;
    }
    // the offer holds this name and these answers now; its description is still the one sent before, if any
    setAsked(null);
    setMade(ids);
    setSent({ name: offerName, setup, text: before?.text ?? "", box: before?.box ?? "" });
    const toUpload = files.filter((f) => f.state !== "invalid" && !uploadedRef.current.has(f.id));
    if (toUpload.length > 0) {
      onUploading();
      const res = await uploadPendingFiles(ids.workspaceId, ids.offerId, toUpload, patchFile);
      for (const u of res.uploaded) uploadedRef.current.set(u.id, { name: u.name, storage_path: u.storage_path, mime_type: u.mime_type });
      if (res.failed.length > 0) {
        setMoreOpen(true);
        return { ok: false, error: `${res.failed.length === 1 ? "One document" : `${res.failed.length} documents`} could not be uploaded. Remove ${res.failed.length === 1 ? "it" : "them"} or try again.` };
      }
    }
    const uploaded = files.map((f) => uploadedRef.current.get(f.id)).filter((u): u is UploadedFile => !!u);
    // The description goes out next. It is remembered first: the call can finish on the server and never answer here.
    setSent({ name: offerName, setup, text: words, box });
    return { ok: true, offerId: ids.offerId, workspaceId: ids.workspaceId, name: offerName, urls: input.urls, text: words, replaces: before?.text ?? "", files: uploaded };
  }

  /** A change the user makes: the form holds something of his again, so it is kept again. */
  const typed = <V,>(set: (v: V) => void) => (v: V) => {
    draft.resume();
    set(v);
  };

  return {
    text,
    setText: typed(setText),
    /** sites named in the words that are read as well, and the press that adds or removes one */
    include,
    setIncluded: (url: string, read: boolean) => {
      draft.resume();
      setInclude((list) => (read ? (list.includes(url) ? list : [...list, url]) : list.filter((u) => u !== url)));
    },
    signer,
    setSigner: typed((v: string) => {
      setSignerValue(v);
      setSignerTouched(true);
    }),
    details,
    setDetails: typed(setDetails),
    name,
    setName: typed(setName),
    /** a name came with the kept copy: a screen that does not ask for one shows it, so it never goes out unseen */
    nameKept,
    files,
    setFiles,
    moreOpen,
    setMoreOpen,
    made,
    /** the offer a try asked for and never heard back about: it may exist, and is then the one being filled in */
    askedOfferId: asked?.offerId ?? null,
    /** the box still holds exactly what was sent for the offer it made: nothing new has been typed over it */
    unchangedSinceSent: !!made && !!sent && !!sent.box && text.trim() === sent.box,
    input,
    /** enough to start from: an address, or a description of a few words */
    ready: quickInputReady(input),
    hasInvalidFiles: files.some((f) => f.state === "invalid"),
    detailsFilled,
    prepare,
    /** the offer has been made and handed on: the form is empty again and the kept copy is gone */
    reset: () => {
      clear();
      draft.forget();
    },
    /** the kept copy goes while the form stays as it is (the page is on its way somewhere else) */
    forgetDraft: draft.forget,
    /** a piece was written from a saved offer while this sat in the box: it is kept, and comes back out of the way */
    setAside: draft.setAside,
  };
}

export type QuickOffer = ReturnType<typeof useQuickOffer>;

export function QuickOfferFields({
  quick,
  disabled,
  withName = false,
  invalid = false,
  problem = null,
  autoFocus = false,
}: {
  quick: QuickOffer;
  disabled?: boolean;
  /** the offer's name can be set under More details (the new-offer page) */
  withName?: boolean;
  invalid?: boolean;
  /** what is wrong with what the box holds, said right under it */
  problem?: string | null;
  autoFocus?: boolean;
}) {
  const panelId = useId();
  return (
    <div className="space-y-5">
      <QuickOfferBox value={quick.text} onChange={quick.setText} include={quick.include} onInclude={quick.setIncluded} disabled={disabled} invalid={invalid} problem={problem} autoFocus={autoFocus} />
      <Field label="Signed by" htmlFor="quick-signer" hint="The name on emails and letters. Change it if someone else signs." className="max-w-xs">
        <Input id="quick-signer" value={quick.signer} onChange={(e) => quick.setSigner(e.target.value)} placeholder="Example: Dana Reyes" maxLength={120} autoComplete="off" disabled={disabled} />
      </Field>
      <div>
        <button type="button" aria-expanded={quick.moreOpen} aria-controls={panelId} onClick={() => quick.setMoreOpen(!quick.moreOpen)} className="inline-flex items-center gap-1.5 rounded text-sm font-medium text-ink hover:text-brand-strong">
          <ChevronRight className={cn("size-4 transition-transform", quick.moreOpen && "rotate-90")} />
          More details (optional)
          {!quick.moreOpen && quick.detailsFilled > 0 && <span className="text-xs font-normal text-ink-muted">{quick.detailsFilled} filled in</span>}
        </button>
        {quick.moreOpen && (
          <div id={panelId} className="mt-4 space-y-5">
            {withName && (
              <Field label="Offer name" htmlFor="quick-name" hint="How it is listed here. Left blank, it is taken from your first words or the site." className="max-w-md">
                <Input id="quick-name" value={quick.name} onChange={(e) => quick.setName(e.target.value)} placeholder="Example: Clipboard for groomers" maxLength={120} disabled={disabled} />
              </Field>
            )}
            <SetupFields value={quick.details} onChange={quick.setDetails} disabled={disabled} fields={DETAIL_FIELDS} />
            <Field label="Documents" hint={`PDF, DOCX, TXT or MD, up to ${MAX_FILE_LABEL} each. A price sheet, a brief, a transcript: read along with the rest.`}>
              <DocumentsPicker files={quick.files} onChange={quick.setFiles} disabled={disabled} />
            </Field>
          </div>
        )}
      </div>
    </div>
  );
}
