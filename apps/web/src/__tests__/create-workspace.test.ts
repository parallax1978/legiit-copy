import { beforeEach, describe, expect, it, vi } from "vitest";

/** The framework's redirect never returns: it throws, and the page goes where it says. */
const redirect = vi.fn((to: string) => {
  throw new Error(`redirect to ${to}`);
});
const cookieSet = vi.fn();
const insert = vi.fn();

vi.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: cookieSet }) }));
vi.mock("@/lib/auth", () => ({ WS_COOKIE: "workspace", WS_COOKIE_OPTS: {}, requireUser: async () => ({ id: "user-1" }) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      insert: (row: unknown) => {
        insert(row);
        return { select: () => ({ single: async () => ({ data: { id: "ws-new" }, error: null }) }) };
      },
    }),
  }),
}));

import { createWorkspace } from "@/lib/actions/workspace";

/** Submits the form with these fields and says where the browser was sent. */
async function landsOn(fields: Record<string, string>): Promise<string | undefined> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  await expect(createWorkspace(form)).rejects.toThrow(/^redirect to /);
  return redirect.mock.calls.at(-1)?.[0];
}

describe("Creating a workspace", () => {
  beforeEach(() => {
    redirect.mockClear();
    cookieSet.mockClear();
    insert.mockClear();
  });

  it("opens a first workspace, made on the onboarding page, on the screen that writes from it", async () => {
    expect(await landsOn({ name: "My workspace", return_to: "/app/onboarding", next: "/app/generations/new" })).toBe("/app/generations/new");
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ name: "My workspace", created_by: "user-1" }));
    expect(cookieSet).toHaveBeenCalledWith("workspace", "ws-new", {});
  });

  it("goes to the dashboard when no next page is named, as from Settings, and never off the site", async () => {
    expect(await landsOn({ name: "Client A", return_to: "/app/settings/workspaces/new" })).toBe("/app");
    expect(await landsOn({ name: "Client A", next: "https://example.com/" })).toBe("/app");
    expect(await landsOn({ name: "Client A", next: "//example.com" })).toBe("/app");
  });

  it("sends an empty name back to the form it came from, and makes nothing", async () => {
    expect(await landsOn({ name: "  ", return_to: "/app/onboarding", next: "/app/generations/new" })).toBe("/app/onboarding?error=name");
    expect(insert).not.toHaveBeenCalled();
  });
});
