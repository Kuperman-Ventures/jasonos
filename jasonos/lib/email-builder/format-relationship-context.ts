import type { RelationshipBrief, BriefStats } from "@/lib/outreach/relationship-brief-types";

export type ContextSourceBlock = {
  source: string;
  found: boolean;
  summary?: string | null;
};

export type ContextTouch = {
  touched_at: string;
  channel: string;
  direction: string;
  brief: string | null;
};

export type RelationshipContextInput = {
  sources: ContextSourceBlock[];
  recentTouches: ContextTouch[];
  brief: RelationshipBrief | null;
  stats: BriefStats | null;
};

const MAX_SOURCE_CHARS = 3500;

function clip(s: string, max = MAX_SOURCE_CHARS): string {
  const t = s.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max).trim()}…`;
}

/**
 * Format JasonOS relationship history for the Email Builder prompt.
 * This is BRIEFING for the model — never email copy.
 */
export function formatRelationshipContextForPrompt(
  input: RelationshipContextInput
): string {
  const lines: string[] = [];
  lines.push(
    "JASONOS RELATIONSHIP CONTEXT (live history for this contact — briefing only, do not paste):"
  );

  if (input.brief) {
    lines.push("[relationship_brief]");
    if (input.brief.summary?.trim()) {
      lines.push(clip(input.brief.summary, 1500));
    }
    if (input.brief.helped.length) {
      lines.push("Helped / value exchanged:");
      for (const h of input.brief.helped.slice(0, 8)) {
        lines.push(`- ${h.text}`);
      }
    }
    const open = input.brief.commitments.filter(
      (c) => c.status === "open" || c.status === "awaiting" || c.status === "overdue"
    );
    if (open.length) {
      lines.push("Open commitments:");
      for (const c of open.slice(0, 8)) {
        lines.push(
          `- (${c.direction}, ${c.status}) ${c.text}${c.due ? ` due ${c.due}` : ""}`
        );
      }
    }
    if (input.brief.topics.length) {
      lines.push("Topics:");
      for (const t of input.brief.topics.slice(0, 8)) {
        lines.push(`- ${t.text}`);
      }
    }
    if (input.brief.remember.length) {
      lines.push("Remember:");
      for (const r of input.brief.remember.slice(0, 8)) {
        lines.push(`- ${r.text}`);
      }
    }
    if (input.brief.nextMove?.text) {
      lines.push(`Suggested next move: ${input.brief.nextMove.text}`);
    }
    lines.push("");
  }

  if (input.stats) {
    const bits: string[] = [];
    if (input.stats.meetingsHeld > 0) {
      bits.push(`${input.stats.meetingsHeld} meetings held`);
    }
    if (input.stats.daysSinceLastTouch != null) {
      bits.push(`${input.stats.daysSinceLastTouch} days since last touch`);
    }
    if (input.stats.introsOffered > 0) {
      bits.push(
        `${input.stats.introsMade}/${input.stats.introsOffered} intros made/offered`
      );
    }
    if (bits.length) {
      lines.push(`[stats] ${bits.join("; ")}`);
      lines.push("");
    }
  }

  let anySource = false;
  for (const source of input.sources) {
    if (!source.found || !source.summary?.trim()) continue;
    anySource = true;
    lines.push(`[${source.source}]`);
    lines.push(clip(source.summary));
    lines.push("");
  }

  if (input.recentTouches.length) {
    anySource = true;
    lines.push("[jasonos_touches]");
    for (const touch of input.recentTouches.slice(0, 10)) {
      const day = touch.touched_at.slice(0, 10);
      const brief = touch.brief ? `: ${touch.brief}` : "";
      lines.push(`- ${day} ${touch.channel} ${touch.direction}${brief}`);
    }
    lines.push("");
  }

  if (!anySource && !relationshipContextHasSignal({ ...input, sources: [] })) {
    lines.push(
      "(No prior email / meeting / touch history found for this contact in JasonOS yet.)"
    );
  }

  return lines.join("\n").trim();
}

export function relationshipContextHasSignal(
  input: RelationshipContextInput
): boolean {
  if (input.brief) {
    if (input.brief.summary?.trim()) return true;
    if (input.brief.helped.length) return true;
    if (input.brief.topics.length) return true;
    if (input.brief.commitments.length) return true;
    if (input.brief.remember.length) return true;
    if (input.brief.nextMove?.text) return true;
  }
  if (input.recentTouches.length > 0) return true;
  return input.sources.some((s) => s.found && !!s.summary?.trim());
}

/** Labels for the UI toast / preview — includes relationship_brief when present. */
export function relationshipContextSourceLabels(
  input: RelationshipContextInput
): string[] {
  const names: string[] = [];
  if (relationshipContextHasSignal({ ...input, sources: [], recentTouches: [] })) {
    names.push("relationship_brief");
  }
  for (const s of input.sources) {
    if (s.found && s.summary?.trim()) names.push(s.source);
  }
  if (input.recentTouches.length) names.push("touches");
  return names;
}

export type DraftRelationshipStance = "first_touch" | "follow_up" | "warm_known";

/**
 * Infer how well Jason already knows this person from JasonOS history.
 * Drives reintro / bio rules in Custom Comms drafts.
 */
export function draftStanceFromRelationshipContext(
  input: RelationshipContextInput
): { stance: DraftRelationshipStance; instructions: string } {
  const blob = [
    input.brief?.summary ?? "",
    ...(input.brief?.commitments.map((c) => c.text) ?? []),
    input.brief?.nextMove?.text ?? "",
    ...input.sources.map((s) => s.summary ?? ""),
    ...input.recentTouches.map(
      (t) => `${t.direction} ${t.channel} ${t.brief ?? ""}`
    ),
  ]
    .join("\n")
    .toLowerCase();

  const priorOutbound =
    /\b(jason sent|outbound|reached out|no response|no reply|follow-?up is on jason|follow up)\b/.test(
      blob
    ) ||
    input.recentTouches.some(
      (t) =>
        t.direction === "outbound" &&
        (t.channel === "gmail" || t.channel === "email" || t.channel === "outlook")
    ) ||
    input.sources.some(
      (s) =>
        s.source === "gmail" &&
        s.found &&
        /\b(with this person|outbound|no reply|sent)\b/i.test(s.summary ?? "")
    );

  const hasMeetingOrDeepHistory =
    (input.stats?.meetingsHeld ?? 0) > 0 ||
    (input.brief?.helped.length ?? 0) > 0 ||
    input.sources.some(
      (s) =>
        (s.source === "granola" || s.source === "wispr") &&
        s.found &&
        !!s.summary?.trim()
    );

  if (priorOutbound || hasMeetingOrDeepHistory) {
    const stance: DraftRelationshipStance = priorOutbound
      ? "follow_up"
      : "warm_known";
    return {
      stance,
      instructions: `RELATIONSHIP STANCE: ${stance.toUpperCase()}
- Jason already has history with this person in JasonOS. This is NOT a cold first touch and NOT a warm reconnect.
- NEVER reintroduce: no "Jason Kuperman", no "I'm Jason", no "we crossed paths…", no "wanted to reconnect now that…".
- NEVER dump credentials / bio: no "my background spans…", no programmatic OOH / audience targeting / location-intelligence résumé lines, no Omnicom/OUTFRONT year counts.
- Bad follow-up (do not write this): "We crossed paths briefly through Omnicom, so I wanted to reconnect now that you've brought Ground Truth into the fold. … my background spans programmatic OOH…"
- Good follow-up: "Wanted to bump my earlier note on Ground Truth. Would you have 20-30 minutes to talk about where ZeroToOne is taking it and whether I could help?"
- ${
        stance === "follow_up"
          ? "Write a short 2–4 sentence nudge that continues the existing thread of interest (e.g. Ground Truth). Assume they already know who Jason is. Lead with the topic / ask — not Omnicom overlap."
          : "Write as someone they already know. Lead with the live topic or ask, not a reintro."
      }
- Keep it short. Pick up the live topic from the relationship brief / history.`,
    };
  }

  if (!relationshipContextHasSignal(input)) {
    return {
      stance: "first_touch",
      instructions: `RELATIONSHIP STANCE: FIRST_TOUCH
- Little or no JasonOS history. A brief who-Jason-is line is allowed only if Cold first touch or Warm reconnect is selected.`,
    };
  }

  return {
    stance: "warm_known",
    instructions: `RELATIONSHIP STANCE: WARM_KNOWN
- JasonOS has relationship context. Do not reintroduce with full name or a career bio dump.
- Use specific facts from the brief/history; write as a continuing relationship.`,
  };
}
