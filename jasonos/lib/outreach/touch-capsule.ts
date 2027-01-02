import { addDaysYmd, etToday, mondayStartOfWeekYmd } from "@/lib/dates";

export type TouchCapsule = "Today" | "Yesterday" | "This Week";

/**
 * Capsule for a People row. Today and Yesterday win even when yesterday
 * falls in the previous Monday–Sunday week. This Week is the rest of the
 * current Eastern week. Older touches, future dates, and missing dates
 * get no capsule.
 */
export function touchCapsuleLabel(
  lastTouchDate: string | null | undefined,
  today: string = etToday()
): TouchCapsule | null {
  if (!lastTouchDate) return null;
  if (lastTouchDate === today) return "Today";
  const yesterday = addDaysYmd(today, -1);
  if (lastTouchDate === yesterday) return "Yesterday";
  const weekStart = mondayStartOfWeekYmd(today);
  if (lastTouchDate >= weekStart && lastTouchDate < yesterday) return "This Week";
  return null;
}
