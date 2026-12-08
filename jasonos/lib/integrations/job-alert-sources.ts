// Parse per-job cards out of LinkedIn (plaintext) and Google (HTML) alert emails.
// Pure module — no server-only — so unit tests can load it.

import { extractCompensation } from "@/lib/integrations/job-listing-urls";

export interface SourceCard {
  title: string;
  company: string | null;
  location: string | null;
  compensation: string | null;
  url: string | null;
  parser: "linkedin" | "google";
}

const VIEW_JOB_RE = /^View job:\s*(https?:\/\/\S+)/i;
const HYPHEN_BLOCK_RE = /^-{10,}\s*$/;
const BADGE_RE =
  /^(?:fast growing|top applicant|apply with resume & profile|actively recruiting|easy apply|promoted|be an early applicant|\d+\s+(?:connections?|school alumni|company alumni))$/i;

function isLocationLine(line: string): boolean {
  return Boolean(line.trim()) && !BADGE_RE.test(line.trim());
}

function finishLinkedInCard(lines: string[], url: string): SourceCard | null {
  const body = lines.filter(
    (line) => line.trim() && !/^Your job alert for\b/i.test(line.trim())
  );
  if (body.length < 2) return null;
  const title = body[0]!.trim();
  const company = body[1]!.trim() || null;
  const third = body[2]?.trim() ?? null;
  const location = third && isLocationLine(third) ? third : null;
  const compensation = extractCompensation(body.join("\n"));
  return {
    title,
    company,
    location,
    compensation,
    url,
    parser: "linkedin",
  };
}

/** Walk LinkedIn job-alert plaintext into one card per View job: block. */
export function extractLinkedInCards(plaintext: string): SourceCard[] {
  if (!plaintext?.trim()) return [];
  const cards: SourceCard[] = [];
  let block: string[] = [];

  for (const raw of plaintext.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (HYPHEN_BLOCK_RE.test(line.trim())) {
      block = [];
      continue;
    }
    const view = line.trim().match(VIEW_JOB_RE);
    if (view) {
      const card = finishLinkedInCard(block, view[1]!);
      if (card) cards.push(card);
      block = [];
      continue;
    }
    block.push(line);
  }

  return cards;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function htmlCardToLines(inner: string): string[] {
  const withBreaks = inner
    .replace(/<\/span>/gi, "\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<\/td>/gi, "\n")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n");
  const stripped = withBreaks.replace(/<[^>]+>/g, "");
  return decodeEntities(stripped)
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function finishGoogleCard(lines: string[]): SourceCard | null {
  // Drop a leading letter tile (one or two characters) when present.
  let body = lines;
  if (body[0] && body[0].length <= 2) body = body.slice(1);
  if (body.length < 2) return null;
  const title = body[0]!;
  const company = body[1] || null;
  const third = body[2] ?? null;
  const location = third && !/^via\s+/i.test(third) ? third : null;
  return {
    title,
    company,
    location,
    compensation: null,
    url: null,
    parser: "google",
  };
}

function isGoogleJobCard(lines: string[]): boolean {
  return lines.some((line) => /^via\s+/i.test(line));
}

/**
 * Google job alerts are HTML-only. Job cards are redirect <a> tags whose
 * text includes a "via …" source line; header / "Explore jobs" links do not.
 * Company logos and letter tiles are both accepted.
 */
export function extractGoogleCards(html: string): SourceCard[] {
  if (!html?.trim()) return [];
  const cards: SourceCard[] = [];
  const openRe =
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;

  let match: RegExpExecArray | null;
  while ((match = openRe.exec(html)) !== null) {
    const href = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!/^https:\/\/notifications\.googleapis\.com\/email\/redirect/i.test(href)) {
      continue;
    }
    const start = match.index + match[0].length;
    const closeIdx = html.toLowerCase().indexOf("</a>", start);
    if (closeIdx < 0) continue;
    const inner = html.slice(start, closeIdx);
    openRe.lastIndex = closeIdx + 4;
    const lines = htmlCardToLines(inner);
    if (!isGoogleJobCard(lines)) continue;
    const card = finishGoogleCard(lines);
    if (card) cards.push(card);
  }

  return cards;
}

function senderEmail(from?: string): string {
  if (!from) return "";
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim().toLowerCase();
}

/** Pick LinkedIn or Google cards by sender; other senders return []. */
export function parseSourceCards(msg: {
  from?: string;
  plaintextBody?: string;
  htmlBody?: string;
}): SourceCard[] {
  const email = senderEmail(msg.from);
  if (email.endsWith("linkedin.com")) {
    return extractLinkedInCards(msg.plaintextBody ?? "");
  }
  if (email === "notify-noreply@google.com") {
    return extractGoogleCards(msg.htmlBody ?? "");
  }
  return [];
}
