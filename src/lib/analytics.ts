import { getDb } from "@/db";
import { events } from "@/db/schema";
import { logger } from "./logger";

/** REQ-016: the ten first-party usage events. */
export const EVENT_NAMES = [
  "user_signed_up",
  "email_verified",
  "user_logged_in",
  "task_created",
  "task_completed",
  "task_reopened",
  "task_deleted",
  "task_restored",
  "reminder_sent",
  "app_opened",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

/** Property keys that must never reach the events table (task content and credentials). */
const FORBIDDEN_KEY = /title|note|password|passwd|token|secret|cookie|authorization|body|content/i;

/** Keeps only primitive, non-sensitive properties. */
export function sanitizeProperties(props: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (FORBIDDEN_KEY.test(k)) continue;
    if (v === null || ["string", "number", "boolean"].includes(typeof v)) {
      out[k] = typeof v === "string" ? v.slice(0, 200) : v;
    }
  }
  return out;
}

/**
 * Minimal product-event tracker (events table). Never throws. Each call writes exactly one row;
 * `app_opened` is deduplicated to one per user per UTC day by a partial unique index.
 */
export async function track(
  type: EventName,
  userId: string | null,
  properties: Record<string, unknown> = {},
): Promise<void> {
  try {
    const q = getDb()
      .insert(events)
      .values({ type, userId, payload: sanitizeProperties(properties) });
    if (type === "app_opened") await q.onConflictDoNothing();
    else await q;
  } catch (err) {
    logger.warn({ err: (err as Error).message, type }, "failed to record event");
  }
}

/** Per-process memo of "user:UTC-day" already recorded, so busy users cost no extra query. */
const openedToday = new Map<string, true>();

function utcDay(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** Records app_opened on a user's first authenticated request of the UTC day. */
export async function trackAppOpened(userId: string, now = new Date()): Promise<void> {
  const key = `${userId}:${utcDay(now)}`;
  if (openedToday.has(key)) return;
  await track("app_opened", userId);
  if (openedToday.size > 50_000) openedToday.clear();
  openedToday.set(key, true);
}

/** Test helper. */
export function resetAppOpenedCache() {
  openedToday.clear();
}
