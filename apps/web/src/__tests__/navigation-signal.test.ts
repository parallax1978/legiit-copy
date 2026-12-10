import { describe, expect, it } from "vitest";
import { notFound, redirect } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { didNotGoThrough, didNotGoThroughNothingKept, isNavigationSignal, isStaleAppError, staleAppMessage, staleAppMessageNothingKept } from "@/lib/navigation-signal";

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  return undefined;
}

describe("isNavigationSignal", () => {
  it("knows the error a redirect throws, so a catch can throw it on", () => {
    const e = thrownBy(() => redirect("/app/generations/abc"));
    expect(e).toBeInstanceOf(Error);
    expect(isNavigationSignal(e)).toBe(true);
  });

  it("knows a not-found the same way", () => {
    expect(isNavigationSignal(thrownBy(() => notFound()))).toBe(true);
  });

  it("finds a redirect wrapped as the cause of another error", () => {
    const inner = thrownBy(() => redirect("/app"));
    expect(isNavigationSignal(new Error("wrapped", { cause: inner }))).toBe(true);
  });

  it("leaves a real failure alone", () => {
    expect(isNavigationSignal(new Error("Failed to fetch"))).toBe(false);
    expect(isNavigationSignal("boom")).toBe(false);
    expect(isNavigationSignal(undefined)).toBe(false);
    expect(isNavigationSignal({ digest: "SOMETHING_ELSE" })).toBe(false);
  });
});

describe("isStaleAppError", () => {
  it("knows the error the framework throws for a server action the new version no longer has", () => {
    expect(isStaleAppError(new UnrecognizedActionError('Server Action "abc" was not found on the server.'))).toBe(true);
  });

  it("knows it by name too, when it comes from another copy of the framework's class", () => {
    const other = new Error("Server Action was not found");
    other.name = "UnrecognizedActionError";
    expect(isStaleAppError(other)).toBe(true);
    expect(isStaleAppError({ name: "UnrecognizedActionError" })).toBe(true);
  });

  it("is not a dropped connection, a redirect or anything else", () => {
    expect(isStaleAppError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isStaleAppError(thrownBy(() => redirect("/login")))).toBe(false);
    expect(isStaleAppError("UnrecognizedActionError")).toBe(false);
    expect(isStaleAppError(null)).toBe(false);
    expect(isStaleAppError(undefined)).toBe(false);
  });

  it("is not taken for a navigation, so it is shown and not thrown on", () => {
    expect(isNavigationSignal(new UnrecognizedActionError("gone"))).toBe(false);
  });
});

describe("what a screen says when a call never got an answer", () => {
  it("says to reload after an app update, and only promises what the reload keeps", () => {
    expect(staleAppMessage()).toBe("The app was updated while this page was open. Reload the page; what you typed comes back.");
    // a browser cannot keep a picked file
    expect(staleAppMessage(true)).toBe("The app was updated while this page was open. Reload the page; what you typed comes back. Documents need picking again.");
  });

  it("names the button to press again otherwise, and the reload as the way out when that keeps failing", () => {
    expect(didNotGoThrough("Write it")).toBe("That did not go through. Nothing you typed is lost. Check your connection and press Write it again. If it keeps failing, reload the page; what you typed comes back.");
    expect(didNotGoThrough("Create offer")).toContain("press Create offer again");
    expect(didNotGoThrough("Write it", true)).toMatch(/what you typed comes back\. Documents need picking again\.$/);
  });

  it("says to copy first on a form that keeps no copy of what it holds", () => {
    expect(staleAppMessageNothingKept(true)).toBe("The app was updated while this page was open. Copy what you typed, reload the page, then add it again.");
    expect(staleAppMessageNothingKept(false)).toBe("The app was updated while this page was open. Reload the page, then add it again.");
    expect(didNotGoThroughNothingKept(true)).toBe("That did not go through. Nothing here is lost. Check your connection and try again. If it keeps failing, copy what you typed, reload the page and add it again.");
    expect(didNotGoThroughNothingKept(false)).toBe("That did not go through. Nothing here is lost. Check your connection and try again. If it keeps failing, reload the page and add it again.");
    // never the promise only a kept copy can keep
    for (const m of [staleAppMessageNothingKept(true), staleAppMessageNothingKept(false), didNotGoThroughNothingKept(true), didNotGoThroughNothingKept(false)]) expect(m).not.toContain("comes back");
  });
});
