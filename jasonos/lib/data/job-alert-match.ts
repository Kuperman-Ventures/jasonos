// Keyword matching for Job Alerts. Pure — no server-only.

const EXPAND: Record<string, string[]> = {
  vp: ["vice", "president"],
  svp: ["senior", "vice", "president"],
  evp: ["executive", "vice", "president"],
  cmo: ["chief", "marketing", "officer"],
  cgo: ["chief", "growth", "officer"],
  gtm: ["go", "to", "market"],
};

/** Lowercase, expand role abbreviations, drop "of", collapse punctuation. */
export function normalizeRoleText(s: string): string {
  const raw = s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!raw) return "";
  const words: string[] = [];
  for (const word of raw.split(/\s+/)) {
    if (!word || word === "of") continue;
    const expansion = EXPAND[word];
    if (expansion) words.push(...expansion);
    else words.push(word);
  }
  return words.join(" ");
}

/**
 * Keywords that match the title as a whole-word phrase after normalization.
 * Match on the title only — not company or compensation.
 */
export function matchKeywords(title: string, keywords: string[]): string[] {
  const hay = normalizeRoleText(title);
  if (!hay) return [];
  const padded = ` ${hay} `;
  const hits: string[] = [];
  for (const kw of keywords) {
    const needle = normalizeRoleText(kw);
    if (!needle) continue;
    if (padded.includes(` ${needle} `)) hits.push(kw);
  }
  return hits;
}
