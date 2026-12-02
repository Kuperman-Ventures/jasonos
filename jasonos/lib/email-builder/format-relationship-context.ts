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

  if (input.brief?.summary?.trim()) {
    lines.push("[relationship_brief]");
    lines.push(clip(input.brief.summary, 1200));
    lines.push("");
  }

  if (input.brief) {
    const open = input.brief.commitments.filter(
      (c) => c.status === "open" || c.status === "awaiting" || c.status === "overdue"
    );
    if (open.length) {
      lines.push("[open_commitments]");
      for (const c of open.slice(0, 8)) {
        lines.push(
          `- (${c.direction}, ${c.status}) ${c.text}${c.due ? ` due ${c.due}` : ""}`
        );
      }
      lines.push("");
    }
    if (input.brief.topics.length) {
      lines.push("[topics]");
      for (const t of input.brief.topics.slice(0, 6)) {
        lines.push(`- ${t.text}`);
      }
      lines.push("");
    }
    if (input.brief.remember.length) {
      lines.push("[remember]");
      for (const r of input.brief.remember.slice(0, 6)) {
        lines.push(`- ${r.text}`);
      }
      lines.push("");
    }
    if (input.brief.nextMove?.text) {
      lines.push(`[next_move] ${input.brief.nextMove.text}`);
      lines.push("");
    }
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

  if (!anySource && !input.brief?.summary) {
    lines.push(
      "(No prior email / meeting / touch history found for this contact in JasonOS yet.)"
    );
  }

  return lines.join("\n").trim();
}

export function relationshipContextHasSignal(
  input: RelationshipContextInput
): boolean {
  if (input.brief?.summary?.trim()) return true;
  if (input.recentTouches.length > 0) return true;
  return input.sources.some((s) => s.found && !!s.summary?.trim());
}
