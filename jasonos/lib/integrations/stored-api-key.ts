import "server-only";

type TokenConfig = { access_token?: string };

/** Settings key first, then the named Vercel env var. Never logs the value. */
export async function resolveStoredApiKey(
  serviceName: string,
  envName: string
): Promise<string | null> {
  try {
    const { createPublicServiceRoleClient } = await import("@/lib/supabase/server");
    const sb = createPublicServiceRoleClient();
    const { data } = await sb
      .from("service_connections")
      .select("config")
      .eq("service_name", serviceName)
      .order("updated_at", { ascending: false });
    for (const row of data ?? []) {
      const token = ((row.config ?? {}) as TokenConfig).access_token?.trim();
      if (token) return token;
    }
  } catch {
    // Fall through to the env var when Settings cannot be read.
  }
  return process.env[envName]?.trim() || null;
}
