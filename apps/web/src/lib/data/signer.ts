import { createClient } from "@/lib/supabase/server";
import { getUser } from "@/lib/auth";
import { lastSignerFrom, signerDefault } from "@/lib/signer";

/**
 * The name "Signed by" starts with on the one-box screens. lib/signer.ts decides; this loads what it decides from:
 * the user's own profile name (read the way the dashboard reads it) and the name copy was last signed with in this
 * workspace (only when the recent offers agree on it). Never throws: a default is a convenience, and the page loads without it.
 */
export async function getSignerDefault(workspaceId: string): Promise<string> {
  try {
    const user = await getUser();
    if (!user) return "";
    const supabase = await createClient();
    const [{ data: profile }, { data: recent }] = await Promise.all([
      supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
      supabase.from("offers").select("setup").eq("workspace_id", workspaceId).order("updated_at", { ascending: false }).limit(20),
    ]);
    return signerDefault({
      profileName: profile?.full_name ?? (user.user_metadata?.full_name as string | undefined) ?? null,
      email: user.email ?? null,
      lastSigner: lastSignerFrom((recent ?? []).map((o) => o.setup)),
    });
  } catch {
    return "";
  }
}
