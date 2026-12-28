import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { purgeDeletedTasks } from "@/modules/tasks";

const HOUR = 3_600_000;
export const TASK_PURGE_AFTER_MS = 24 * HOUR; // REQ-009
export const UNVERIFIED_ACCOUNT_MAX_AGE_MS = 7 * 24 * HOUR; // SEC-002
/** Longest rate-limit window is 1 h; keep a day so nothing live is removed. */
export const RATE_LIMIT_KEEP_MS = 24 * HOUR;

export type CleanupResult = {
  tasks: number;
  sessions: number;
  emailTokens: number;
  rateLimits: number;
  unverifiedUsers: number;
};

/** Hourly housekeeping. Each statement is independent and idempotent. */
export async function runCleanup(db: Db, now: Date = new Date()): Promise<CleanupResult> {
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  const at = now.toISOString();
  const n = (r: { count: number | string | null }) => Number(r.count ?? 0);
  const tasks = await purgeDeletedTasks(TASK_PURGE_AFTER_MS / HOUR, now);
  const sessions = await db.execute(
    sql`delete from sessions where expires_at < ${at}::timestamptz`,
  );
  const emailTokens = await db.execute(
    sql`delete from email_tokens where expires_at < ${at}::timestamptz`,
  );
  const rateLimits = await db.execute(
    sql`delete from rate_limits where window_start < ${ago(RATE_LIMIT_KEEP_MS)}::timestamptz`,
  );
  const unverifiedUsers = await db.execute(
    sql`delete from users where email_verified_at is null and role = 'user'
        and created_at < ${ago(UNVERIFIED_ACCOUNT_MAX_AGE_MS)}::timestamptz`,
  );
  return {
    tasks,
    sessions: n(sessions),
    emailTokens: n(emailTokens),
    rateLimits: n(rateLimits),
    unverifiedUsers: n(unverifiedUsers),
  };
}
