"use server";

import { generateText } from "ai";
import { heavyModel, hasDirectAnthropicKey } from "@/lib/ai/models";
import { JASON_CORE_VOICE } from "@/lib/ai/jason-identity";
import {
  getEmailTemplate,
  type EmailTemplate,
  type TemplateField,
} from "@/lib/email-templates/templates";
import {
  buildDeterministicTemplateDraft,
  looksLikeBrokenTemplateFill,
} from "@/lib/email-templates/relationship";
import {
  copiesNoteWording,
  fitTemplateValues,
  restoreBrandCaps,
  stripEmDashes,
} from "@/lib/email-templates/render";
import { looksLikeUnwantedReintro } from "@/lib/email-builder/polish";
import { loadEmailBuilderRelationshipContext } from "@/lib/server-actions/email-builder-context";

function parseText(raw: string): string | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as { text?: unknown };
    return typeof parsed.text === "string" ? parsed.text.trim() : null;
  } catch {
    return null;
  }
}

function parseDraft(raw: string): { subject: string; body: string } | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as {
      subject?: unknown;
      body?: unknown;
    };
    const subject =
      typeof parsed.subject === "string" ? parsed.subject.trim() : "";
    const body = typeof parsed.body === "string" ? parsed.body.trim() : "";
    if (!body) return null;
    return { subject, body };
  } catch {
    return null;
  }
}

async function recastOne(
  field: TemplateField,
  notes: string
): Promise<string | null> {
  const slot = field.slot ?? "phrase";
  if (slot === "phrase") return null;

  const shape =
    slot === "sentence"
      ? "one standalone email sentence (period at the end)"
      : "a short mid-sentence phrase, no period, no leading capital We";

  const system = `You rewrite Jason Kuperman's form notes into email copy.
Direct, no fluff. Preserve brand caps: Chiat/Day, OUTFRONT, TBWA, Omnicom.
Do not copy five or more words in a row from the notes.
Return STRICT JSON only: {"text":"..."}`;

  const prompt = `Field: ${field.label}
Slot: ${shape}
Notes: ${JSON.stringify(notes)}

Rewrite the notes into ${shape}. Keep the facts. New wording.`;

  const providerOptions = hasDirectAnthropicKey()
    ? { anthropic: { thinking: { type: "disabled" as const } } }
    : undefined;

  const run = async (content: string) => {
    const { text } = await generateText({
      model: heavyModel(),
      maxOutputTokens: 220,
      system,
      messages: [{ role: "user", content }],
      providerOptions,
    });
    return parseText(text);
  };

  try {
    let text = await run(prompt);
    if (text && copiesNoteWording(text, notes)) {
      const retry = await run(
        `${prompt}\n\nYour last answer copied the notes. New wording only.\nPrevious: ${JSON.stringify(text)}`
      );
      if (retry) text = retry;
    }
    if (!text) return null;
    if (copiesNoteWording(text, notes)) return null;
    return restoreBrandCaps(text);
  } catch (err) {
    console.error("[email-templates.recastOne]", err);
    return null;
  }
}

/**
 * Turn template fill-ins into copy that can sit in the email.
 * Name stays as typed. Sentence/clause fields are rewritten when the model
 * is available; otherwise they are fitted locally (clause lowercase, etc.).
 */
export async function recastTemplateValues(input: {
  templateId: string;
  values: Record<string, string>;
}): Promise<{ values: Record<string, string> }> {
  const tmpl = getEmailTemplate(input.templateId);
  if (!tmpl) return { values: input.values };

  const fitted = fitTemplateValues(tmpl, input.values);
  const out = { ...fitted };

  await Promise.all(
    tmpl.fields.map(async (field) => {
      if (field.fromContactFirstName) return;
      if (field.slot !== "sentence" && field.slot !== "clause") return;
      const notes = (input.values[field.key] ?? "").trim();
      if (!notes) return;
      const recast = await recastOne(field, notes);
      if (recast) out[field.key] = recast;
    })
  );

  return { values: out };
}

function personalizationFields(tmpl: EmailTemplate): TemplateField[] {
  return tmpl.fields.filter((f) => !f.fromContactFirstName);
}

function needsAiDraft(tmpl: EmailTemplate): boolean {
  return personalizationFields(tmpl).some(
    (f) => f.slot === "sentence" || f.slot === "clause" || f.slot === "phrase"
  );
}

function describeFieldNotes(
  tmpl: EmailTemplate,
  values: Record<string, string>
): string {
  return personalizationFields(tmpl)
    .map((f) => {
      const note = (values[f.key] ?? "").trim();
      if (!note) return null;
      return `- ${f.label} (${f.key}): ${JSON.stringify(note)}`;
    })
    .filter(Boolean)
    .join("\n");
}

function draftLooksBad(
  draft: { subject: string; body: string },
  values: Record<string, string>,
  opts?: { banReintro?: boolean }
): boolean {
  if (looksLikeBrokenTemplateFill(draft.body)) return true;
  if (opts?.banReintro && looksLikeUnwantedReintro(draft.body)) return true;
  const notes = Object.values(values)
    .map((v) => v.trim())
    .filter((v) => v.split(/\s+/).length >= 5);
  for (const note of notes) {
    if (
      copiesNoteWording(draft.body, note) ||
      copiesNoteWording(draft.subject, note)
    ) {
      return true;
    }
  }
  return false;
}

export type DraftTemplateEmailResult = {
  subject: string;
  body: string;
  values: Record<string, string>;
  source: "ai" | "fallback";
  contextSources: string[];
};

/**
 * Draft the full email from a Custom Comms template + form notes + JasonOS
 * relationship history for the selected contact.
 */
export async function draftTemplateEmail(input: {
  templateId: string;
  values: Record<string, string>;
  contactId?: string | null;
  recipientName?: string;
  recipientFirm?: string | null;
  recipientEmail?: string | null;
}): Promise<DraftTemplateEmailResult> {
  const tmpl = getEmailTemplate(input.templateId);
  if (!tmpl) {
    return {
      subject: "",
      body: "",
      values: input.values,
      source: "fallback",
      contextSources: [],
    };
  }

  const fallback = buildDeterministicTemplateDraft(tmpl, input.values);
  const emptyContext = {
    promptBlock: "",
    hasSignal: false,
    sourceNames: [] as string[],
    stance: "first_touch" as const,
    stanceInstructions: "",
  };

  const relationship = input.contactId?.trim()
    ? await loadEmailBuilderRelationshipContext({
        contactId: input.contactId.trim(),
        recipient: {
          name: input.recipientName ?? input.values.name ?? "",
          firm: input.recipientFirm ?? null,
          title: null,
          email: input.recipientEmail ?? null,
        },
      })
    : emptyContext;

  // Always AI-draft when we have JasonOS history for this contact — even
  // name-only templates should use the relationship brief / email history.
  if (!needsAiDraft(tmpl) && !relationship.hasSignal) {
    return { ...fallback, source: "fallback", contextSources: relationship.sourceNames };
  }

  const name = (input.values.name ?? "").trim() || "there";
  const notesBlock = describeFieldNotes(tmpl, input.values);
  const recipientLine = [
    input.recipientName?.trim() || null,
    input.recipientFirm?.trim()
      ? `at ${input.recipientFirm.trim()}`
      : null,
    input.recipientEmail?.trim() || null,
  ]
    .filter(Boolean)
    .join(" · ");

  const system = `${JASON_CORE_VOICE}

You are drafting ONE outbound email FROM Jason using a reconnect template as a STYLE GUIDE, not as fill-in-the-blank copy.

Return STRICT JSON only:
{"subject":"...","body":"..."}

Rules:
- Sound like Jason wrote it. Direct, anti-fluff. No exclamation points. No em dashes.
- Greet by first name (${JSON.stringify(name)}). Sign off "Best," then "Jason" on the next line (or match the template's sign-off).
- Form NOTES are private briefing. Rewrite into natural sentences. NEVER paste notes after "at", "because", "back at", or similar.
- JASONOS RELATIONSHIP CONTEXT is live history from the contact card (relationship brief, Gmail, meetings, touches). Prefer it for facts about past communication. Do not paste threads or CRM diary lines.
- Bad: "We worked together back at Never worked together but went to college together..."
- Good: "We went to Vassar together and never worked together, which feels like several lifetimes ago now."
- If notes say they never worked together / only college / haven't spoken since, say that. Do NOT invent a shared job or employer.
- If notes are a short company/project name, the classic "we worked together back at X" frame is fine.
- Keep the template's intent and tone (acknowledge public success when that is the template, etc.).
- Keep Jason's bio roughly aligned with the template ONLY on true first-touch / low-recall reconnect. If JasonOS has history (prior email, brief, meetings), skip the bio entirely and write a short follow-up.
- Subject should match the template's idea (e.g. "From the Vassar College days") using the era/notes - not a generic subject.
- Do not invent facts, numbers, or shared history that are not in the notes, template, or JasonOS relationship context.
- Never reintroduce as "Jason Kuperman", use "crossed paths" / "wanted to reconnect", or dump credentials ("my background spans…", Omnicom/OUTFRONT years) when JasonOS already has history — treat that as a short follow-up.
- Preserve brand caps: Chiat/Day, OUTFRONT, TBWA, Omnicom.`;

  const prompt = `Template: ${tmpl.title} (${tmpl.id})
Blurb: ${tmpl.blurb}

Subject style guide:
${tmpl.subjectTemplate}

Body style guide (structure and tone - do NOT leave {{placeholders}} or paste raw notes into them):
${tmpl.bodyTemplate}

Recipient: ${recipientLine || name}

${relationship.promptBlock || "(No JasonOS relationship context loaded for this contact.)"}

SOURCE NOTES from the form (paraphrase; do not paste):
${notesBlock || "(none beyond the name)"}

Filled name: ${JSON.stringify(name)}

Write the finished email now as JSON. Natural sentences grounded in JasonOS context + form notes. Honor RELATIONSHIP STANCE.`;

  const providerOptions = hasDirectAnthropicKey()
    ? { anthropic: { thinking: { type: "disabled" as const } } }
    : undefined;

  const run = async (content: string) => {
    const { text } = await generateText({
      model: heavyModel(),
      maxOutputTokens: 1100,
      system,
      messages: [{ role: "user", content }],
      providerOptions,
    });
    return parseDraft(text);
  };

  const banReintro = relationship.stance !== "first_touch";

  try {
    let draft = await run(prompt);
    if (draft && draftLooksBad(draft, input.values, { banReintro })) {
      const retry = await run(
        `${prompt}

Rewrite. The previous draft pasted form notes, forced a workplace frame that contradicts the notes, OR reintroduced Jason / dumped a career bio when JasonOS already has history. Write a short follow-up they already know — no "Jason Kuperman", no Omnicom/OUTFRONT bio. JSON only.

Previous:
${JSON.stringify(draft)}`
      );
      if (retry) draft = retry;
    }
    if (!draft || draftLooksBad(draft, input.values, { banReintro })) {
      return {
        ...fallback,
        source: "fallback",
        contextSources: relationship.sourceNames,
      };
    }
    return {
      subject: stripEmDashes(restoreBrandCaps(draft.subject)),
      body: stripEmDashes(restoreBrandCaps(draft.body)),
      values: fallback.values,
      source: "ai",
      contextSources: relationship.sourceNames,
    };
  } catch (err) {
    console.error("[email-templates.draftTemplateEmail]", err);
    return {
      ...fallback,
      source: "fallback",
      contextSources: relationship.sourceNames,
    };
  }
}
