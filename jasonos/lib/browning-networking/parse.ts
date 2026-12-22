// Pull a contact out of Tracy's handoff. The LinkedIn URL is often an
// Outlook safelink. Availability lives in the quoted reply.

import { canonicalEmail, isMyOwnAddress } from "@/lib/outreach/contact-lookup";
import {
  HANDOFF_OPENING,
  TRACY_EMAIL,
  type AvailabilityWindow,
  type ParsedHandoff,
} from "./types";

const SAFELINK_HOST = "safelinks.protection.outlook.com";

export type HandoffKind = "intro" | "resume" | "packet";

export function isTracyHandoff(
  from: string,
  body: string,
  subject?: string | null
): boolean {
  if (canonicalEmail(from) !== TRACY_EMAIL) return false;
  return handoffKind(body, subject) !== null;
}

export function handoffKind(
  body: string,
  subject?: string | null
): HandoffKind | null {
  const text = stripHtml(body).replace(/\s+/g, " ").trim();
  if (text.includes(HANDOFF_OPENING)) return "intro";
  if (/attached please find the resume for\s+[A-Za-z]/i.test(text)) return "resume";
  if (/jason kuperman\s*&\s*[A-Z][a-zA-Z]/i.test(subject ?? "")) return "packet";
  const links = linkedInUrlsFromText(stripHtml(body));
  if (
    links.length >= 1 &&
    /dear jason|good morning jason|please find|attached|resume|\.docx|linkedin profile|client to client|connect with them|call\s*(?:&|and)\s*email/i.test(
      `${subject ?? ""} ${text}`
    )
  ) {
    return "packet";
  }
  return null;
}

export function sameCandidate(a: string, b: string): boolean {
  const left = a.toLowerCase().split(/\s+/).filter(Boolean);
  const right = b.toLowerCase().split(/\s+/).filter(Boolean);
  if (left.length < 2 || right.length < 2) return false;
  if (left[left.length - 1] !== right[right.length - 1]) return false;
  const aFirst = left[0];
  const bFirst = right[0];
  if (aFirst === bFirst) return true;
  const [shorter, longer] =
    aFirst.length <= bFirst.length ? [aFirst, bFirst] : [bFirst, aFirst];
  return shorter.length >= 3 && longer.startsWith(shorter);
}

export function decodeOutlookSafelink(rawUrl: string): string {
  const trimmed = rawUrl.replace(/[>),.;\]]+$/, "");
  try {
    const url = new URL(trimmed);
    if (!url.hostname.toLowerCase().endsWith(SAFELINK_HOST)) return trimmed;
    const inner = url.searchParams.get("url");
    if (!inner) return trimmed;
    return decodeURIComponent(inner);
  } catch {
    return trimmed;
  }
}

export function linkedInUrlFromText(text: string): string | null {
  return linkedInUrlsFromText(text)[0] ?? null;
}

/** Every LinkedIn /in/ URL in the note, Outlook safelinks decoded. */
export function linkedInUrlsFromText(text: string): string[] {
  return linkedInMatches(text).map((item) => item.url);
}

function expandLinkedInText(text: string): string {
  return text
    .replace(/https?:\/\/[^\s<>"']+/gi, (raw) => decodeOutlookSafelink(raw))
    .replace(/linkedin\.com%2Fin%2F/gi, "linkedin.com/in/");
}

function linkedInMatches(text: string): { url: string; index: number; length: number }[] {
  const decoded = expandLinkedInText(text);
  const found: { url: string; index: number; length: number }[] = [];
  const seen = new Set<string>();
  const re = /(?:https?:\/\/(?:[\w.-]+\.)?)?linkedin\.com\/in\/([A-Za-z0-9_%-]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(decoded))) {
    let slug = match[1] ?? "";
    try {
      slug = decodeURIComponent(slug).replace(/\/+$/, "");
    } catch {
      slug = slug.replace(/\/+$/, "");
    }
    if (!slug) continue;
    const key = slug.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({
      url: `https://www.linkedin.com/in/${slug}`,
      index: match.index ?? 0,
      length: match[0].length,
    });
  }
  return found;
}

export function emailFromText(text: string): string | null {
  return firstOtherEmail(text);
}

export function phoneFromText(text: string): string | null {
  return firstPhone(text);
}

export function parseHandoff(body: string): ParsedHandoff {
  const text = stripHtml(body);
  const quoted = extractQuotedReply(text);
  const scan = `${quoted}\n${text}`;
  const email = firstOtherEmail(scan);
  const phone = firstPhone(text);
  const linkedinUrl = linkedInUrlFromText(scan);
  const name = extractName(quoted, text, email);
  const availabilityNote = availabilitySentence(quoted || text);
  const whyTheyReplied = whySentence(quoted || text, availabilityNote);
  const role = titleAndCompany(quoted || text);

  return {
    name,
    email,
    phone,
    linkedinUrl,
    availabilityNote,
    quotedReply: quoted ? clip(quoted, 4000) : null,
    whyTheyReplied,
    title: role.title,
    company: role.company,
  };
}

export function parseAvailabilityWindow(
  note: string | null | undefined
): AvailabilityWindow {
  const text = (note ?? "").toLowerCase();
  let earliest = 10 * 60;
  let latest = 16 * 60;
  if (/after\s*5(?!\d)|after\s*5\s*p\.?m|after\s*17/.test(text)) {
    earliest = 17 * 60;
    latest = 18 * 60 + 30;
  } else if (/\b(6|7|8|9|10|11)\s*(?:p\.?m\.?)?\s*or later\b|\bafter\s*(6|7|8|9|10|11)\s*(?:p\.?m\.?)?\b/.test(text)) {
    const hour = Number(
      text.match(/\b(6|7|8|9|10|11)\s*(?:p\.?m\.?)?\s*or later\b/)?.[1] ??
        text.match(/\bafter\s*(6|7|8|9|10|11)\s*(?:p\.?m\.?)?\b/)?.[1]
    );
    if (hour >= 1 && hour <= 11) {
      earliest = (hour + 12) * 60;
      latest = Math.min(20 * 60, earliest + 90);
    }
  } else if (/after\s*(\d{1,2})/.test(text)) {
    const hour = Number(text.match(/after\s*(\d{1,2})/)?.[1]);
    if (hour >= 1 && hour <= 11) {
      earliest = hour * 60;
      latest = Math.max(earliest, 16 * 60);
    } else if (hour >= 12 && hour <= 20) {
      earliest = hour * 60;
      latest = Math.min(20 * 60, earliest + 2 * 60);
    }
  } else if (/evening|after work|after hours/.test(text)) {
    earliest = 18 * 60;
    latest = 20 * 60;
  } else if (/morning/.test(text)) {
    earliest = 9 * 60;
    latest = 11 * 60 + 30;
  } else if (/afternoon/.test(text)) {
    earliest = 13 * 60;
    latest = 16 * 60;
  }

  const weekdays = weekdayConstraint(text);
  return { earliestStartMin: earliest, latestStartMin: latest, weekdays };
}

function weekdayConstraint(text: string): number[] | null {
  const names: [RegExp, number][] = [
    [/\bsundays?\b/, 0],
    [/\bmondays?\b/, 1],
    [/\btuesdays?\b/, 2],
    [/\bwednesdays?\b/, 3],
    [/\bthursdays?\b/, 4],
    [/\bfridays?\b/, 5],
    [/\bsaturdays?\b/, 6],
  ];
  const hits = names.filter(([re]) => re.test(text)).map(([, day]) => day);
  return hits.length ? hits : null;
}

function stripHtml(body: string): string {
  return body
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    // Pull href targets out of the tag so the later tag strip does not delete them.
    .replace(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/gi, " $1 ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<\/?[a-z][a-z0-9]*(\s[^<>]*)?>/gi, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\r/g, "");
}

function extractQuotedReply(text: string): string | null {
  const markers = [
    /\n-{2,}\s*original message\s*-{2,}\n/i,
    /\nfrom:\s.+\n/i,
    /\non .+ wrote:\s*\n/i,
  ];
  let best: string | null = null;
  for (const marker of markers) {
    const match = marker.exec(text);
    if (!match || match.index == null) continue;
    const slice = text.slice(match.index + match[0].length).trim();
    if (slice.length > (best?.length ?? 0)) best = slice;
  }
  if (best) return unquote(best);
  const quotedLines = text
    .split("\n")
    .filter((line) => line.trim().startsWith(">"))
    .map((line) => line.replace(/^>\s?/, ""));
  if (quotedLines.length >= 2) return quotedLines.join("\n").trim();
  return null;
}

function unquote(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/^>\s?/, ""))
    .filter((line) => !/^(from|sent|to|cc|subject|date):\s/i.test(line.trim()))
    .join("\n")
    .trim();
}

function firstOtherEmail(text: string): string | null {
  const found = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
  for (const raw of found) {
    const email = canonicalEmail(raw);
    if (!email.includes("@")) continue;
    if (email === TRACY_EMAIL) continue;
    if (email.endsWith("@executivejobsearch.net")) continue;
    if (isMyOwnAddress(email)) continue;
    if (email.endsWith("@linkedin.com")) continue;
    return email;
  }
  return null;
}

function firstPhone(text: string): string | null {
  const match = text.match(
    /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/
  );
  if (!match) return null;
  const digits = match[0].replace(/\D/g, "");
  const local = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (local.length !== 10) return null;
  return `(${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
}

function extractName(
  quoted: string | null,
  full: string,
  email: string | null
): string | null {
  const sources = [quoted, full].filter((s): s is string => Boolean(s));
  for (const source of sources) {
    const from = source.match(
      /from:\s*"?([^"<\n]+?)"?\s*<[^>\n]+>/i
    );
    const name = cleanName(from?.[1]);
    if (name) return name;
    const wrote = source.match(/\n?on .+?,\s*([^<\n]+?)\s+wrote:/i);
    const wroteName = cleanName(wrote?.[1]);
    if (wroteName) return wroteName;
  }
  if (email) {
    const near = full.match(
      new RegExp(`([A-Z][a-z]+(?:\\s+[A-Z][a-z]+){1,2})\\s*<?\\s*${escapeReg(email)}`, "i")
    );
    const nearName = cleanName(near?.[1]);
    if (nearName) return nearName;
  }
  return null;
}

function cleanName(raw: string | undefined): string | null {
  if (!raw) return null;
  const name = raw.replace(/["']/g, "").replace(/\s+/g, " ").trim();
  if (!/[A-Za-z]/.test(name)) return null;
  if (name.length < 3 || name.length > 80) return null;
  if (/executive networking|thank you|tracy|jason kuperman|^dear\b|^hi\b|^hello\b/i.test(name)) return null;
  if (/\bjason\b/i.test(name)) return null;
  const parts = name.split(" ");
  if (parts.length < 2) return null;
  return parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function availabilitySentence(text: string): string | null {
  const sentences = splitSentences(text);
  const hit = sentences.find((sentence) =>
    /after\s*\d|before\s*\d|available|mornings?|afternoons?|evenings?|only take|call after|free after|\bweekdays\b/i.test(
      sentence
    )
  );
  return hit ? clip(hit, 400) : null;
}

function whySentence(text: string, availability: string | null): string | null {
  const sentences = splitSentences(text).filter((sentence) => {
    if (availability && sentence === availability) return false;
    if (sentence.length < 40) return false;
    if (/linkedin|safelinks|phone|@|https?:/i.test(sentence)) return false;
    if (/thank you for your reply and interest/i.test(sentence)) return false;
    return true;
  });
  if (!sentences.length) return null;
  return clip(sentences.slice(0, 2).join(" "), 600);
}

function titleAndCompany(text: string): { title: string | null; company: string | null } {
  const line = text
    .split("\n")
    .map((row) => row.trim())
    .find((row) =>
      /\b(chief|ceo|cmo|cro|cgo|vp|vice president|president|partner|director|head of|operating partner)\b.+\bat\b.+/i.test(
        row
      )
    );
  if (!line) return { title: null, company: null };
  const match = line.match(/^(.+?)\s+at\s+(.+)$/i);
  if (!match) return { title: null, company: null };
  return {
    title: clip(match[1].trim(), 120),
    company: clip(match[2].replace(/[|].*$/, "").trim(), 120),
  };
}

function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function clip(value: string, max: number): string {
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trim()}…`;
}

function escapeReg(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type HandoffMail = {
  accountEmail: string;
  messageId: string;
  threadId: string | null;
  rfc822MessageId: string | null;
  receivedAt: string;
  subject: string | null;
  from: string;
  to: string;
  body: string;
};

export type ChosenHandoff = {
  mail: HandoffMail;
  parsed: ParsedHandoff;
  resumeMessageId: string | null;
  kind: "intro" | "packet";
};

type Bucket = {
  intro: HandoffMail | null;
  introParsed: ParsedHandoff | null;
  resume: HandoffMail | null;
  resumeName: string | null;
};

/**
 * Tracy sends two notes per person: a copy-you intro, and a resume packet
 * addressed to Jason. One handoff per person. The intro is the one to reply to.
 *
 * She also sends packets with names, LinkedIn, and Word docs and nobody else
 * on the thread. Those become first-touch handoffs, one row per person.
 */
export function chooseHandoffs(messages: HandoffMail[]): ChosenHandoff[] {
  const seen = new Set<string>();
  const buckets: Bucket[] = [];
  const packetMails: HandoffMail[] = [];
  const ordered = [...messages].sort(
    (a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt)
  );

  for (const mail of ordered) {
    if (canonicalEmail(mail.from) !== TRACY_EMAIL) continue;
    const kind = handoffKind(mail.body, mail.subject);
    if (!kind) continue;
    const key = `${mail.accountEmail}:${mail.messageId}`;
    if (seen.has(key)) continue;
    if (mail.rfc822MessageId && seen.has(mail.rfc822MessageId)) continue;
    seen.add(key);
    if (mail.rfc822MessageId) seen.add(mail.rfc822MessageId);

    if (kind === "packet") {
      packetMails.push(mail);
      continue;
    }

    if (kind === "intro") {
      const parsed = withToEmail(parseHandoff(mail.body), mail.to);
      const bucket = findBucket(buckets, parsed.name, parsed.email);
      if (bucket) {
        if (!bucket.intro) {
          bucket.intro = mail;
          bucket.introParsed = parsed;
        }
        continue;
      }
      buckets.push({
        intro: mail,
        introParsed: parsed,
        resume: null,
        resumeName: null,
      });
      continue;
    }

    const resumeName =
      resumeCandidateName(mail.body) ?? candidateNameFromSubject(mail.subject);
    const bucket = findBucket(buckets, resumeName, null);
    if (bucket) {
      if (!bucket.resume) bucket.resume = mail;
      if (!bucket.resumeName && resumeName) bucket.resumeName = resumeName;
      continue;
    }
    buckets.push({
      intro: null,
      introParsed: null,
      resume: mail,
      resumeName,
    });
  }

  const packetChosen: ChosenHandoff[] = [];
  for (const mail of packetMails) {
    const contacts = parsePacketContacts(mail.body, mail.subject);
    const parsedList = contacts.length
      ? contacts
      : (() => {
          const fallback = parseHandoff(mail.body);
          const name = fallback.name ?? candidateNameFromSubject(mail.subject);
          return name ? [{ ...fallback, name }] : [];
        })();
    for (const parsed of parsedList) {
      const bucket = findBucket(buckets, parsed.name, parsed.email);
      if (bucket) {
        if (!bucket.resume) bucket.resume = mail;
        if (!bucket.resumeName && parsed.name) bucket.resumeName = parsed.name;
        if (bucket.introParsed) {
          bucket.introParsed = {
            ...bucket.introParsed,
            linkedinUrl: bucket.introParsed.linkedinUrl || parsed.linkedinUrl,
            email: bucket.introParsed.email || parsed.email,
            phone: bucket.introParsed.phone || parsed.phone,
          };
        }
        continue;
      }
      packetChosen.push({
        mail,
        parsed,
        resumeMessageId: mail.messageId,
        kind: "packet",
      });
    }
  }

  const fromBuckets: ChosenHandoff[] = buckets.flatMap((bucket) => {
    const mail = bucket.intro ?? bucket.resume;
    if (!mail) return [];
    const resumeParsed = bucket.resume
      ? parseHandoff(bucket.resume.body)
      : emptyParsed();
    const parsed = bucket.introParsed ?? resumeParsed;
    const name =
      bucket.resumeName &&
      parsed.name &&
      sameCandidate(bucket.resumeName, parsed.name) &&
      bucket.resumeName.length > parsed.name.length
        ? bucket.resumeName
        : parsed.name ?? bucket.resumeName;
    return [{
      mail,
      parsed: {
        ...parsed,
        name,
        linkedinUrl: parsed.linkedinUrl || resumeParsed.linkedinUrl,
        email: parsed.email || resumeParsed.email,
        phone: parsed.phone || resumeParsed.phone,
      },
      resumeMessageId: bucket.resume?.messageId ?? null,
      kind: bucket.intro ? "intro" : "packet",
    }];
  });

  return [...fromBuckets, ...packetChosen];
}

const EMPTY_PARSED: ParsedHandoff = {
  name: null,
  email: null,
  phone: null,
  linkedinUrl: null,
  availabilityNote: null,
  quotedReply: null,
  whyTheyReplied: null,
  title: null,
  company: null,
};

function emptyParsed(): ParsedHandoff {
  return { ...EMPTY_PARSED };
}

/** Names + LinkedIn (+ email if present) from a Tracy packet with no intro CC. */
export function parsePacketContacts(
  body: string,
  subject?: string | null
): ParsedHandoff[] {
  const text = stripHtml(body);
  const decoded = expandLinkedInText(text);
  const people: ParsedHandoff[] = [];
  const seenSlug = new Set<string>();
  for (const hit of linkedInMatches(decoded)) {
    const key = hit.url.toLowerCase();
    if (seenSlug.has(key)) continue;
    seenSlug.add(key);
    const window = decoded.slice(Math.max(0, hit.index - 220), hit.index + hit.length + 80);
    const name = nameNearUrl(decoded, hit.index, hit.length);
    const role = titleAndCompany(window);
    people.push({
      name,
      email: firstOtherEmail(window),
      phone: firstPhone(window),
      linkedinUrl: hit.url,
      availabilityNote: null,
      quotedReply: null,
      whyTheyReplied: null,
      title: role.title,
      company: role.company,
    });
  }

  if (!people.length) {
    const name =
      resumeCandidateName(body) ?? candidateNameFromSubject(subject ?? null);
    if (name) {
      const role = titleAndCompany(decoded);
      people.push({
        name,
        email: firstOtherEmail(decoded),
        phone: firstPhone(decoded),
        linkedinUrl: linkedInUrlFromText(decoded),
        availabilityNote: null,
        quotedReply: null,
        whyTheyReplied: null,
        title: role.title,
        company: role.company,
      });
    }
  } else if (people.length === 1) {
    const only = people[0];
    if (only && !only.name) {
      only.name =
        resumeCandidateName(body) ?? candidateNameFromSubject(subject ?? null);
    }
  }

  return people.filter((person) => Boolean(person.name));
}

function nameNearUrl(text: string, urlIndex: number, urlLength: number): string | null {
  const nameRe = () => /([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+){1,2})/g;
  const hits: { name: string; distance: number }[] = [];

  const before = text.slice(Math.max(0, urlIndex - 180), urlIndex);
  for (const hit of before.matchAll(nameRe())) {
    const name = cleanName(hit[1]);
    if (!name || hit.index == null) continue;
    hits.push({ name, distance: before.length - (hit.index + hit[0].length) });
  }

  const after = text.slice(urlIndex + urlLength, urlIndex + urlLength + 180);
  for (const hit of after.matchAll(nameRe())) {
    const name = cleanName(hit[1]);
    if (!name || hit.index == null) continue;
    hits.push({ name, distance: hit.index });
  }

  hits.sort((a, b) => a.distance - b.distance);
  return hits[0]?.name ?? null;
}

function withToEmail(parsed: ParsedHandoff, to: string): ParsedHandoff {
  if (parsed.email) return parsed;
  const email = firstOtherEmail(to);
  return email ? { ...parsed, email } : parsed;
}

function findBucket(
  buckets: Bucket[],
  name: string | null,
  email: string | null
): Bucket | undefined {
  return buckets.find((bucket) => {
    const bucketEmail = bucket.introParsed?.email ?? null;
    const bucketName = bucket.introParsed?.name ?? bucket.resumeName;
    if (email && bucketEmail && email === bucketEmail) return true;
    if (name && bucketName && sameCandidate(name, bucketName)) return true;
    return false;
  });
}

function resumeCandidateName(body: string): string | null {
  const text = stripHtml(body).replace(/\s+/g, " ");
  const match = text.match(
    /attached please find the resume for\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})/i
  );
  return cleanName(match?.[1]);
}

function candidateNameFromSubject(subject: string | null): string | null {
  const match = subject?.match(/&\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})\s*$/);
  return cleanName(match?.[1]);
}
