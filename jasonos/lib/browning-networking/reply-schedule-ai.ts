import "server-only";

import { callClaude } from "@/lib/ai/models";
import { etYmd } from "@/lib/dates";
import {
  mergeReplyReads,
  type ReplyScheduleRead,
} from "./reply-schedule";

export async function refineReplySchedule(input: {
  reply: string;
  now?: Date;
  heuristic: ReplyScheduleRead;
}): Promise<ReplyScheduleRead> {
  if (input.heuristic.pickedOfferedSlot) return input.heuristic;
  if (input.heuristic.notBeforeYmd || input.heuristic.availabilityNote) {
    return input.heuristic;
  }
  const now = input.now ?? new Date();
  try {
    const raw = await callClaude({
      model: "claude-haiku-4-5",
      maxTokens: 250,
      system:
        "Read a networking reply and extract scheduling constraints. Return JSON only: {\"summary\":\"one short sentence for Jason\",\"notBeforeYmd\":\"YYYY-MM-DD or null\",\"availabilityNote\":\"short time-of-day note or null\"}. notBeforeYmd is the first day they can meet, in America/New_York. Use null when they did not name a start date. availabilityNote is only for windows like mornings, after 6pm, or evenings. Do not invent constraints.",
      messages: [
        {
          role: "user",
          content: `Today is ${etYmd(now)}.\nReply:\n${input.reply.slice(0, 1500)}`,
        },
      ],
    });
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return input.heuristic;
    const parsed = JSON.parse(match[0]) as {
      summary?: unknown;
      notBeforeYmd?: unknown;
      availabilityNote?: unknown;
    };
    const notBeforeYmd =
      typeof parsed.notBeforeYmd === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(parsed.notBeforeYmd) &&
      parsed.notBeforeYmd >= etYmd(now)
        ? parsed.notBeforeYmd
        : null;
    return mergeReplyReads(input.heuristic, {
      summary: typeof parsed.summary === "string" ? parsed.summary : undefined,
      notBeforeYmd,
      availabilityNote:
        typeof parsed.availabilityNote === "string" ? parsed.availabilityNote : null,
    });
  } catch (err) {
    console.error("[browning-networking] reply schedule", err);
    return input.heuristic;
  }
}
