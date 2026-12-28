import { formatInTimeZone } from "date-fns-tz";
import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { events } from "@/db/schema";
import { logger } from "@/lib/logger";
import type { Notifier } from "@/modules/notifications";

/*
 * Reminder loop (REQ-012). NOTE: this is the one sanctioned cross-owner read of `tasks` outside
 * TaskRepository: the worker acts for every user, so it cannot be owner-scoped.
 *
 * Delivery is at-most-once per due moment: rows are claimed (reminder_sent_at set) in a transaction that
 * uses FOR UPDATE SKIP LOCKED, committed, and only then emailed. Two workers never claim the same row, and a
 * crash after the claim loses that reminder rather than sending it twice. A send that fails is released
 * so the next tick retries it.
 */

export const BATCH_SIZE = 200;

type Claimed = {
  id: string;
  title: string;
  dueDate: string | null;
  dueTime: string | null;
  remindAt: Date;
  userId: string;
  email: string;
  timezone: string;
};

/** Eligibility shared by the claim and the lag metric. */
const ELIGIBLE = sql`t.remind_at is not null
  and t.reminder_sent_at is null
  and t.completed_at is null
  and t.deleted_at is null
  and t.reminder_enabled
  and u.reminders_enabled
  and u.status = 'active'
  and u.email_verified_at is not null
  and u.email_suppressed_at is null`;

export function dueLabel(
  t: Pick<Claimed, "dueDate" | "dueTime" | "timezone" | "remindAt">,
): string {
  if (t.dueDate && !t.dueTime) {
    return formatInTimeZone(new Date(`${t.dueDate}T12:00:00Z`), "UTC", "EEE d MMM");
  }
  return formatInTimeZone(t.remindAt, t.timezone, "EEE d MMM, HH:mm");
}

const uuidList = (ids: string[]) =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

async function claim(db: Db, now: Date): Promise<Claimed[]> {
  return db.transaction(async (tx) => {
    const rows = await tx.execute<{
      id: string;
      title: string;
      due_date: string | null;
      due_time: string | null;
      remind_at: Date;
      user_id: string;
      email: string;
      timezone: string;
    }>(sql`
      select t.id, t.title, t.due_date, t.due_time, t.remind_at, t.user_id, u.email, u.timezone
      from tasks t join users u on u.id = t.user_id
      where t.remind_at <= ${now.toISOString()}::timestamptz and ${ELIGIBLE}
      order by t.remind_at
      limit ${BATCH_SIZE}
      for update of t skip locked`);
    const claimed: Claimed[] = rows.map((r) => ({
      id: r.id,
      title: r.title,
      dueDate: r.due_date,
      dueTime: r.due_time,
      remindAt: new Date(r.remind_at),
      userId: r.user_id,
      email: r.email,
      timezone: r.timezone,
    }));
    if (claimed.length > 0) {
      await tx.execute(
        sql`update tasks set reminder_sent_at = ${now.toISOString()}::timestamptz
            where id in (${uuidList(claimed.map((c) => c.id))})`,
      );
    }
    return claimed;
  });
}

async function release(db: Db, ids: string[], now: Date) {
  if (ids.length === 0) return;
  // Only if still marked by this claim (a due-date edit may have reset it already).
  await db.execute(
    sql`update tasks set reminder_sent_at = null
        where id in (${uuidList(ids)}) and reminder_sent_at = ${now.toISOString()}::timestamptz`,
  );
}

export type ReminderRun = { claimed: number; emails: number; suppressed: number; failed: number };

/** Processes every currently due reminder (in batches) and returns counts. */
export async function processDueReminders(
  db: Db,
  notifier: Notifier,
  now: Date = new Date(),
): Promise<ReminderRun> {
  const run: ReminderRun = { claimed: 0, emails: 0, suppressed: 0, failed: 0 };
  for (;;) {
    const batch = await claim(db, now);
    if (batch.length === 0) break;
    run.claimed += batch.length;

    const byUser = new Map<string, Claimed[]>();
    for (const c of batch) byUser.set(c.userId, [...(byUser.get(c.userId) ?? []), c]);

    for (const [userId, tasks] of byUser) {
      const first = tasks[0]!;
      try {
        const result = await notifier.sendReminder(
          first.email,
          tasks.map((t) => ({ title: t.title, dueLabel: dueLabel(t) })),
        );
        if (result === "suppressed") {
          run.suppressed += tasks.length;
          continue;
        }
        run.emails += 1;
        await db
          .insert(events)
          .values(tasks.map((t) => ({ userId, type: "reminder_sent", payload: { taskId: t.id } })));
      } catch (err) {
        run.failed += tasks.length;
        logger.error({ userId, err: (err as Error).message }, "reminder send failed; will retry");
        await release(
          db,
          tasks.map((t) => t.id),
          now,
        );
      }
    }
    if (batch.length < BATCH_SIZE) break;
  }
  return run;
}

/** Seconds the oldest still-unsent eligible reminder is overdue (0 when nothing is waiting). */
export async function reminderLagSeconds(db: Db, now: Date = new Date()): Promise<number> {
  const rows = await db.execute<{ oldest: Date | null }>(sql`
    select min(t.remind_at) as oldest from tasks t join users u on u.id = t.user_id
    where t.remind_at <= ${now.toISOString()}::timestamptz and ${ELIGIBLE}`);
  const oldest = rows[0]?.oldest;
  return oldest ? Math.max(0, Math.round((now.getTime() - new Date(oldest).getTime()) / 1000)) : 0;
}
