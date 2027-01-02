import "server-only";

type TokenConfig = { access_token?: string };

type ConnectionRow = {
  user_id?: string | null;
  status?: string | null;
  config?: TokenConfig | null;
};

/**
 * Settings key first, then the named env var.
 * Same selection as Granola: prefer the JasonOS owner's row, then a
 * connected row, and skip empty rows so a newer blank row cannot hide a key.
 */
export async function resolveStoredApiKey(
  serviceName: string,
  envName: string
): Promise<string | null> {
  try {
    const { createPublicServiceRoleClient } = await import("@/lib/supabase/server");
    const sb = createPublicServiceRoleClient();
    const { data } = await sb
      .from("service_connections")
      .select("user_id, status, config, updated_at")
      .eq("service_name", serviceName)
      .order("updated_at", { ascending: false });

    const withToken = ((data ?? []) as ConnectionRow[])
      .map((row) => ({
        userId: row.user_id ?? null,
        status: row.status ?? null,
        token: row.config?.access_token?.trim() || null,
      }))
      .filter(
        (row): row is { userId: string | null; status: string | null; token: string } =>
          Boolean(row.token)
      );

    if (withToken.length) {
      let ownerId: string | null = null;
      try {
        const { resolveJasonosOwnerUserId } = await import("@/lib/integrations/owner");
        ownerId = await resolveJasonosOwnerUserId();
      } catch {
        ownerId = null;
      }
      const ownerHit = ownerId ? withToken.find((row) => row.userId === ownerId) : null;
      if (ownerHit) return ownerHit.token;
      const connected = withToken.find((row) => row.status === "connected");
      return (connected ?? withToken[0])!.token;
    }
  } catch {
    // Settings may be unreachable. Fall through to the env key.
  }
  return process.env[envName]?.trim() || null;
}
