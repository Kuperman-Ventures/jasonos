// Gmail deep-link builder + normalizer.
//
// Working form (tested Dec 8):
//   https://mail.google.com/mail/?authuser=<email>#all/<threadId>
// with `@` left unencoded in the account. The older
// `/mail/u/<email or index>/#...` form returns Gmail's "Temporary Error"
// page (with `@` or `%40` in the path).
//
// `#all/<id>` resolves the conversation wherever it lives (inbox, archive,
// or a label). Single-view hashes (`#inbox/`, `#label/.../`, etc.) are
// promoted to `#all/` for the same reason.
//
// Use `gmailThreadUrl()` when building our own links, and `normalizeGmailUrl()`
// to repair links authored elsewhere (e.g. the Morning Brief publisher).

// The primary mailbox the Morning Brief / sync integrations read from. Kept in
// sync with MY_EMAILS[0]. Overridable via env for other deployments. Uses a
// NEXT_PUBLIC fallback so client components (e.g. BriefText) can normalize too.
const DEFAULT_ACCOUNT = "jason@kupermanadvisors.com";

export function gmailAccount(): string {
  return (
    process.env.GMAIL_ACCOUNT_EMAIL ||
    process.env.NEXT_PUBLIC_GMAIL_ACCOUNT_EMAIL ||
    DEFAULT_ACCOUNT
  );
}

/** Encode mailbox for authuser: keep `@`, encode other reserved characters. */
export function encodeAuthuserMailbox(email: string): string {
  let decoded = email.trim();
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // keep as-is
  }
  return encodeURIComponent(decoded).replace(/%40/gi, "@");
}

const GMAIL_HOST_RE = /^https?:\/\/mail\.google\.com\/mail\/?/i;

const GMAIL_THREAD_HASH_RE =
  /#(?:all|inbox|imp|starred|sent|label\/[^/]+)\/([A-Za-z0-9_-]{4,})$/i;

/**
 * A permalink that opens a specific Gmail conversation in the right mailbox.
 * `#all/` resolves the thread wherever it lives (inbox, archive, or a label).
 */
export function gmailThreadUrl(threadId: string, accountEmail?: string): string {
  const account = encodeAuthuserMailbox(accountEmail || gmailAccount());
  return `https://mail.google.com/mail/?authuser=${account}#all/${threadId}`;
}

/** True when the URL is a Gmail permalink with a concrete thread/message id. */
export function isValidGmailThreadUrl(url: string | null | undefined): boolean {
  if (!url?.trim()) return false;
  if (!GMAIL_HOST_RE.test(url)) return false;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  } catch {
    return false;
  }
  return GMAIL_THREAD_HASH_RE.test(url.trim());
}

/**
 * Build or normalize a Gmail conversation link. Returns null when there is no
 * usable thread id (avoids links that open Gmail but not a specific email).
 */
export function sanitizeGmailThreadUrl(
  url: string | null | undefined,
  threadId?: string | null,
  accountEmail?: string | null
): string | null {
  if (threadId && /^[A-Za-z0-9_-]{4,}$/.test(threadId)) {
    const built = gmailThreadUrl(threadId, accountEmail ?? undefined);
    return isValidGmailThreadUrl(built) ? built : null;
  }
  if (!url?.trim()) return null;
  const normalized = normalizeGmailUrl(url.trim());
  return isValidGmailThreadUrl(normalized) ? normalized : null;
}

/**
 * Repair a Gmail URL so it opens the specific thread in the correct account:
 *   - rewrite to `?authuser=<configured account>#all/<id>`, and
 *   - promote `#inbox/<id>` (and other single-view hashes) to `#all/<id>` so
 *     archived/labeled threads still resolve.
 * Non-Gmail URLs (and anything we don't recognize) are returned unchanged.
 */
export function normalizeGmailUrl(url: string): string {
  if (!GMAIL_HOST_RE.test(url)) return url;
  try {
    const parsed = new URL(url);
    let hash = parsed.hash || "";
    // Strip query junk stuck on the hash (legacy).
    hash = hash.split("?")[0] || hash;
    hash = hash.replace(
      /^#(?:inbox|imp|starred|sent|label\/[^/]+)\/([A-Za-z0-9_-]+)$/i,
      "#all/$1"
    );
    const thread = hash.match(/^#all\/([A-Za-z0-9_-]+)$/i)?.[1];
    if (!thread) {
      // No thread id — still rewrite the mailbox form when possible.
      const account = encodeAuthuserMailbox(gmailAccount());
      return `https://mail.google.com/mail/?authuser=${account}${hash}`;
    }
    return gmailThreadUrl(thread, gmailAccount());
  } catch {
    return url;
  }
}
