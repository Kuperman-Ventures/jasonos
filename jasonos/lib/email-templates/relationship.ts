import type { EmailTemplate } from "@/lib/email-templates/templates";
import {
  fitTemplateValues,
  renderTemplate,
  restoreBrandCaps,
  stripEmDashes,
} from "@/lib/email-templates/render";

/**
 * Turn relationship notes into one Jason-voice sentence for option-06 fallback.
 * Never invent a shared workplace when the notes say college / never worked together.
 */
export function relationshipHistorySentence(raw: string): string {
  const t = raw.replace(/\s+/g, " ").trim();
  if (!t) return t;
  const lower = t.toLowerCase();

  const namedSchoolMatch = lower.match(
    /\b(vassar|yale|harvard|princeton|stanford|columbia|brown|cornell|dartmouth|penn|nyu)\b/
  );
  const namedSchool = namedSchoolMatch?.[1]
    ? namedSchoolMatch[1].charAt(0).toUpperCase() + namedSchoolMatch[1].slice(1)
    : null;
  const neverWorked =
    /never worked together|did(?: not|n't) work together|no(?:t)? shared (?:job|employer|workplace)/i.test(
      t
    );
  const longGap =
    /have(?: not|n't) spoken|lost (?:touch|track)|not spoken since|over a decade|several (?:years|lifetimes)/i.test(
      t
    );

  if (neverWorked && (namedSchool || /college|university/i.test(t))) {
    const where = namedSchool
      ? `went to ${namedSchool} together`
      : "went to college together";
    if (longGap) {
      return `We ${where} and never worked together. We have not spoken since, which feels like several lifetimes ago now.`;
    }
    return `We ${where} and never worked together, which feels like several lifetimes ago now.`;
  }

  if (neverWorked) {
    return longGap
      ? "We never worked together, and we have not spoken in a long time, which feels like several lifetimes ago now."
      : "We never worked together, but our paths crossed earlier, which feels like several lifetimes ago now.";
  }

  if (namedSchool && /college|university|went to|classmate/i.test(t)) {
    return `We went to ${namedSchool} together, which feels like several lifetimes ago now.`;
  }

  if (/went to college|college together|classmates?/i.test(t)) {
    return "We went to college together, which feels like several lifetimes ago now.";
  }

  // Short place / company token → keep the classic frame.
  if (t.split(/\s+/).length <= 6 && !/[.!?]/.test(t)) {
    const place = t.replace(/[.!?]+$/g, "").trim();
    return `We worked together back at ${place}, which feels like several lifetimes ago now.`;
  }

  // Longer notes: use as a sentence.
  let s = t.charAt(0).toUpperCase() + t.slice(1);
  if (!/[.!?]$/.test(s)) s += ".";
  if (!/which feels like several lifetimes/i.test(s)) {
    s = s.replace(/\.$/, ", which feels like several lifetimes ago now.");
  }
  return restoreBrandCaps(s);
}

/** True when a draft left a broken "worked together at Never…" splice. */
export function looksLikeBrokenTemplateFill(body: string): boolean {
  return (
    /we worked together (?:back )?at\s+never\b/i.test(body) ||
    /worked together back at\s+[^.\n]{0,80}never worked together/i.test(body) ||
    (/worked together back at\s+[^.\n]{0,80}(went to college|have not spoken|haven't spoken)/i.test(
      body
    ) &&
      /never worked|did not work|didn't work/i.test(body))
  );
}

/**
 * Deterministic fallback when the model is unavailable: fit slots locally
 * and render the template. Option 06 relationship notes get a safe rewrite
 * so college-only / never-worked-together facts are not stuffed after
 * "We worked together back at".
 */
export function buildDeterministicTemplateDraft(
  tmpl: EmailTemplate,
  values: Record<string, string>
): { subject: string; body: string; values: Record<string, string> } {
  const fitted = fitTemplateValues(tmpl, values);
  const out = { ...fitted };

  if (tmpl.id === "option-06-public-success") {
    const raw = (values.sharedContext ?? "").trim();
    const era = (values.era ?? "").trim();
    if (raw) {
      // Fold the subject-era school name into notes when they only say "college".
      const notes =
        era &&
        /college|university|vassar|yale|harvard|princeton|stanford|columbia|brown|cornell|dartmouth|penn|nyu/i.test(
          era
        ) &&
        !new RegExp(era.split(/\s+/)[0] ?? "", "i").test(raw)
          ? `${raw}; ${era}`
          : raw;
      out.sharedContext = relationshipHistorySentence(notes);
    }
  }

  return {
    subject: stripEmDashes(renderTemplate(tmpl.subjectTemplate, out)),
    body: stripEmDashes(renderTemplate(tmpl.bodyTemplate, out)),
    values: out,
  };
}
