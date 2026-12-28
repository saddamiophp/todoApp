import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

/**
 * Time-zone rules for tasks (SRD §5.4 "How Today is worked out", REQ-006, REQ-012, risk R4).
 * Due dates/times are stored as local values (date + time-of-day, no zone). Everything below derives
 * instants from them with the owner's IANA zone, so changing the zone never rewrites stored values.
 */

/** Local time of day used for the reminder of a date-only task (REQ-012). */
export const DATE_ONLY_REMINDER_TIME = "09:00:00";
/** A date-only task is due by the end of that local day (REQ-006). */
const END_OF_DAY = "23:59:59.999";

const WALL = "yyyy-MM-dd'T'HH:mm:ss";

/**
 * UTC instant for a local wall-clock time in `timeZone`. Wall times that fall into a spring-forward
 * gap (e.g. 02:30 on the day clocks jump 02:00 to 03:00) do not exist; date-fns-tz resolves them
 * backwards, which would fire reminders early, so they are moved forward past the gap instead.
 * Ambiguous times (fall-back overlap) resolve to the first occurrence.
 */
export function zonedInstant(local: string, timeZone: string): Date {
  const at = fromZonedTime(local, timeZone);
  const wanted = local.slice(0, 19);
  const wall = formatInTimeZone(at, timeZone, WALL);
  if (wall === wanted) return at;
  // Gap: `at` shows an earlier wall time than requested; shift by that difference to land after the gap.
  const shiftMs = Date.parse(`${wanted}Z`) - Date.parse(`${wall}Z`);
  return shiftMs > 0 ? new Date(at.getTime() + shiftMs) : at;
}
export type LocalDue = { dueDate: string | null; dueTime: string | null };

/** "HH:MM" or "HH:MM:SS" → "HH:MM:SS". */
export function normalizeTime(time: string): string {
  return time.length === 5 ? `${time}:00` : time;
}

/** Calendar date (YYYY-MM-DD) of `now` in `timeZone`. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return formatInTimeZone(now, timeZone, "yyyy-MM-dd");
}

/** The UTC instant at which a task becomes overdue: its due time, or the end of its due date. */
export function dueInstant(due: LocalDue, timeZone: string): Date | null {
  if (!due.dueDate) return null;
  return zonedInstant(`${due.dueDate}T${due.dueTime ?? END_OF_DAY}`, timeZone);
}

/** Overdue = the due moment has passed (open-task check is the caller's concern). */
export function isOverdue(due: LocalDue, timeZone: string, now: Date = new Date()): boolean {
  const at = dueInstant(due, timeZone);
  return at !== null && at.getTime() < now.getTime();
}

/** UTC instant of the reminder: at the due time, or 09:00 local on the due date for date-only tasks. */
export function computeRemindAt(due: LocalDue, timeZone: string): Date | null {
  if (!due.dueDate) return null;
  return zonedInstant(`${due.dueDate}T${due.dueTime ?? DATE_ONLY_REMINDER_TIME}`, timeZone);
}
