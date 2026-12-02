// Shared Beeper Test Connection / Sync probe interpretation.
// GET /v1/info is Desktop discovery ("use before authentication setup") and
// can return 200 even when the token is dead. Chat/account routes 401.

export type BeeperAuthProbe =
  | { kind: "healthy" }
  | { kind: "expired" }
  | { kind: "bad_response"; status: number }
  | { kind: "unreachable" };

export function isAuthDeniedStatus(status: number): boolean {
  return status === 401 || status === 403;
}

export type BeeperSavedConfig = {
  base_url?: string;
  access_token?: string;
};

/**
 * Rows must be newest first. A newer row that only got a health-check
 * timestamp, with no Funnel URL, must not hide the row that has the URL.
 */
export function pickBeeperConnectionConfig(
  rows: Array<BeeperSavedConfig | null | undefined>
): BeeperSavedConfig {
  const configs = rows.filter((row): row is BeeperSavedConfig => Boolean(row));
  const withBoth = configs.find((row) => row.base_url?.trim() && row.access_token?.trim());
  if (withBoth) return withBoth;
  const withUrl = configs.find((row) => row.base_url?.trim());
  if (withUrl) return withUrl;
  const withToken = configs.find((row) => row.access_token?.trim());
  return withToken ?? {};
}

/** True for Desktop on this machine; Funnel / Cloudflare need longer waits. */
export function isLocalBeeperBase(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

/** Soft-skip Sync copy when Desktop / Funnel will not answer in time. */
export function beeperUnavailableMessage(opts: {
  baseUrl: string;
  timedOut?: boolean;
}): string {
  const base = opts.baseUrl.replace(/\/$/, "") || "Beeper Desktop";
  if (opts.timedOut) {
    return `No Beeper data synced (timed out reaching ${base}). Keep Beeper Desktop open on the Mac Mini, leave Tailscale Funnel up, and stop the Mac from sleeping.`;
  }
  return `No Beeper data synced (couldn’t reach ${base}). Keep Beeper Desktop open and Tailscale Funnel up, or paste the Funnel URL in Settings → Beeper.`;
}

/**
 * Hard wall-clock budget for Beeper Sync over Funnel.
 * Interactive Sync (server action) must finish and write sync_log before the
 * platform kills the request — otherwise Beeper stays "running" with no log row
 * while Test Connection still looks fine.
 */
export function beeperSyncDeadlines(opts?: {
  now?: number;
  budgetMs?: number;
  reserveMs?: number;
}): {
  budgetMs: number;
  deadlineAt: number;
  fetchDeadlineAt: number;
} {
  const now = opts?.now ?? Date.now();
  const budgetMs = Math.max(
    15_000,
    Math.min(240_000, opts?.budgetMs ?? 55_000)
  );
  const reserveMs = Math.max(
    3_000,
    Math.min(30_000, opts?.reserveMs ?? 10_000)
  );
  const fetchWindow = Math.max(10_000, budgetMs - reserveMs);
  return {
    budgetMs,
    deadlineAt: now + budgetMs,
    fetchDeadlineAt: now + fetchWindow,
  };
}

/** True when Sync should stop opening more Beeper chats and flush what it has. */
export function beeperSyncPastDeadline(deadlineAt: number, now = Date.now()): boolean {
  return now >= deadlineAt;
}

/** Reject Sync-toast paste-ins and other non-token junk before fetch. */
export function describeBeeperTokenProblem(token: string): string | null {
  const value = token.trim();
  if (!value) return "Paste a Desktop API access token.";
  // People paste the Sync failure toast into the token field. That string
  // includes a unicode arrow and makes fetch throw "couldn't reach…".
  if (
    /failed:\s*beeper|beeper api\s*401|token expired|hit test connection|approved connections/i.test(
      value
    )
  ) {
    return "That looks like a Sync error message, not a Beeper token. In Beeper Desktop → Settings → Integrations → Approved connections, create a new token and paste only that token here.";
  }
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 255) {
      return "That token has invalid characters (often from pasting an error toast). Create a new Desktop API token in Beeper and paste only the token.";
    }
  }
  if (/\s/.test(value)) {
    return "Beeper tokens don’t contain spaces. Paste only the token from Approved connections.";
  }
  return null;
}

/**
 * `null` status = network/timeout (never got an HTTP code).
 * Info 200 + accounts 401 is the false-green Test Connection case.
 */
export function interpretBeeperAuthStatuses(
  infoStatus: number | null,
  accountsStatus: number | null
): BeeperAuthProbe {
  if (infoStatus == null) return { kind: "unreachable" };
  if (isAuthDeniedStatus(infoStatus)) return { kind: "expired" };
  if (infoStatus < 200 || infoStatus >= 300) {
    return { kind: "bad_response", status: infoStatus };
  }
  if (accountsStatus == null) return { kind: "unreachable" };
  if (isAuthDeniedStatus(accountsStatus)) return { kind: "expired" };
  if (accountsStatus < 200 || accountsStatus >= 300) {
    return { kind: "bad_response", status: accountsStatus };
  }
  return { kind: "healthy" };
}
