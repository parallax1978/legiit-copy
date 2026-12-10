/**
 * The Add sources dialog on an offer's page, with the server action replaced by a stand-in. The dialog keeps no copy
 * of what it holds, so what is checked is what it says when a press gets no answer: after an app update it says to
 * copy what was typed before the reload that empties it, a dropped connection says the same way out, a redirect is
 * not reported as a failure, and whatever happens short of success the dialog stays open with everything in it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { toast } from "sonner";
import { AddSourcesDialog } from "@/components/offers/sources-panel";
import { addOfferSources } from "@/lib/actions/offers";

/** The app router's own navigation, which a page has and a test does not. Everything else of the module is the real one. */
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...(await original<typeof import("next/navigation")>()), useRouter: () => router }));
vi.mock("sonner", () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }));
vi.mock("@/lib/actions/offers", () => ({ addOfferSources: vi.fn(), deleteSource: vi.fn(), retrySource: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({ createClient: vi.fn() }));

const add = vi.mocked(addOfferSources);
const said = { error: vi.mocked(toast.error), success: vi.mocked(toast.success) };
const DESCRIPTION = "A booking page for dog groomers who miss calls";
const SITE = "https://clipboard.example.com";

let host: HTMLDivElement;
let root: Root | null = null;

const tick = () => new Promise((r) => setTimeout(r, 0));
/** A click, and every step it sets off, run to the end. */
async function press(el: Element | null | undefined) {
  if (!el) throw new Error("nothing to press");
  await act(async () => {
    (el as HTMLElement).click();
    for (let i = 0; i < 8; i++) await tick();
  });
}
function type(el: Element | null, value: string) {
  if (!(el instanceof HTMLTextAreaElement)) throw new Error("nothing to type in");
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const words = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
// the dialog is drawn outside the page's own root, at the end of the document
const button = (startsWith: string) => [...document.body.querySelectorAll("button")].find((b) => words(b).startsWith(startsWith));
const field = (id: string) => document.body.querySelector<HTMLTextAreaElement>(`#${id}`);

/** The dialog opened from its button on the offer's page. */
async function open() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<AddSourcesDialog offerId="11111111-1111-4111-8111-111111111111" workspaceId="ws-1" />));
  await press(button("Add sources"));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  add.mockReset();
});

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
});

describe("Add sources", () => {
  it("sends what was typed, says what was read and closes", async () => {
    add.mockResolvedValue({ ok: true, data: { count: 2, unread: [], note: null, building: true } });
    await open();
    type(field("urls"), SITE);
    type(field("text"), DESCRIPTION);
    await press(button("Add and re-extract"));
    expect(add).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledWith({ offerId: "11111111-1111-4111-8111-111111111111", urls: [SITE], text: DESCRIPTION, files: [] });
    expect(said.success).toHaveBeenCalledWith("2 sources read. The brief is being rebuilt from all the sources.");
    expect(said.error).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalled();
    expect(field("text")).toBeNull();
  });

  it("stays open with everything in it when nothing could be read, and says why", async () => {
    const reason = "That page could not be read (the site refused the request). Paste its text into the box or describe the offer in a sentence.";
    add.mockResolvedValue({ ok: false, error: reason });
    await open();
    type(field("urls"), SITE);
    await press(button("Add and re-extract"));
    expect(said.error.mock.calls[0]?.[0]).toBe(reason);
    expect(said.success).not.toHaveBeenCalled();
    expect(field("urls")?.value).toBe(SITE);
    expect(button("Add and re-extract")?.disabled).toBe(false);
  });

  it("says to copy what was typed before reloading when the app was updated under the open page", async () => {
    add.mockRejectedValue(new UnrecognizedActionError('Server Action "abc" was not found on the server.'));
    await open();
    type(field("text"), DESCRIPTION);
    await press(button("Add and re-extract"));
    // pressing again can never work, and the reload that does work empties this dialog
    expect(said.error.mock.calls[0]?.[0]).toBe("The app was updated while this page was open. Copy what you typed, reload the page, then add it again.");
    expect(said.error.mock.calls[0]?.[0]).not.toMatch(/connection|press|try again/i);
    expect(field("text")?.value).toBe(DESCRIPTION);
    expect(button("Add and re-extract")?.disabled).toBe(false);
  });

  it("says the way out when a press never gets an answer", async () => {
    add.mockRejectedValue(new TypeError("Failed to fetch"));
    await open();
    type(field("text"), DESCRIPTION);
    await press(button("Add and re-extract"));
    expect(said.error.mock.calls[0]?.[0]).toBe("That did not go through. Nothing here is lost. Check your connection and try again. If it keeps failing, copy what you typed, reload the page and add it again.");
    // the framework's own words for the failure are never shown
    expect(JSON.stringify(said.error.mock.calls)).not.toMatch(/failed to fetch/i);
    expect(field("text")?.value).toBe(DESCRIPTION);
  });

  it("does not report a redirect as a failure", async () => {
    // signed out in another tab: the action ends in a redirect, which arrives as a thrown error
    add.mockImplementation(async () => redirect("/login"));
    await open();
    type(field("text"), DESCRIPTION);
    await press(button("Add and re-extract"));
    expect(add).toHaveBeenCalledTimes(1);
    expect(said.error).not.toHaveBeenCalled();
    expect(said.success).not.toHaveBeenCalled();
  });
});
