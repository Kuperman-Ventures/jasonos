// Post-process Email Builder drafts so questionnaire notes stay facts,
// not pasted sentences with leftover form capitalization ("because We").

import type { BuilderAnswers } from "./model";

function folded(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’]/g, "'")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function note(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function freeTextNotes(answers: BuilderAnswers): string[] {
  return [answers.relationship, answers.detail, answers.ask]
    .map(note)
    .filter((n) => n.length >= 3);
}

/**
 * True when the draft still talks ABOUT the recipient in form-note voice
 * or dumps CRM briefing ("I reached out…", "didn't hear back") as copy.
 */
export function looksLikeFormVoice(body: string): boolean {
  return (
    /\bThey bought\b/.test(body) ||
    /\bHe bought\b/.test(body) ||
    /\bShe bought\b/.test(body) ||
    /\bThey have a new\b/.test(body) ||
    /\b(?:he|she|they)\s+(?:did not|didn't)\s+respond\b/i.test(body) ||
    /\bI reached out\b/i.test(body) ||
    /\bdidn'?t hear back\b/i.test(body) ||
    /\bmeet with him\b/i.test(body) ||
    /\bmeet with her\b/i.test(body) ||
    /\bbut he\b/i.test(body) ||
    /\bbut she\b/i.test(body)
  );
}

/**
 * True when the draft reintroduces Jason, frames a cold reconnect, or dumps
 * a career bio — wrong when JasonOS already has history (follow-up stance).
 */
export function looksLikeUnwantedReintro(body: string): boolean {
  const hasNameReintro =
    /\bJason Kuperman\b/.test(body) ||
    /\bI'?m Jason\b/i.test(body) ||
    /\bthis is Jason\b/i.test(body);
  const hasReconnectFrame =
    /\bcrossed paths\b/i.test(body) ||
    /\bwanted to reconnect\b/i.test(body) ||
    /\breconnect now that\b/i.test(body) ||
    /\bit'?s been (a while|too long|ages)\b/i.test(body) ||
    /\breach out directly\b/i.test(body);
  const hasHardBioDump =
    /\b(six|6|eight|8)\s+years\b/i.test(body) &&
    /\b(Omnicom|OUTFRONT|APAC)\b/i.test(body);
  const hasSoftBioDump =
    /\bmy background spans\b/i.test(body) ||
    /\bmy background (is|includes|covers)\b/i.test(body) ||
    (/\ba few years\b/i.test(body) &&
      /\b(location[- ]intelligence|programmatic|OOH|audience targeting)\b/i.test(
        body
      )) ||
    (/\b(programmatic OOH|audience targeting|AI-augmented GTM|location[- ]intelligence)\b/i.test(
      body
    ) &&
      /\b(background|spans|specifically|years)\b/i.test(body)) ||
    (/\bOmnicom\b/i.test(body) &&
      /\bOUTFRONT\b/i.test(body) &&
      /\b(years|running|leading|spent)\b/i.test(body));
  return (
    hasNameReintro || hasReconnectFrame || hasHardBioDump || hasSoftBioDump
  );
}

/**
 * True when the draft copied a long questionnaire note almost word-for-word.
 * Short facts ("Chiat/Day", "OUTFRONT") are allowed to appear.
 */
export function looksLikePastedNotes(
  body: string,
  answers: BuilderAnswers,
  opts?: { banReintro?: boolean }
): boolean {
  if (looksLikeFormVoice(body)) return true;
  if (opts?.banReintro && looksLikeUnwantedReintro(body)) return true;

  const lines = body
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
  const bodyFold = folded(body);

  for (const n of freeTextNotes(answers)) {
    const nf = folded(n);
    const wordCount = nf.split(/\s+/).filter(Boolean).length;
    if (
      (wordCount >= 8 || nf.length >= 50) &&
      nf.length > 0 &&
      bodyFold.includes(nf)
    ) {
      return true;
    }
    if (lines.some((line) => folded(line) === nf)) {
      return true;
    }
  }
  return false;
}

const MID_SENTENCE_HOOK =
  /\b(because|and|as|since|while|after|before|when|where|that|which|but|if|including)\s+(We|They|He|She|Our|My)\b/g;

/**
 * Form notes often start with "We…". Spliced mid-sentence that capital is
 * leftover from the questionnaire, not English.
 */
export function fixMidSentencePronounCaps(body: string): string {
  return body.replace(MID_SENTENCE_HOOK, (_all, hook: string, pro: string) => {
    return `${hook} ${pro.toLowerCase()}`;
  });
}

/** Drop filler the prompt already bans but the model still sneaks in. */
export function stripBannedGreetings(body: string): string {
  return body
    .replace(/\bhope this finds you well\.?\s*/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

export function polishBuilderDraft(draft: {
  subject: string;
  body: string;
}): { subject: string; body: string } {
  return {
    subject: draft.subject.trim(),
    body: stripBannedGreetings(fixMidSentencePronounCaps(draft.body)),
  };
}
