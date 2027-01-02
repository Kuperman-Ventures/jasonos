import { addDaysYmd, etToday, mondayStartOfWeekYmd } from "@/lib/dates";

export type TouchCapsule = "Today" | "Yesterday" | "This Week";

/**
 * Capsule for a People row. Today and Yesterday win even when yesterday
 * falls in the previous Monday–Sunday week. This Week is the rest of the
 * current Eastern week. Older touches, future dates, and missing dates
 * get no capsule.
 */

/** Calendar day from a stored last-touch value. Dates arrive as YYYY-MM-DD. */
export function touchDay(lastTouchDate: string | null | undefined): string | null {
  if (!lastTouchDate) return null;
  const day = lastTouchDate.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export function touchCapsuleLabel(
  lastTouchDate: string | null | undefined,
  today: string = etToday()
): TouchCapsule | null {
  const day = touchDay(lastTouchDate);
  if (!day) return null;
  if (day === today) return "Today";
  const yesterday = addDaysYmd(today, -1);
  if (day === yesterday) return "Yesterday";
  const weekStart = mondayStartOfWeekYmd(today);
  if (day >= weekStart && day < yesterday) return "This Week";
  return null;
}
