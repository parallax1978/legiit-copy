/**
 * The one-box screens, driven the way a person drives them: the New copy wizard and the New offer form, with the
 * server actions replaced by stand-ins. What is checked is what cannot be seen without a backend otherwise: the order
 * of the calls behind "Write it", that a second press never makes a second offer or adds the sources twice, that a
 * failure keeps everything typed, that the redirect after the last step is neither shown as an error nor swallowed,
 * and what is kept in the browser between visits: whose it is, how long it lives, and where it comes back.
 */
import { act, Component, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { toast } from "sonner";
import { NewGenerationWizard } from "@/components/generations/new-generation-wizard";
import { NewOfferForm } from "@/components/offers/new-offer-form";
import { createGeneration } from "@/lib/actions/generations";
import { addOfferSources, createOffer, submitOfferSources, updateOfferBasics } from "@/lib/actions/offers";
import { isNavigationSignal } from "@/lib/navigation-signal";
import { createClient } from "@/lib/supabase/client";
import type { GenerationInputValues, OfferOption } from "@/lib/data/generations";

/** The app router's own navigation, which a page has and a test does not. Everything else of the module is the real one. */
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/actions/generations", () => ({ createGeneration: vi.fn() }));
vi.mock("@/lib/actions/offers", () => ({ createOffer: vi.fn(), updateOfferBasics: vi.fn(), addOfferSources: vi.fn(), submitOfferSources: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/data/generations", () => ({}));
vi.mock("next/link", () => ({ default: ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => <a href={href} className={className}>{children}</a> }));

const mocks = {
  createGeneration: vi.mocked(createGeneration),
  createOffer: vi.mocked(createOffer),
  updateOfferBasics: vi.mocked(updateOfferBasics),
  addOfferSources: vi.mocked(addOfferSources),
  submitOfferSources: vi.mocked(submitOfferSources),
  toastInfo: vi.mocked(toast.info),
  /** the browser's own upload of a picked document to storage */
  upload: vi.fn(),
};

/** Where the kept copies live: the box and its answers (one copy for both screens), and the wizard's pick and options. */
const draftKey = (scope: string, name: string) => `quick-offer-draft:${scope}:${name}`;
const KEY = { box: draftKey("local", "offer"), options: draftKey("local", "options") };
const TYPED = "clipboard.example.com\nA booking page for dog groomers who miss calls";
const DESCRIPTION = "A booking page for dog groomers who miss calls";
const NAME = "A booking page for dog groomers";
const SITE = "https://clipboard.example.com";
const MADE = { offerId: "11111111-1111-4111-8111-111111111111", workspaceId: "ws-1" };
const SECOND = { offerId: "22222222-2222-4222-8222-222222222222", workspaceId: "ws-1" };
/** The id the form picks for a new offer before it asks for one. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ADDED = { ok: true as const, data: { count: 2, unread: [], note: null, building: true } };
const NOT_READ = "That page could not be read (the site refused the request). Paste its text into the box or describe the offer in a sentence.";
const NOTHING_TO_SELL = "Paste a link or say what you are selling.";
const NO_CONNECTION = (buttonName: string) => `That did not go through. Nothing you typed is lost. Check your connection and press ${buttonName} again. If it keeps failing, reload the page; what you typed comes back.`;
const APP_UPDATED = "The app was updated while this page was open. Reload the page; what you typed comes back.";
/** What a message that advises a reload adds while a picked document is still only on the page. */
const PICK_AGAIN = " Documents need picking again.";
const OPTIONS_BACK = "The options you set before were put back.";
const OFFERS: OfferOption[] = [
  { id: "o1", name: "Clipboard", status: "ready", hasResearch: true, hasApprovedOffer: false },
  { id: "o2", name: "Retainer Launchpad", status: "ready", hasResearch: false, hasApprovedOffer: false },
];
/** The offer a first try made, as the page lists it: still a draft, or built out on its own page since. */
const madeOffer = (status = "draft"): OfferOption => ({ id: MADE.offerId, name: NAME, status, hasResearch: false, hasApprovedOffer: false });
/** What the form remembers having sent for the offer it made. */
const SENT = { name: NAME, setup: { product_sentence: DESCRIPTION, speaker_name: "Dana Reyes" }, text: TYPED, box: TYPED };
const PREVIOUS: GenerationInputValues = { offer_id: "o1", format: "email_single", purpose: "Launch email to the warm list", length: "longer", cta: "Start the trial", deadline: "", instructions: "", sequence_type: "", control_text: "", manner: "", awareness: "", skip_offer: true, voice_profile_id: null };

let host: HTMLDivElement;
let root: Root | null = null;

function mount(node: ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

/** The page goes away, as on a reload or a visit elsewhere; what is in the browser's storage stays. */
function leave() {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
}

const tick = () => new Promise((r) => setTimeout(r, 0));
/** A step that waits until the test lets it go, so what the screen shows meanwhile can be read. */
function hold<T>() {
  let release!: (v: T) => void;
  const promise = new Promise<T>((r) => (release = r));
  return { promise, release };
}
/** Something that happens outside the screen (a held step let go), and everything it sets off, run to the end. */
const settle = (fn: () => void) =>
  act(async () => {
    fn();
    for (let i = 0; i < 8; i++) await tick();
  });
/** A click, and every step it sets off, run to the end. */
async function press(el: Element | null | undefined) {
  if (!el) throw new Error("nothing to press");
  await act(async () => {
    (el as HTMLElement).click();
    for (let i = 0; i < 8; i++) await tick();
  });
}

function type(el: Element | null, value: string) {
  if (!(el instanceof HTMLTextAreaElement) && !(el instanceof HTMLInputElement)) throw new Error("nothing to type in");
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const words = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const buttons = () => [...host.querySelectorAll("button")];
const button = (startsWith: string) => buttons().find((b) => words(b).startsWith(startsWith));
/** The button that starts the work: "Write it" or "Create offer" at rest, the name of the step while it runs. */
const mainButton = () => buttons().find((b) => /^(Write it|Create offer|Saving your offer|Uploading documents|Reading |Starting the piece|Opening your offer)/.test(words(b)));
const box = () => host.querySelector<HTMLTextAreaElement>("#quick-offer");
const signer = () => host.querySelector<HTMLInputElement>("#quick-signer");
const field = (id: string) => host.querySelector<HTMLTextAreaElement | HTMLInputElement>(`#${id}`);
const alertText = () => words(host.querySelector('[role="alert"]'));
/** What is said right under the box, where the cursor is. */
const saidAtBox = () => words(host.querySelector("#quick-offer-problem"));
const headings = () => [...host.querySelectorAll("h2")].map(words);
interface KeptBox {
  text: string;
  signer: string | null;
  made: typeof MADE | null;
  include?: string[];
  sent?: { name: string; text: string; box: string } | null;
}
function stored<T = KeptBox>(key: string) {
  const raw = window.localStorage.getItem(key);
  return raw ? (JSON.parse(raw) as { value: T; at: number; aside?: boolean }) : null;
}
/** A copy kept by an earlier visit. */
const keep = (value: object, { key = KEY.box, at = Date.now(), aside = false }: { key?: string; at?: number; aside?: boolean } = {}) =>
  window.localStorage.setItem(key, JSON.stringify(aside ? { value, at, aside } : { value, at }));
const boxDraft = (more: object = {}) => ({ text: TYPED, signer: null, details: {}, name: "", include: [], made: null, sent: null, ...more });
/** The notice a toast showed, and the press of its Discard. */
const notice = (message: string) => mocks.toastInfo.mock.calls.find(([m]) => m === message);
const discard = (message: string) => act(() => (notice(message)?.[1] as unknown as { action: { onClick: () => void } }).action.onClick());

/** A document picked under More details, the way the browser's file picker hands it over. */
async function pickDocument(name = "prices.txt") {
  if (!host.querySelector('input[type="file"]')) await press(button("More details"));
  const input = host.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("nowhere to pick a document");
  const file = new File(["Grooming packages and prices"], name, { type: "text/plain" });
  act(() => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function wizard(props: Partial<Parameters<typeof NewGenerationWizard>[0]> = {}) {
  return <NewGenerationWizard offers={[]} voiceProfiles={[]} initialOfferId={null} initialFormat={null} signerDefault="Dana Reyes" {...props} />;
}

/** Catches what the screen throws on, the way the framework's redirect boundary sits above a page. */
class Boundary extends Component<{ children: ReactNode; onError: (e: unknown) => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? <p data-testid="boundary">navigating</p> : this.props.children;
  }
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // the tick box measures itself; jsdom has nothing to measure with
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  window.localStorage.clear();
  vi.clearAllMocks();
  // an answer a test queued and never used must not be the next test's first answer
  for (const m of [mocks.createOffer, mocks.updateOfferBasics, mocks.addOfferSources, mocks.submitOfferSources, mocks.createGeneration]) m.mockReset();
  mocks.createOffer.mockResolvedValue({ ok: true, data: MADE });
  mocks.updateOfferBasics.mockResolvedValue({ ok: true, data: MADE });
  mocks.addOfferSources.mockResolvedValue(ADDED);
  mocks.submitOfferSources.mockResolvedValue(ADDED);
  // on success the action redirects to the piece and never answers
  mocks.createGeneration.mockResolvedValue(undefined as never);
  mocks.upload.mockReset();
  mocks.upload.mockResolvedValue({ error: null });
  vi.mocked(createClient).mockReturnValue({ storage: { from: () => ({ upload: mocks.upload }) } } as never);
});

afterEach(() => {
  leave();
  vi.restoreAllMocks();
});

describe("New copy: what are you selling", () => {
  it("is the box alone when no offer is saved, and asks its question once", () => {
    mount(wizard());
    // the box's own label is the question: no title above it asks the same thing again
    expect(headings()).toEqual(["What do you want written?"]);
    expect(box()).not.toBeNull();
    expect(words(host.querySelector('label[for="quick-offer"]'))).toBe("What are you selling, and who is it for?");
    expect(host.textContent).toContain("Paste a link, describe it in a sentence or two, or both. Your words win over anything on the page.");
    expect(button("Something new")).toBeUndefined();
    expect(host.textContent).not.toContain("Create one first");
    // who signs is filled in from the profile, and the rest waits behind a closed disclosure
    expect(signer()?.value).toBe("Dana Reyes");
    expect(button("More details (optional)")?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("#setup-reader")).toBeNull();
  });

  it("with no offer saved, shows the box and no dead end, and starts nothing until it has an address or a description and a kind of piece", async () => {
    mount(wizard());
    expect(box()).not.toBeNull();
    expect(button("Something new")).toBeUndefined();
    expect(host.textContent).not.toMatch(/No offers yet|Create one first/);
    expect(host.querySelector('a[href="/app/offers"]')).toBeNull();
    // Write it stays pressable on purpose, so a press can say what is missing. The gate is that nothing is saved,
    // read or started until both are given.
    expect(mainButton()?.disabled).toBe(false);
    const gated = async (said: string) => {
      await press(mainButton());
      expect(alertText()).toBe(said);
      expect(mocks.createOffer).not.toHaveBeenCalled();
      expect(mocks.addOfferSources).not.toHaveBeenCalled();
      expect(mocks.createGeneration).not.toHaveBeenCalled();
    };
    await gated(NOTHING_TO_SELL);
    // an address alone, or a description of a few words alone: the kind of piece is still missing
    type(box(), "clipboard.example.com");
    await gated("Pick what you want written.");
    type(box(), "Mobile dog grooming");
    await gated("Pick what you want written.");
    // a kind of piece with nothing to sell, or with two words that say too little
    await press(button("Cold email"));
    type(box(), "");
    await gated(NOTHING_TO_SELL);
    type(box(), "Dog grooming");
    await gated(NOTHING_TO_SELL);
    // a description of a few words and a kind of piece are enough
    type(box(), "Mobile dog grooming");
    await press(mainButton());
    expect(alertText()).toBe("");
    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ offerId: MADE.offerId, urls: [], text: "Mobile dog grooming" }));
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId, format: "cold_email" }));
    // and so are an address alone and a kind of piece
    leave();
    for (const m of [mocks.createOffer, mocks.addOfferSources, mocks.createGeneration]) m.mockClear();
    mount(wizard());
    type(box(), "clipboard.example.com");
    await press(button("Cold email"));
    await press(mainButton());
    expect(alertText()).toBe("");
    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ offerId: MADE.offerId, urls: [SITE], text: "" }));
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
  });

  it("offers the saved offers and one card for something new, which reveals the box", async () => {
    mount(wizard({ offers: OFFERS }));
    expect(headings()).toEqual(["What are you selling?", "What do you want written?"]);
    expect(button("Clipboard")).toBeDefined();
    expect(button("Retainer Launchpad")).toBeDefined();
    expect(box()).toBeNull();
    await press(button("Something new"));
    expect(box()).not.toBeNull();
    expect(document.activeElement).toBe(box());
    expect(button("Something new")?.getAttribute("aria-pressed")).toBe("true");
    // picking a saved offer puts the box away again, and what was typed is kept for when it comes back
    type(box(), "A booking page for dog groomers");
    await press(button("Clipboard"));
    expect(box()).toBeNull();
    expect(words(button("Something new"))).toContain("What you typed is kept here.");
    await press(button("Something new"));
    expect(box()?.value).toBe("A booking page for dog groomers");
  });

  it("says on an offer's card only what is true of it, in plain words", () => {
    mount(wizard({ offers: [...OFFERS, { id: "o3", name: "Groomer course", status: "ready", hasResearch: true, hasApprovedOffer: true }] }));
    expect(words(button("Clipboard"))).toBe("ClipboardResearched");
    // nothing is listed as missing: an offer that has not been researched yet is not at fault
    expect(words(button("Retainer Launchpad"))).toBe("Retainer Launchpad");
    expect(words(button("Groomer course"))).toBe("Groomer courseResearchedApproved version");
    expect(host.textContent).not.toContain("Research will run");
    expect(host.textContent).not.toContain("not yet constructed");
  });

  it("puts one plain sentence on each card of the pick, never the writer's own brief for the piece", () => {
    mount(wizard());
    expect(words(button("Cold email"))).toContain("A first email to someone who has not heard of you.");
    const cards = buttons().filter((b) => / words/.test(words(b)));
    expect(cards.length).toBeGreaterThan(15);
    for (const c of cards) expect(words(c).split(" ").length, words(c)).toBeLessThan(45);
    expect(host.textContent).not.toMatch(/the ledger|offer block|one carrier|rehook/i);
  });

  it("says what will be read before anything is read", () => {
    mount(wizard());
    type(box(), TYPED);
    expect(host.textContent).toContain("1 link will be read: clipboard.example.com");
  });

  it("opens the optional details only when asked, without asking again for what the box and the signer field hold", async () => {
    mount(wizard());
    await press(button("More details (optional)"));
    for (const id of ["setup-role", "setup-reader", "setup-lead", "setup-leave-out", "setup-refund", "setup-proof"]) expect(host.querySelector(`#${id}`), id).not.toBeNull();
    expect(host.querySelector("#setup-product")).toBeNull();
    expect(host.querySelector("#setup-speaker")).toBeNull();
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
    // the offer's name is asked on the New offer page only
    expect(host.querySelector("#quick-name")).toBeNull();
  });
});

describe("New copy: a site named in the words", () => {
  const SAID = "An alternative to Fiverr.com for SEO services";

  it("leaves a site that is only named unread, and says so", async () => {
    mount(wizard());
    type(box(), SAID);
    expect(host.textContent).toContain("fiverr.com is named in your words, so it is not read.");
    expect(host.textContent).not.toContain("will be read");
    await press(button("Cold email"));
    await press(mainButton());
    // the offer is not named after the other company's site, nothing of that site is read, and the sentence goes in whole
    expect(mocks.createOffer.mock.calls[0][0].firstUrl).toBeUndefined();
    expect(mocks.createOffer.mock.calls[0][0].name).not.toMatch(/^fiverr/i);
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ urls: [], text: SAID }));
  });

  it("reads it as well with one press, keeps that across a reload, and takes it back with another", async () => {
    mount(wizard());
    type(box(), SAID);
    await press(button("Read it too"));
    expect(host.textContent).toContain("1 link will be read: fiverr.com");
    expect(host.textContent).toContain("fiverr.com is read as well.");
    expect(stored(KEY.box)?.value.include).toEqual(["https://fiverr.com"]);
    leave();
    mount(wizard());
    expect(box()?.value).toBe(SAID);
    expect(host.textContent).toContain("fiverr.com is read as well.");
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer.mock.calls[0][0].firstUrl).toBeUndefined();
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ urls: ["https://fiverr.com"], text: SAID }));
  });

  it("takes the press back", async () => {
    mount(wizard());
    type(box(), SAID);
    await press(button("Read it too"));
    await press(button("Do not read it"));
    expect(host.textContent).toContain("fiverr.com is named in your words, so it is not read.");
    expect(host.textContent).not.toContain("will be read");
    expect(stored(KEY.box)?.value.include).toEqual([]);
  });

  it("says how to have a word read that only looks like a web address", () => {
    mount(wizard());
    type(box(), "my site is greatsoap.shop and it sells soap");
    expect(host.textContent).toContain("greatsoap.shop looks like a web address. Put https:// in front to have it read.");
    expect(host.textContent).not.toContain("will be read");
  });
});

describe("New copy: Write it for something new", () => {
  it("asks for a link or a description before anything else, at the box, and for the piece next", async () => {
    mount(wizard());
    // the cursor is on the button, at the bottom of a long screen, when it is pressed
    mainButton()?.focus();
    await press(mainButton());
    expect(alertText()).toBe(NOTHING_TO_SELL);
    expect(saidAtBox()).toBe(NOTHING_TO_SELL);
    expect(box()?.getAttribute("aria-invalid")).toBe("true");
    expect(box()?.getAttribute("aria-describedby")).toBe("quick-offer-hint quick-offer-problem");
    expect(document.activeElement).toBe(box());
    type(box(), "Dog grooming");
    await press(mainButton());
    expect(alertText()).toBe(NOTHING_TO_SELL);
    type(box(), TYPED);
    await press(mainButton());
    expect(alertText()).toBe("Pick what you want written.");
    // that one is not about the box, so it is not said there
    expect(saidAtBox()).toBe("");
    expect(box()?.getAttribute("aria-describedby")).toBe("quick-offer-hint");
    expect(mocks.createOffer).not.toHaveBeenCalled();
    expect(mocks.createGeneration).not.toHaveBeenCalled();
  });

  it("makes the offer, adds the sources and starts the piece, in that order, once each", async () => {
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());

    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.createOffer).toHaveBeenCalledWith({
      id: expect.stringMatching(UUID),
      name: NAME,
      firstUrl: SITE,
      setup: expect.objectContaining({ product_sentence: DESCRIPTION, speaker_name: "Dana Reyes", reader: "", proof_on_hand: "" }),
    });
    expect(mocks.addOfferSources).toHaveBeenCalledTimes(1);
    // his words go in whole, as typed; nothing was sent before, so nothing is replaced
    expect(mocks.addOfferSources).toHaveBeenCalledWith({ offerId: MADE.offerId, urls: [SITE], text: TYPED, replaces: "", files: [], once: true });
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
    // a cold email states the offer as written unless the user unticks the box
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId, format: "cold_email", skip_offer: true, voice_profile_id: null }));
    const order = [mocks.createOffer, mocks.addOfferSources, mocks.createGeneration].map((m) => m.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(mocks.updateOfferBasics).not.toHaveBeenCalled();

    // the action redirects and never answers: nothing is shown as a problem, the button stays busy, the kept copies are gone
    expect(alertText()).toBe("");
    expect(words(mainButton())).toBe("Starting the piece");
    expect(mainButton()?.disabled).toBe(true);
    expect(stored(KEY.box)).toBeNull();
    expect(stored(KEY.options)).toBeNull();
  });

  it("names each step on the button while it runs", async () => {
    const saving = hold<Awaited<ReturnType<typeof createOffer>>>();
    const reading = hold<Awaited<ReturnType<typeof addOfferSources>>>();
    const starting = hold<Awaited<ReturnType<typeof createGeneration>>>();
    mocks.createOffer.mockReturnValueOnce(saving.promise);
    mocks.addOfferSources.mockReturnValueOnce(reading.promise);
    mocks.createGeneration.mockReturnValueOnce(starting.promise);
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    expect(words(mainButton())).toBe("Saving your offer");
    expect(mainButton()?.disabled).toBe(true);
    expect(box()?.disabled).toBe(true);
    await settle(() => saving.release({ ok: true, data: MADE }));
    expect(words(mainButton())).toBe("Reading the page");
    expect(host.textContent).toContain("Reading the page can take up to a minute. Stay on this screen.");
    await settle(() => reading.release(ADDED));
    expect(words(mainButton())).toBe("Starting the piece");
    await settle(() => starting.release({ ok: false, error: "Viewers cannot change copy in this workspace." }));
    expect(words(mainButton())).toBe("Write it");
    expect(mainButton()?.disabled).toBe(false);
  });

  it("says Starting the piece at once for a saved offer", async () => {
    const starting = hold<Awaited<ReturnType<typeof createGeneration>>>();
    mocks.createGeneration.mockReturnValueOnce(starting.promise);
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "cold_email" }));
    await press(mainButton());
    expect(words(mainButton())).toBe("Starting the piece");
    expect(mainButton()?.disabled).toBe(true);
    // let it end: a step left running would hold every later transition in this file open with it
    await settle(() => starting.release({ ok: false, error: "stopped" }));
    expect(words(mainButton())).toBe("Write it");
  });

  it("sends the signer as typed, and the optional details when given", async () => {
    mount(wizard());
    type(box(), TYPED);
    type(signer(), "Sam Okafor");
    await press(button("More details (optional)"));
    type(host.querySelector("#setup-reader"), "groomers with one shop");
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledWith(expect.objectContaining({ setup: expect.objectContaining({ speaker_name: "Sam Okafor", reader: "groomers with one shop", product_sentence: DESCRIPTION }) }));
  });

  it("names the offer after the site and gives no product sentence when only a link is pasted", async () => {
    mount(wizard());
    type(box(), "https://www.clipboard.example.com/pricing");
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledWith(expect.objectContaining({ name: "clipboard.example.com", setup: expect.objectContaining({ product_sentence: "" }) }));
    // a link alone is no description: the page is the source, and no typed text is added beside it
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ urls: ["https://www.clipboard.example.com/pricing"], text: "" }));
  });

  it("keeps the owner talking about himself out of what the writer is told the product is, and keeps every word as his source", async () => {
    const said = "I sell a booking page for dog groomers who miss calls. I built it after ten years in my own shop.";
    mount(wizard());
    type(box(), said);
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledWith(
      expect.objectContaining({ name: "A booking page for dog groomers", setup: expect.objectContaining({ product_sentence: "A booking page for dog groomers who miss calls.", speaker_name: "Dana Reyes" }) }),
    );
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ text: said }));
  });

  it("gives no product sentence when the description is only the owner introducing himself", async () => {
    const said = "I'm Dana and I run Clipboard, the booking page groomers use when their hands are in the tub.";
    mount(wizard());
    type(box(), said);
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledWith(expect.objectContaining({ setup: expect.objectContaining({ product_sentence: "" }) }));
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ text: said }));
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
  });

  it("keeps everything typed when the page cannot be read, says so at the box, and the next press fills in the same offer", async () => {
    mocks.addOfferSources.mockResolvedValueOnce({ ok: false, error: NOT_READ });
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    mainButton()?.focus();
    await press(mainButton());

    expect(alertText()).toBe(NOT_READ);
    // the message says to change what the box holds, so it is said there too, and the cursor is put there
    expect(saidAtBox()).toBe(NOT_READ);
    expect(document.activeElement).toBe(box());
    expect(box()?.value).toBe(TYPED);
    expect(signer()?.value).toBe("Dana Reyes");
    expect(words(mainButton())).toBe("Write it");
    expect(mainButton()?.disabled).toBe(false);
    expect(mocks.createGeneration).not.toHaveBeenCalled();
    // the offer the first press made is remembered here and in this browser, with what was sent for it, so a reload
    // cannot make a second either
    expect(stored(KEY.box)?.value).toMatchObject({ text: TYPED, made: MADE, sent: { name: NAME, text: TYPED, box: TYPED } });

    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.updateOfferBasics).toHaveBeenCalledTimes(1);
    // the retry says what it sent the first time and what it is about to add: the server lets it fill the offer in
    // only while the offer still holds that
    expect(mocks.updateOfferBasics).toHaveBeenCalledWith(MADE.offerId, {
      name: NAME,
      setup: expect.objectContaining({ product_sentence: DESCRIPTION }),
      sent: { name: NAME, setup: expect.objectContaining({ product_sentence: DESCRIPTION, speaker_name: "Dana Reyes" }) },
      urls: [SITE],
      text: TYPED,
    });
    expect(mocks.addOfferSources).toHaveBeenCalledTimes(2);
    expect(mocks.addOfferSources.mock.calls.map(([arg]) => [arg.offerId, arg.once, arg.replaces])).toEqual([[MADE.offerId, true, ""], [MADE.offerId, true, TYPED]]);
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId }));
  });

  it("makes a new offer when the one the first press made is no longer this form's to fill in", async () => {
    mocks.addOfferSources.mockResolvedValueOnce({ ok: false, error: NOT_READ });
    // gone, changed on its own page, built out or written from: the server answers that it is not to be touched
    mocks.updateOfferBasics.mockResolvedValueOnce({ ok: true, data: null });
    mocks.createOffer.mockResolvedValueOnce({ ok: true, data: MADE }).mockResolvedValueOnce({ ok: true, data: SECOND });
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledTimes(2);
    // nothing of the first offer rides along: the new one starts clean
    expect(mocks.addOfferSources).toHaveBeenLastCalledWith({ offerId: SECOND.offerId, urls: [SITE], text: TYPED, replaces: "", files: [], once: true });
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: SECOND.offerId }));
  });

  it("starts only the piece again when the piece is what failed", async () => {
    mocks.createGeneration.mockResolvedValueOnce({ ok: false, error: "Viewers cannot change copy in this workspace." });
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());

    expect(alertText()).toBe("Viewers cannot change copy in this workspace.");
    // the offer is saved now: it is a card like any other, picked, and the box has been put away empty
    expect(button(NAME)?.getAttribute("aria-pressed")).toBe("true");
    expect(box()).toBeNull();
    expect(stored(KEY.box)).toBeNull();
    // the piece has not started, so the pick is still kept: a reload now would not lose it
    expect(stored<{ format: string }>(KEY.options)?.value).toEqual({ format: "cold_email" });

    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.updateOfferBasics).not.toHaveBeenCalled();
    expect(mocks.addOfferSources).toHaveBeenCalledTimes(1);
    expect(mocks.createGeneration).toHaveBeenCalledTimes(2);
    expect(mocks.createGeneration.mock.calls.map(([arg]) => arg.offer_id)).toEqual([MADE.offerId, MADE.offerId]);
    expect(stored(KEY.options)).toBeNull();
  });

  it("shows what could not be read as a quiet note and still writes the piece", async () => {
    mocks.addOfferSources.mockResolvedValueOnce({ ok: true, data: { count: 1, unread: [{ kind: "url", label: "clipboard.example.com", reason: "the site refused the request" }], note: "clipboard.example.com could not be read (the site refused the request). The rest was read, and the copy is written from that.", building: true } });
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.toastInfo).toHaveBeenCalledWith("clipboard.example.com could not be read (the site refused the request). The rest was read, and the copy is written from that.", expect.anything());
    expect(alertText()).toBe("");
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
  });

  it("says so in plain words when the connection drops, and loses nothing", async () => {
    mocks.createOffer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    expect(alertText()).toBe(NO_CONNECTION("Write it"));
    expect(button("Reload")).toBeUndefined();
    expect(box()?.value).toBe(TYPED);
    expect(words(mainButton())).toBe("Write it");
  });

  it("finds the offer a press made when its answer was lost, instead of making a second", async () => {
    // the offer was saved, and the connection dropped before the answer came back
    mocks.createOffer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    // asked for by the id the form picked, it is found still holding only what was asked for, and is filled in
    mocks.updateOfferBasics.mockImplementationOnce(async (offerId) => ({ ok: true, data: { offerId, workspaceId: MADE.workspaceId } }));
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    expect(alertText()).toBe(NO_CONNECTION("Write it"));
    const asked = mocks.createOffer.mock.calls[0][0].id;
    expect(asked).toMatch(UUID);
    // the id is kept with the text, so a reload cannot make a second offer either
    expect(stored<{ asked: { offerId: string; name: string } | null }>(KEY.box)?.value.asked).toMatchObject({ offerId: asked, name: NAME });

    leave();
    mount(wizard());
    expect(box()?.value).toBe(TYPED);
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.updateOfferBasics).toHaveBeenCalledWith(asked, {
      name: NAME,
      setup: expect.objectContaining({ product_sentence: DESCRIPTION }),
      sent: { name: NAME, setup: expect.objectContaining({ product_sentence: DESCRIPTION, speaker_name: "Dana Reyes" }) },
      urls: [SITE],
      text: TYPED,
    });
    expect(mocks.addOfferSources).toHaveBeenCalledWith({ offerId: asked, urls: [SITE], text: TYPED, replaces: "", files: [], once: true });
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: asked, format: "cold_email" }));
    expect(stored(KEY.box)).toBeNull();
  });

  it("makes the offer after all when the press whose answer was lost never reached the server", async () => {
    mocks.createOffer.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    // there is no offer by that id to fill in
    mocks.updateOfferBasics.mockResolvedValueOnce({ ok: true, data: null });
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    await press(mainButton());
    const [first, second] = mocks.createOffer.mock.calls.map(([arg]) => arg.id);
    expect(mocks.updateOfferBasics).toHaveBeenCalledTimes(1);
    expect(mocks.updateOfferBasics.mock.calls[0][0]).toBe(first);
    // asked for under a new id: should the first press land late, it cannot be taken for this one
    expect(second).toMatch(UUID);
    expect(second).not.toBe(first);
    expect(mocks.addOfferSources).toHaveBeenCalledTimes(1);
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ offerId: MADE.offerId, replaces: "" }));
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
    expect(stored(KEY.box)).toBeNull();
  });

  it("says to reload, not to press again, when the app was updated under the open page", async () => {
    // what the framework throws on the client for a server action the new version no longer has
    mocks.createOffer.mockRejectedValueOnce(new UnrecognizedActionError('Server Action "abc" was not found on the server.'));
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    expect(alertText()).toBe(APP_UPDATED);
    expect(button("Reload")).toBeDefined();
    // and the promise is kept: the reload brings back the text and the pick
    expect(stored(KEY.box)?.value.text).toBe(TYPED);
    expect(stored<{ format: string }>(KEY.options)?.value).toEqual({ format: "cold_email" });
    expect(words(mainButton())).toBe("Write it");
  });

  it("throws the redirect to the piece on: never shown as an error, never swallowed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.createGeneration.mockImplementationOnce(async () => redirect("/app/generations/abc"));
    const caught: unknown[] = [];
    mount(<Boundary onError={(e) => caught.push(e)}>{wizard()}</Boundary>);
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(mainButton());
    expect(caught).toHaveLength(1);
    expect(isNavigationSignal(caught[0])).toBe(true);
    expect(host.querySelector('[data-testid="boundary"]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(stored(KEY.box)).toBeNull();
    expect(stored(KEY.options)).toBeNull();
  });
});

describe("New copy: documents picked for something new", () => {
  it("uploads a picked document once and hands it on with the rest", async () => {
    mount(wizard());
    type(box(), TYPED);
    await pickDocument();
    expect(host.textContent).toContain("prices.txt");
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(String(mocks.upload.mock.calls[0][0])).toMatch(new RegExp(`^${MADE.workspaceId}/${MADE.offerId}/.+prices\\.txt$`));
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ offerId: MADE.offerId, files: [{ name: "prices.txt", storage_path: mocks.upload.mock.calls[0][0], mime_type: "text/plain" }] }));
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
  });

  it("says a document needs picking again when a reload is advised while it is still only on the page", async () => {
    // the offer and the upload went through; adding the sources never got an answer
    mocks.addOfferSources.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mount(wizard());
    type(box(), TYPED);
    await pickDocument();
    await press(button("Cold email"));
    await press(mainButton());
    // a browser cannot keep a picked file: the reload this message offers would lose it, and it says so
    expect(alertText()).toBe(NO_CONNECTION("Write it") + PICK_AGAIN);
    expect(host.textContent).toContain("prices.txt");

    // pressing again sends the same upload on: nothing goes up twice
    await press(mainButton());
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.addOfferSources).toHaveBeenCalledTimes(2);
    expect(mocks.addOfferSources.mock.calls[1][0].files).toEqual(mocks.addOfferSources.mock.calls[0][0].files);
    expect(mocks.createGeneration).toHaveBeenCalledTimes(1);
  });

  it("says the same after an app update, where the reload is the only way out", async () => {
    mocks.createOffer.mockRejectedValueOnce(new UnrecognizedActionError('Server Action "abc" was not found on the server.'));
    mount(wizard());
    type(box(), TYPED);
    await pickDocument();
    await press(button("Cold email"));
    await press(mainButton());
    expect(alertText()).toBe(APP_UPDATED + PICK_AGAIN);
    expect(button("Reload")).toBeDefined();
  });

  it("does not ask for a document again once the offer holds it", async () => {
    // everything was handed on; only starting the piece never got an answer
    mocks.createGeneration.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    mount(wizard());
    type(box(), TYPED);
    await pickDocument();
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ files: [expect.objectContaining({ name: "prices.txt" })] }));
    // the document is the offer's now: a reload loses nothing, so nothing is asked for again
    expect(alertText()).toBe(NO_CONNECTION("Write it"));
    expect(button(NAME)?.getAttribute("aria-pressed")).toBe("true");

    await press(mainButton());
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.addOfferSources).toHaveBeenCalledTimes(1);
    expect(mocks.createGeneration).toHaveBeenCalledTimes(2);
  });
});

describe("New copy: saved offers, links and Write another", () => {
  it("writes from a saved offer with one pick and one button", async () => {
    mount(wizard({ offers: OFFERS }));
    await press(button("Retainer Launchpad"));
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).not.toHaveBeenCalled();
    expect(mocks.addOfferSources).not.toHaveBeenCalled();
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: "o2", format: "cold_email" }));
  });

  it("asks for an offer when none is picked", async () => {
    mount(wizard({ offers: OFFERS }));
    await press(button("Cold email"));
    await press(mainButton());
    expect(alertText()).toBe("Pick an offer, or choose Something new.");
    expect(mocks.createGeneration).not.toHaveBeenCalled();
  });

  it("opens on the linked offer and the linked kind of piece", async () => {
    mount(wizard({ offers: OFFERS, initialOfferId: "o2", initialFormat: "cold_email" }));
    expect(button("Retainer Launchpad")?.getAttribute("aria-pressed")).toBe("true");
    expect(box()).toBeNull();
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: "o2", format: "cold_email" }));
  });

  it("lets the use-the-offer-as-written choice be changed for a saved offer and for something new", async () => {
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "cold_email" }));
    const tick = () => host.querySelector<HTMLButtonElement>('[role="checkbox"]');
    expect(tick()?.getAttribute("aria-checked")).toBe("true");
    await press(button("Something new"));
    expect(tick()?.getAttribute("aria-checked")).toBe("true");
    await press(tick());
    expect(tick()?.getAttribute("aria-checked")).toBe("false");
    type(box(), TYPED);
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId, skip_offer: false }));
  });

  it("opens Write another on the options, with the previous settings", async () => {
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "email_single", initial: PREVIOUS, fromId: "g1" }));
    expect(field("purpose")?.value).toBe("Launch email to the warm list");
    expect(field("cta")?.value).toBe("Start the trial");
    expect(headings()).toEqual([]);
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: "o1", format: "email_single", purpose: "Launch email to the warm list", length: "longer", cta: "Start the trial", skip_offer: true }));
  });

  it("opens Write another on the first step when its offer is gone, and goes back there to ask for one", async () => {
    mount(wizard({ offers: OFFERS, initialOfferId: "gone", initialFormat: "email_single", initial: { ...PREVIOUS, offer_id: "gone" }, fromId: "g1" }));
    expect(headings()).toEqual(["What are you selling?", "What do you want written?"]);
    await press(mainButton());
    expect(alertText()).toBe("Pick an offer, or choose Something new.");
  });

  it("works the options step for something new too, and comes back to the box when it is still empty", async () => {
    mount(wizard());
    await press(button("Cold email"));
    await press(button("Options"));
    expect(field("purpose")).not.toBeNull();
    type(field("purpose"), "First touch to shop owners");
    await press(mainButton());
    expect(alertText()).toBe(NOTHING_TO_SELL);
    expect(box()).not.toBeNull();
    expect(saidAtBox()).toBe(NOTHING_TO_SELL);
    expect(document.activeElement).toBe(box());
    // what was set on the second step is counted beside its button, so it does not go out unseen
    expect(words(button("Options"))).toBe("Options (1 set)");
    type(box(), TYPED);
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId, format: "cold_email", purpose: "First touch to shop owners" }));
  });

  it("brings the box back on screen when a page could not be read and Write it was pressed on the options step", async () => {
    mocks.addOfferSources.mockResolvedValueOnce({ ok: false, error: NOT_READ });
    mount(wizard());
    type(box(), TYPED);
    await press(button("Cold email"));
    await press(button("Options"));
    expect(box()).toBeNull();
    await press(mainButton());
    // "Paste its text into the box" is said where the box is
    expect(box()?.value).toBe(TYPED);
    expect(saidAtBox()).toBe(NOT_READ);
    expect(document.activeElement).toBe(box());
  });

  it("says, for a cold email, that who it is going to belongs in the purpose", async () => {
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "cold_email" }));
    await press(button("Options"));
    expect(host.textContent).toContain("Say who it is going to and one thing you know about them: the first line is written about them, from what you say here.");
    expect(field("purpose")?.getAttribute("placeholder")).toContain("one thing you know about them");
    await press(button("Back"));
    await press(button("Promotional email"));
    await press(button("Options"));
    expect(host.textContent).not.toContain("Say who it is going to and one thing you know about them");
    expect(field("purpose")?.getAttribute("placeholder")).toContain("What this piece has to do");
  });
});

describe("New copy: the offer a failed try made", () => {
  it("is shown and picked when the visit came for it, and is written from as it stands", async () => {
    // the offer page's own Write copy button, a day after a try that failed here and was finished there
    keep(boxDraft({ made: MADE, sent: SENT }));
    mount(wizard({ offers: [madeOffer()], initialOfferId: MADE.offerId, initialFormat: "cold_email" }));
    expect(button(NAME)?.getAttribute("aria-pressed")).toBe("true");
    expect(box()).toBeNull();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    await press(mainButton());
    expect(mocks.createOffer).not.toHaveBeenCalled();
    expect(mocks.updateOfferBasics).not.toHaveBeenCalled();
    expect(mocks.addOfferSources).not.toHaveBeenCalled();
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId, format: "cold_email" }));
    // the box held exactly what made that offer: it has been handed on, and the kept copy goes with the piece
    expect(stored(KEY.box)).toBeNull();
  });

  it("is shown for Write another too", async () => {
    keep(boxDraft({ made: MADE, sent: SENT }));
    mount(wizard({ offers: [...OFFERS, madeOffer()], initialOfferId: MADE.offerId, initialFormat: "email_single", initial: { ...PREVIOUS, offer_id: MADE.offerId }, fromId: "g1" }));
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId, format: "email_single" }));
  });

  it("is the one being filled in while the box is the way in, so it is not offered as a card beside it", async () => {
    keep(boxDraft({ made: MADE }));
    mount(wizard({ offers: [...OFFERS, madeOffer()] }));
    expect(box()?.value).toBe(TYPED);
    expect(button(NAME)).toBeUndefined();
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).not.toHaveBeenCalled();
    // A copy kept before the form remembered what it sent says so (sent: null). The server then answers that the
    // offer is not this form's to fill in and a new one is made; the stand-in here answers yes, so what is
    // checked is what the screen sends.
    expect(mocks.updateOfferBasics).toHaveBeenCalledWith(MADE.offerId, expect.objectContaining({ sent: null, urls: [SITE], text: TYPED }));
    expect(mocks.addOfferSources).toHaveBeenCalledWith(expect.objectContaining({ offerId: MADE.offerId, once: true }));
  });

  it("is not offered as a card either when it is only known by the id a lost answer left behind", async () => {
    keep(boxDraft({ asked: { offerId: MADE.offerId, name: NAME, setup: SENT.setup } }));
    mount(wizard({ offers: [...OFFERS, madeOffer()] }));
    expect(box()?.value).toBe(TYPED);
    expect(button(NAME)).toBeUndefined();
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).not.toHaveBeenCalled();
    expect(mocks.updateOfferBasics).toHaveBeenCalledWith(MADE.offerId, expect.objectContaining({ sent: { name: NAME, setup: expect.objectContaining({ product_sentence: DESCRIPTION }) } }));
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId }));
  });

  it("leaves the screen with something to type in when it is the only offer there is", () => {
    keep(boxDraft({ made: MADE, sent: SENT }));
    mount(wizard({ offers: [madeOffer()] }));
    expect(box()?.value).toBe(TYPED);
    expect(button(NAME)).toBeUndefined();
    expect(headings()).toEqual(["What do you want written?"]);
  });

  it("can be picked beside the box once it was built out on its own page", async () => {
    keep(boxDraft({ made: MADE, sent: SENT }));
    mount(wizard({ offers: [madeOffer("ready")] }));
    expect(box()?.value).toBe(TYPED);
    await press(button(NAME));
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).not.toHaveBeenCalled();
    expect(mocks.updateOfferBasics).not.toHaveBeenCalled();
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: MADE.offerId }));
  });
});

describe("New copy: what was typed is kept in this browser", () => {
  it("keeps the text as it is typed", () => {
    mount(wizard());
    type(box(), TYPED);
    expect(stored(KEY.box)?.value).toMatchObject({ text: TYPED, signer: null, made: null });
  });

  it("puts it back on the next visit, in front of the user, and says so", () => {
    keep(boxDraft({ signer: "Sam Okafor", details: { reader: "groomers with one shop" } }));
    mount(wizard({ offers: OFFERS }));
    expect(box()?.value).toBe(TYPED);
    expect(signer()?.value).toBe("Sam Okafor");
    // an answer given under the fold is shown, not hidden behind the closed panel
    expect(field("setup-reader")?.value).toBe("groomers with one shop");
    expect(mocks.toastInfo).toHaveBeenCalledWith("What you typed before was put back.", expect.anything());
  });

  it("shows a name kept from the New offer page, so it never goes out unseen", async () => {
    keep(boxDraft({ name: "Clipboard for groomers" }));
    mount(wizard());
    expect(box()?.value).toBe(TYPED);
    // the details open on what was kept, and the name is among them
    expect(field("quick-name")?.value).toBe("Clipboard for groomers");
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledWith(expect.objectContaining({ name: "Clipboard for groomers" }));
  });

  it("empties the form and the kept copy when the notice's Discard is pressed", () => {
    keep(boxDraft({ signer: "Sam Okafor" }));
    mount(wizard());
    discard("What you typed before was put back.");
    expect(box()?.value).toBe("");
    expect(signer()?.value).toBe("Dana Reyes");
    expect(stored(KEY.box)).toBeNull();
  });

  it("puts it back quietly behind Something new when the visit is for a linked offer", async () => {
    keep(boxDraft());
    mount(wizard({ offers: OFFERS, initialOfferId: "o1" }));
    expect(box()).toBeNull();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(words(button("Something new"))).toContain("What you typed is kept here.");
    await press(button("Something new"));
    expect(box()?.value).toBe(TYPED);
    expect(signer()?.value).toBe("Dana Reyes");
  });

  it("keeps what sits in the box when a piece is written from a saved offer, and brings it back out of the way", async () => {
    mount(wizard({ offers: OFFERS }));
    await press(button("Something new"));
    type(box(), TYPED);
    await press(button("Clipboard"));
    await press(button("Cold email"));
    await press(mainButton());
    // the piece is written from the offer he picked: the text in the box makes no offer of its own
    expect(mocks.createOffer).not.toHaveBeenCalled();
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: "o1" }));
    // it is his, so it is kept, marked as left behind
    expect(stored(KEY.box)).toMatchObject({ aside: true, value: { text: TYPED } });

    leave();
    mount(wizard({ offers: OFFERS }));
    // the next visit opens on the saved offers, not on yesterday's text, and says nothing about it
    expect(box()).toBeNull();
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    expect(words(button("Something new"))).toContain("What you typed is kept here.");
    await press(button("Something new"));
    expect(box()?.value).toBe(TYPED);
    // once he works on it again it is his current work: in front on the visit after
    type(box(), `${TYPED} with their hands in the tub`);
    expect(stored(KEY.box)?.aside).toBeUndefined();
  });

  it("keeps its age when it is only looked at: the day runs from the last change, not the last visit", () => {
    const at = Date.now() - 23 * 60 * 60_000;
    keep(boxDraft(), { at });
    mount(wizard());
    expect(box()?.value).toBe(TYPED);
    expect(stored(KEY.box)?.at).toBe(at);
    leave();
    mount(wizard());
    expect(stored(KEY.box)?.at).toBe(at);
    type(box(), `${TYPED} with their hands in the tub`);
    expect(stored(KEY.box)!.at).toBeGreaterThan(at);
  });

  it("drops what is more than a day old, and anything that is not what this screen wrote", () => {
    keep(boxDraft(), { at: Date.now() - 25 * 60 * 60_000 });
    mount(wizard());
    expect(box()?.value).toBe("");
    expect(window.localStorage.getItem(KEY.box)).toBeNull();
    leave();
    window.localStorage.setItem(KEY.box, "{not json");
    mount(wizard());
    expect(box()?.value).toBe("");
    expect(window.localStorage.getItem(KEY.box)).toBeNull();
  });

  it("belongs to the account and the workspace it was typed in", () => {
    const mine = draftKey("user-1:ws-1", "offer");
    const theirs = draftKey("user-2:ws-1", "offer");
    const old = draftKey("user-9:ws-9", "offer");
    keep(boxDraft(), { key: mine });
    keep(boxDraft({ text: "Somebody else's offer, typed long ago" }), { key: old, at: Date.now() - 25 * 60 * 60_000 });
    // the next account on this browser, in the same workspace
    mount(wizard({ draftScope: "user-2:ws-1" }));
    expect(box()?.value).toBe("");
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    type(box(), "Bookkeeping for candle shops that sell at markets");
    expect(stored(theirs)?.value.text).toBe("Bookkeeping for candle shops that sell at markets");
    // the first account's copy is untouched and waits for it; a copy past its day goes, whoever typed it
    expect(stored(mine)?.value.text).toBe(TYPED);
    expect(window.localStorage.getItem(old)).toBeNull();
    leave();
    // the same person in another workspace gets nothing either
    mount(wizard({ draftScope: "user-1:ws-2" }));
    expect(box()?.value).toBe("");
    leave();
    mount(wizard({ draftScope: "user-1:ws-1" }));
    expect(box()?.value).toBe(TYPED);
  });

  it("works with storage switched off", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage is off");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is off");
    });
    mount(wizard());
    type(box(), TYPED);
    expect(box()?.value).toBe(TYPED);
  });
});

describe("New copy: the pick and the options are kept too", () => {
  interface KeptOptions {
    format?: string;
    purpose?: string;
    deadline?: string;
  }

  it("keeps the pick and what is set on the second step, and puts them back after a reload", async () => {
    mount(wizard({ offers: OFFERS }));
    await press(button("Clipboard"));
    await press(button("Cold email"));
    await press(button("Options"));
    type(field("purpose"), "First touch to shop owners");
    type(field("deadline"), "Friday 5pm");
    expect(stored<KeptOptions>(KEY.options)?.value).toEqual({ format: "cold_email", purpose: "First touch to shop owners", deadline: "Friday 5pm" });

    // the reload an app update forces
    leave();
    mount(wizard({ offers: OFFERS }));
    // what came back on the second step is out of sight, so it is said out loud and counted beside its button
    expect(notice(OPTIONS_BACK)).toBeDefined();
    expect(words(button("Options"))).toBe("Options (2 set)");
    await press(button("Clipboard"));
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: "o1", format: "cold_email", purpose: "First touch to shop owners", deadline: "Friday 5pm" }));
    // the piece has started: nothing of it rides along on the next one
    expect(stored(KEY.options)).toBeNull();
  });

  it("puts the options back to how the page opened when the notice's Discard is pressed", () => {
    keep({ format: "cold_email", purpose: "First touch to shop owners", deadline: "Friday 5pm" }, { key: KEY.options });
    mount(wizard({ offers: OFFERS }));
    expect(words(button("Options"))).toBe("Options (2 set)");
    discard(OPTIONS_BACK);
    expect(words(button("Options"))).toBe("Options");
    expect(stored(KEY.options)).toBeNull();
  });

  it("says nothing when only the pick came back: it is on screen", () => {
    keep({ format: "cold_email" }, { key: KEY.options });
    mount(wizard({ offers: OFFERS }));
    expect(notice(OPTIONS_BACK)).toBeUndefined();
    expect(words(button("Options"))).toBe("Options");
  });

  it("lets a kind of piece named in the page's address win over a kept pick", async () => {
    keep({ format: "sales_letter", deadline: "Friday 5pm" }, { key: KEY.options });
    mount(wizard({ offers: OFFERS, initialFormat: "cold_email" }));
    await press(button("Clipboard"));
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ format: "cold_email", deadline: "Friday 5pm" }));
  });

  it("keeps what was set on a visit for one offer apart from every other visit", async () => {
    // the offer page's Write copy button, then the options step
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "cold_email" }));
    await press(button("Options"));
    type(field("purpose"), "First touch to shop owners");
    expect(stored<KeptOptions>(draftKey("local", "options:offer:o1"))?.value).toEqual({ purpose: "First touch to shop owners" });
    expect(stored(KEY.options)).toBeNull();
    leave();
    // another offer's button: nothing set for the first rides along
    mount(wizard({ offers: OFFERS, initialOfferId: "o2", initialFormat: "cold_email" }));
    expect(notice(OPTIONS_BACK)).toBeUndefined();
    expect(words(button("Options"))).toBe("Options");
    leave();
    // a visit that came for nothing in particular: the same
    mount(wizard({ offers: OFFERS }));
    expect(notice(OPTIONS_BACK)).toBeUndefined();
    leave();
    // the reload of the first visit: it is back, and said
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "cold_email" }));
    expect(notice(OPTIONS_BACK)).toBeDefined();
    expect(words(button("Options"))).toBe("Options (1 set)");
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ offer_id: "o1", purpose: "First touch to shop owners" }));
    expect(stored(draftKey("local", "options:offer:o1"))).toBeNull();
  });

  it("never lays a copy kept by another visit over the settings of a piece being written again", async () => {
    keep({ purpose: "Yesterday's purpose", deadline: "Friday 5pm" }, { key: KEY.options });
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "email_single", initial: PREVIOUS, fromId: "g1" }));
    expect(field("purpose")?.value).toBe("Launch email to the warm list");
    expect(field("deadline")?.value).toBe("");
    expect(notice(OPTIONS_BACK)).toBeUndefined();
    // what is changed on top of that piece's settings is kept under that piece, and only what was changed
    type(field("deadline"), "Sunday midnight");
    expect(stored<KeptOptions>(draftKey("local", "options:g1"))?.value).toEqual({ deadline: "Sunday midnight" });
    expect(stored<KeptOptions>(KEY.options)?.value).toEqual({ purpose: "Yesterday's purpose", deadline: "Friday 5pm" });
    leave();
    mount(wizard({ offers: OFFERS, initialOfferId: "o1", initialFormat: "email_single", initial: PREVIOUS, fromId: "g1" }));
    expect(field("purpose")?.value).toBe("Launch email to the warm list");
    expect(field("deadline")?.value).toBe("Sunday midnight");
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ purpose: "Launch email to the warm list", deadline: "Sunday midnight" }));
    expect(stored(draftKey("local", "options:g1"))).toBeNull();
  });

  it("drops a kept value that is no longer a choice", async () => {
    keep({ format: "not_a_format", length: "enormous", manner: "nobody", voice: "a-voice-that-was-deleted", awareness: "psychic", sequence_type: "chain_letter", purpose: 7 }, { key: KEY.options });
    mount(wizard({ offers: OFFERS }));
    expect(notice(OPTIONS_BACK)).toBeUndefined();
    await press(button("Clipboard"));
    await press(button("Cold email"));
    await press(mainButton());
    expect(mocks.createGeneration).toHaveBeenCalledWith(expect.objectContaining({ format: "cold_email", purpose: "", length: "standard", manner: "", awareness: "", voice_profile_id: null }));
  });
});

describe("New offer", () => {
  it("is the same box, who signs, and the rest closed under More details", async () => {
    mount(<NewOfferForm signerDefault="Dana Reyes" />);
    expect(box()).not.toBeNull();
    expect(document.activeElement).toBe(box());
    expect(signer()?.value).toBe("Dana Reyes");
    // the eight-question grid and the three source inputs are gone from the default view
    expect(host.textContent).not.toContain("Before we write");
    expect(host.querySelector("#urls")).toBeNull();
    expect(host.querySelector("#setup-product")).toBeNull();
    expect(host.querySelector("#setup-reader")).toBeNull();
    expect(host.querySelector("#quick-name")).toBeNull();
    await press(button("More details (optional)"));
    for (const id of ["quick-name", "setup-role", "setup-reader", "setup-lead", "setup-leave-out", "setup-refund", "setup-proof"]) expect(host.querySelector(`#${id}`), id).not.toBeNull();
    expect(host.querySelector('input[type="file"]')).not.toBeNull();
  });

  it("asks for a link or a description and sends nothing without one", async () => {
    mount(<NewOfferForm />);
    await press(mainButton());
    expect(alertText()).toBe(NOTHING_TO_SELL);
    expect(mocks.createOffer).not.toHaveBeenCalled();
  });

  it("makes the offer, adds the sources and goes to the offer, with the name from More details when one is given", async () => {
    mount(<NewOfferForm signerDefault="Dana Reyes" />);
    type(box(), TYPED);
    await press(button("More details (optional)"));
    type(field("quick-name"), "Clipboard for groomers");
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledWith({ id: expect.stringMatching(UUID), name: "Clipboard for groomers", firstUrl: SITE, setup: expect.objectContaining({ product_sentence: DESCRIPTION, speaker_name: "Dana Reyes" }) });
    expect(mocks.submitOfferSources).toHaveBeenCalledWith({ offerId: MADE.offerId, urls: [SITE], text: TYPED, replaces: "", files: [], once: true });
    expect(mocks.createOffer.mock.invocationCallOrder[0]).toBeLessThan(mocks.submitOfferSources.mock.invocationCallOrder[0]);
    // only the answer that the offer is made sends the page there and lets the kept copy go
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith(`/app/offers/${MADE.offerId}`);
    expect(alertText()).toBe("");
    expect(words(mainButton())).toBe("Opening your offer");
    expect(mainButton()?.disabled).toBe(true);
    expect(stored(KEY.box)).toBeNull();
  });

  it("shows what could not be read as a quiet note and still goes to the offer", async () => {
    mocks.submitOfferSources.mockResolvedValueOnce({ ok: true, data: { count: 1, unread: [], note: "clipboard.example.com was read, but it gave back only 12 words. The copy leans on the rest.", building: true } });
    mount(<NewOfferForm />);
    type(box(), TYPED);
    await press(mainButton());
    expect(mocks.toastInfo).toHaveBeenCalledWith("clipboard.example.com was read, but it gave back only 12 words. The copy leans on the rest.", expect.anything());
    expect(router.push).toHaveBeenCalledWith(`/app/offers/${MADE.offerId}`);
  });

  it("keeps everything typed when nothing could be read, and the next press fills in the same offer", async () => {
    mocks.submitOfferSources.mockResolvedValueOnce({ ok: false, error: NOT_READ });
    mount(<NewOfferForm signerDefault="Dana Reyes" />);
    type(box(), SITE);
    await press(mainButton());
    expect(alertText()).toBe(NOT_READ);
    expect(box()?.value).toBe(SITE);
    expect(words(mainButton())).toBe("Create offer");
    expect(router.push).not.toHaveBeenCalled();
    expect(stored(KEY.box)?.value).toMatchObject({ text: SITE, made: MADE });
    // the user does what the message says: describes it in a sentence
    type(box(), TYPED);
    await press(mainButton());
    expect(mocks.createOffer).toHaveBeenCalledTimes(1);
    expect(mocks.updateOfferBasics).toHaveBeenCalledWith(MADE.offerId, {
      name: NAME,
      setup: expect.objectContaining({ product_sentence: DESCRIPTION }),
      sent: { name: "clipboard.example.com", setup: expect.objectContaining({ product_sentence: "", speaker_name: "Dana Reyes" }) },
      urls: [SITE],
      text: TYPED,
    });
    expect(mocks.submitOfferSources).toHaveBeenCalledTimes(2);
    // the first try sent a link and no words, so there is no earlier description to replace
    expect(mocks.submitOfferSources).toHaveBeenLastCalledWith({ offerId: MADE.offerId, urls: [SITE], text: TYPED, replaces: "", files: [], once: true });
    expect(router.push).toHaveBeenCalledWith(`/app/offers/${MADE.offerId}`);
  });

  it("keeps the kept copy when the answer is a redirect somewhere else, and throws the redirect on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // signed out in another tab: the action is answered with a redirect to the sign-in page, not with the offer
    mocks.submitOfferSources.mockImplementationOnce(async () => redirect("/login"));
    const caught: unknown[] = [];
    mount(<Boundary onError={(e) => caught.push(e)}><NewOfferForm /></Boundary>);
    type(box(), TYPED);
    await press(mainButton());
    expect(caught).toHaveLength(1);
    expect(isNavigationSignal(caught[0])).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(router.push).not.toHaveBeenCalled();
    // what he typed, and the offer already made for it, are there when he is back
    expect(stored(KEY.box)?.value).toMatchObject({ text: TYPED, made: MADE });
  });

  it("keeps the kept copy when the call gets no answer at all", async () => {
    mocks.submitOfferSources.mockResolvedValueOnce(undefined as never);
    mount(<NewOfferForm />);
    type(box(), TYPED);
    await press(mainButton());
    expect(alertText()).toBe(NO_CONNECTION("Create offer"));
    expect(router.push).not.toHaveBeenCalled();
    expect(stored(KEY.box)?.value).toMatchObject({ text: TYPED, made: MADE });
  });

  it("says to reload when the app was updated under the open page", async () => {
    mocks.createOffer.mockRejectedValueOnce(new UnrecognizedActionError('Server Action "abc" was not found on the server.'));
    mount(<NewOfferForm />);
    type(box(), TYPED);
    await press(mainButton());
    expect(alertText()).toBe(APP_UPDATED);
    expect(button("Reload")).toBeDefined();
    expect(stored(KEY.box)?.value.text).toBe(TYPED);
    expect(words(mainButton())).toBe("Create offer");
  });

  it("has what was typed here waiting on New copy, in front, as its link says", () => {
    mount(<NewOfferForm signerDefault="Dana Reyes" draftScope="user-1:ws-1" />);
    type(box(), TYPED);
    type(signer(), "Sam Okafor");
    expect(host.textContent).toContain("what you typed here is there too");
    expect(host.querySelector('a[href="/app/generations/new"]')).not.toBeNull();
    leave();
    mount(wizard({ offers: OFFERS, draftScope: "user-1:ws-1" }));
    expect(box()?.value).toBe(TYPED);
    expect(signer()?.value).toBe("Sam Okafor");
  });

  it("and the other way round", () => {
    mount(wizard({ draftScope: "user-1:ws-1" }));
    type(box(), TYPED);
    leave();
    mount(<NewOfferForm signerDefault="Dana Reyes" draftScope="user-1:ws-1" />);
    expect(box()?.value).toBe(TYPED);
  });
});
