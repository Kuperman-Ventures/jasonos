"use server";

// Email Builder — turn goals + private briefing notes into a first-draft
// email in Jason's voice. AI only: if the model is unavailable or returns
// pasted form notes, return an error and do not ship a local Mad-Libs draft.

import { generateText } from "ai";
import { heavyModel, hasDirectAnthropicKey } from "@/lib/ai/models";
import { JASON_CORE_VOICE } from "@/lib/ai/jason-identity";
import { stripEmDashes } from "@/lib/email-templates/render";
import {
  describeAnswers,
  GOAL_OPTIONS,
  LAST_SPOKE_OPTIONS,
  goalGuidanceForPrompt,
  type BuilderAnswers,
} from "@/lib/email-builder/model";
import {
  looksLikePastedNotes,
  polishBuilderDraft,
} from "@/lib/email-builder/polish";
import { resolveAnswerTags } from "@/lib/server-actions/email-builder-phrases";
import { labelForTag } from "@/lib/email-builder/phrases";
import { loadEmailBuilderRelationshipContext } from "@/lib/server-actions/email-builder-context";

export interface BuilderRecipient {
  /** JasonOS contact id — required so we can load relationship history. */
  id: string;
  name: string;
  firm: string | null;
  title: string | null;
  email: string | null;
}

export interface BuilderDraft {
  subject: string;
  body: string;
}

export type GenerateBuilderResult =
  | {
      ok: true;
      draft: BuilderDraft;
      source: "ai";
      contextSources: string[];
    }
  | { ok: false; error: string; draft: null; source: "error" };

function safeParseDraft(text: string): BuilderDraft | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as {
      subject?: unknown;
      body?: unknown;
    };
    const subject = typeof parsed.subject === "string" ? parsed.subject : "";
    const body = typeof parsed.body === "string" ? parsed.body : "";
    if (!body.trim()) return null;
    return { subject: subject.trim(), body: body.trim() };
  } catch {
    return null;
  }
}

const EMPTY_SUBJECT_FALLBACK = "Quick note";

export async function generateBuilderEmail(input: {
  recipient: BuilderRecipient;
  answers: BuilderAnswers;
}): Promise<GenerateBuilderResult> {
  const { recipient, answers } = input;
  if (!recipient.id?.trim()) {
    return {
      ok: false,
      error: "Pick a JasonOS contact so the draft can use relationship history.",
      draft: null,
      source: "error",
    };
  }

  const relationship = await loadEmailBuilderRelationshipContext({
    contactId: recipient.id,
    recipient: {
      name: recipient.name,
      firm: recipient.firm,
      title: recipient.title,
      email: recipient.email,
    },
  });

  const answerTags = await resolveAnswerTags(answers);

  const structuredBits: string[] = [];
  if (answerTags.relationship.length) {
    structuredBits.push(
      `Relationship tags: ${answerTags.relationship.map(labelForTag).join(", ")}.`
    );
  }
  if (answerTags.detail.length) {
    structuredBits.push(
      `Topic tags: ${answerTags.detail.map(labelForTag).join(", ")}.`
    );
  }
  if (answerTags.ask.length) {
    structuredBits.push(
      `Ask tags: ${answerTags.ask.map(labelForTag).join(", ")}.`
    );
  }

  const lengthGuide =
    answers.length === "short"
      ? "3-4 sentences, one short paragraph."
      : answers.length === "detailed"
        ? "3 or more short paragraphs."
        : "2 short paragraphs.";

  const recipientLine = [
    recipient.name,
    recipient.title ? recipient.title : null,
    recipient.firm ? `at ${recipient.firm}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const lastSpoke =
    LAST_SPOKE_OPTIONS.find((o) => o.key === answers.lastSpoke)?.label ??
    answers.lastSpoke;

  const goalLabels = answers.goals
    .map((g) => GOAL_OPTIONS.find((o) => o.key === g)?.label ?? g)
    .join(", ");

  const firstName =
    recipient.name.trim().split(/\s+/)[0] || "there";

  const system = `${JASON_CORE_VOICE}

You are drafting a single outbound email FROM Jason. Return STRICT JSON only:
{"subject": "...", "body": "..."}

PRIVATE BRIEFING vs EMAIL:
- Free-text form fields are PRIVATE BRIEFING for you alone. Brain dump. Never paste them. Never lightly paraphrase a whole note into a sentence.
- JASONOS RELATIONSHIP CONTEXT is live history from the contact card: relationship brief, Gmail, meetings (Granola/Wispr), CRM, touches. You MUST use specific facts from it (topics, open loops, last touch, next move) so the email could only be about this person. Do not paste threads or CRM diary lines.
- Prefer JasonOS history over form notes when they conflict on facts about past communication.
- If a relationship brief / next move is present, the email should clearly reflect that reality (e.g. prior outbound with no reply → short nudge; Ground Truth interest → ask in second person).
- Selected GOALS are the purpose of the email. The ask / intent from goals (and the ask briefing) may appear in the email in Jason's voice.
- Background facts (how you know them, news, prior outreach) inform tone and hooks. Prior-outreach / no-reply CRM meta must NOT appear as copy — but DO use that history to calibrate (gentle nudge vs cold reopen vs reply).
- Write like a sharp human email informed by the briefing + JasonOS history — multi-sentence prose when needed — not a questionnaire fill-in.
- Do not invent shared history. If JasonOS has no history, lean on form briefing only.

REINTRO / BIO (critical):
- Bad (when JasonOS already has history): "We crossed paths at Omnicom a while back - Jason Kuperman. I spent six years at Omnicom… eight years at OUTFRONT…"
- Also bad: "We crossed paths briefly through Omnicom, so I wanted to reconnect now that you've brought Ground Truth into the fold. … my background spans programmatic OOH, audience targeting, and AI-augmented GTM…"
- Good (follow-up after prior Ground Truth note): "Wanted to bump my earlier note on Ground Truth. Would you have 20-30 minutes to talk about where ZeroToOne is taking it and whether I could help?"
- Never put "Jason Kuperman" in the body. Sign-off is enough.
- No crossed-paths / reconnect framing and no credential dump when stance is follow_up or warm_known — even without the full name.
- Career bio dumps are only for true first-touch / low-recall reconnect — not when there is already outbound email or a relationship brief.

Hard bans:
- No "I hope this finds you well", "circling back", "just wanted to", "touching base". No exclamation points. No em dashes.
- No third-person about the recipient ("he", "she", "they bought", "meet with him").
- No CRM diary lines ("I reached out in July", "he did not respond", "didn't hear back").
- Do not default to warm-reconnect / "it's been too long" unless "Warm reconnect" is selected.
- Warm reconnect ≠ Catch-up. Never use reconnect framing for meeting-only, catch-up, follow-up, thanks, congrats, cold, or pitch unless reconnect is also selected.
- Only include a Jason bio when Warm reconnect or Cold first touch needs it (low recall / never met) AND JasonOS stance is first_touch. Skip bio dumps for meeting / catch-up / follow-up when history exists.
- Length: ${lengthGuide}
- When "Book a meeting" is selected, close with a specific low-friction ask (20-30 minutes, next couple of weeks) unless the ask briefing already implies a clearer meeting ask — then write that ask in second person.
- Do not invent facts, shared history, or numbers that aren't in the briefing or JasonOS relationship context.

Goal-specific instructions:
${goalGuidanceForPrompt(answers.goals)}

Greet ${JSON.stringify(firstName)}. Sign off "- Jason".`;

  const prompt = `Recipient: ${recipientLine || recipient.name}
Last contact (form): ${lastSpoke}
Selected goals (THIS is what the email is for): ${goalLabels || "(none)"}

${relationship.promptBlock}

PRIVATE FORM BRIEFING (brain dump — do not paste; goals / ask intent may appear rewritten):
${describeAnswers(answers)}
${
  structuredBits.length
    ? `\nConfirmed structured tags (meaning only):\n${structuredBits.map((b) => `- ${b}`).join("\n")}`
    : ""
}

Write the finished email as JSON. Natural Jason prose grounded in JasonOS relationship context + form goals. Briefing informs; it is not the draft.`;

  const providerOptions = hasDirectAnthropicKey()
    ? {
        anthropic: {
          thinking: { type: "disabled" as const },
        },
      }
    : undefined;

  const fail = (error: string): GenerateBuilderResult => ({
    ok: false,
    error,
    draft: null,
    source: "error",
  });

  const runDraft = async (userContent: string) => {
    const { text } = await generateText({
      model: heavyModel(),
      maxOutputTokens: 900,
      system,
      messages: [{ role: "user", content: userContent }],
      providerOptions,
    });
    return safeParseDraft(text);
  };

  try {
    let parsed = await runDraft(prompt);
    const banReintro = relationship.stance !== "first_touch";
    if (parsed && looksLikePastedNotes(parsed.body, answers, { banReintro })) {
      const retry = await runDraft(
        `${prompt}

Rewrite. The previous body was wrong: briefing as copy, OR cold reconnect / "crossed paths" / "wanted to reconnect", OR a career credential dump, when JasonOS already has history. Short follow-up only. No "Jason Kuperman". No Omnicom overlap framing. No "my background spans…". JSON only.

Previous body:
${parsed.body}`
      );
      if (retry) parsed = retry;
    }

    if (!parsed) {
      return fail(
        "Couldn't get a usable draft from the AI. Try again in a moment — no local filler draft."
      );
    }

    const polished = polishBuilderDraft({
      subject: stripEmDashes(parsed.subject) || EMPTY_SUBJECT_FALLBACK,
      body: stripEmDashes(parsed.body),
    });

    if (looksLikePastedNotes(polished.body, answers, { banReintro })) {
      return fail(
        "The AI wrote a reconnect/bio dump or pasted briefing. Try again — history says this should be a short follow-up, not a cold intro."
      );
    }

    return {
      ok: true,
      draft: polished,
      source: "ai",
      contextSources: relationship.sourceNames,
    };
  } catch (err) {
    console.error("[email-builder.generateBuilderEmail]", err);
    return fail(
      "Couldn't reach the drafting model. No draft was created — try again when AI is available."
    );
  }
}
