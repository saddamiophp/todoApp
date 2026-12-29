import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/db";
import { getConfig } from "@/lib/config";

/**
 * REQ-017 dashboard metrics. All days are UTC calendar days. Computed fresh on every request
 * (well inside the 5-minute staleness limit); each metric is one indexed SQL query.
 *
 * Definitions:
 *  - Excluded (R8): users with role admin, or whose email domain is in INTERNAL_EMAIL_DOMAINS.
 *    Anonymised events (user deleted) have no user, so they only count in the per-day task totals.
 *  - Active user: has an `app_opened` or any task_* event (created/completed/reopened/deleted/restored).
 *  - Verification rate: of users who signed up in the range, the share that verified (as of now).
 *  - Activation rate: of verified users who signed up in the range, the share who created a task
 *    within 24 hours of verifying their email.
 *  - Retention Dn: share of a weekly (Monday-start) sign-up cohort active exactly n days after
 *    their sign-up day; only users whose day n has fully elapsed are counted.
 */
export const ACTIVITY_TYPES = [
  "app_opened",
  "task_created",
  "task_completed",
  "task_reopened",
  "task_deleted",
  "task_restored",
] as const;

export const MAX_RANGE_DAYS = 366;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type MetricsRange = { from: string; to: string };

export function utcDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return utcDate(d);
}

/** Default: the last 30 days including today. Throws on an invalid range. */
export function resolveRange(from?: string, to?: string, now = new Date()): MetricsRange {
  const end = to ?? utcDate(now);
  const start = from ?? addDays(end, -29);
  for (const d of [start, end]) {
    // Round-trip so impossible dates such as 2026-02-30 (which Date.parse rolls over) are rejected.
    const parsed = new Date(`${d}T00:00:00Z`);
    if (!DAY_RE.test(d) || Number.isNaN(parsed.getTime()) || utcDate(parsed) !== d) {
      throw new RangeError("Dates must be YYYY-MM-DD");
    }
  }
  if (start > end) throw new RangeError("'from' must not be after 'to'");
  if (
    new Date(`${end}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime() >
    MAX_RANGE_DAYS * 86_400_000
  ) {
    throw new RangeError(`Range cannot exceed ${MAX_RANGE_DAYS} days`);
  }
  return { from: start, to: end };
}

export type Metrics = {
  range: MetricsRange;
  generatedAt: string;
  totalUsers: number;
  signupsPerDay: { day: string; count: number }[];
  verification: { signedUp: number; verified: number; rate: number | null };
  activeUsers: { day: string; dau: number; wau: number; mau: number }[];
  current: { dau: number; wau: number; mau: number };
  tasksPerDay: { day: string; created: number; completed: number }[];
  activation: { verifiedUsers: number; activated: number; rate: number | null };
  retention: {
    cohortWeek: string;
    size: number;
    d1: RetentionCell;
    d7: RetentionCell;
    d30: RetentionCell;
  }[];
};
type RetentionCell = { eligible: number; retained: number; rate: number | null };

const rate = (num: number, den: number) => (den === 0 ? null : num / den);

function rows<T>(res: unknown): T[] {
  return Array.from(res as Iterable<T>);
}

export async function getMetrics(range: MetricsRange, now = new Date()): Promise<Metrics> {
  const db = getDb();
  const { from, to } = range;
  const domains = getConfig().INTERNAL_EMAIL_DOMAINS.join(",");
  const nowTs = now.toISOString();
  const activity = sql.join(
    ACTIVITY_TYPES.map((t) => sql`${t}`),
    sql`, `,
  );

  // Non-excluded users (admins and internal domains removed).
  const eligibleUsers: SQL = sql`
    select id, created_at, email_verified_at, (created_at at time zone 'UTC')::date as signup_day
    from users
    where role <> 'admin'
      and lower(split_part(email::text, '@', 2)) <> all (string_to_array(${domains}, ','))`;

  const fromTs = sql`(${from}::date)::timestamp at time zone 'UTC'`;
  const toEndTs = sql`((${to}::date + 1)::timestamp at time zone 'UTC')`;

  const [total, signups, verification, active, tasksDaily, activation, retention] =
    await Promise.all([
      db.execute(sql`
        with u as (${eligibleUsers})
        select count(*)::int as n from u where created_at < ${toEndTs}`),
      db.execute(sql`
        with u as (${eligibleUsers}),
        d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as day)
        select d.day::text as day, count(u.id)::int as n
        from d left join u on u.signup_day = d.day
        group by d.day order by d.day`),
      db.execute(sql`
        with u as (${eligibleUsers})
        select count(*)::int as signed_up, count(email_verified_at)::int as verified
        from u where created_at >= ${fromTs} and created_at < ${toEndTs}`),
      db.execute(sql`
        with u as (${eligibleUsers}),
        ud as (
          select distinct e.user_id, (e.created_at at time zone 'UTC')::date as day
          from events e join u on u.id = e.user_id
          where e.type in (${activity})
            and e.created_at >= ((${from}::date - 29)::timestamp at time zone 'UTC')
            and e.created_at < ${toEndTs}
        ),
        d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as day)
        select d.day::text as day,
          count(distinct ud.user_id) filter (where ud.day = d.day)::int as dau,
          count(distinct ud.user_id) filter (where ud.day > d.day - 7)::int as wau,
          count(distinct ud.user_id)::int as mau
        from d left join ud on ud.day between d.day - 29 and d.day
        group by d.day order by d.day`),
      db.execute(sql`
        with u as (${eligibleUsers}),
        d as (select generate_series(${from}::date, ${to}::date, interval '1 day')::date as day),
        ev as (
          select (e.created_at at time zone 'UTC')::date as day, e.type
          from events e
          where e.type in ('task_created', 'task_completed')
            and e.created_at >= ${fromTs} and e.created_at < ${toEndTs}
            and (e.user_id is null or e.user_id in (select id from u))
        )
        select d.day::text as day,
          count(ev.type) filter (where ev.type = 'task_created')::int as created,
          count(ev.type) filter (where ev.type = 'task_completed')::int as completed
        from d left join ev on ev.day = d.day
        group by d.day order by d.day`),
      db.execute(sql`
        with u as (${eligibleUsers})
        select count(*)::int as verified_users,
          count(*) filter (where exists (
            select 1 from events e
            where e.user_id = u.id and e.type = 'task_created'
              and e.created_at >= u.email_verified_at
              and e.created_at < u.email_verified_at + interval '24 hours'
          ))::int as activated
        from u
        where email_verified_at is not null
          and created_at >= ${fromTs} and created_at < ${toEndTs}`),
      db.execute(sql`
        with u as (${eligibleUsers}),
        today as (select (${nowTs}::timestamptz at time zone 'UTC')::date as day),
        c as (
          select u.id, u.signup_day, date_trunc('week', u.signup_day)::date as cohort
          from u where u.created_at >= ${fromTs} and u.created_at < ${toEndTs}
        ),
        r as (
          select c.*,
            ${retainedFlags(1)},
            ${retainedFlags(7)},
            ${retainedFlags(30)}
          from c, today
        )
        select cohort::text as cohort, count(*)::int as size,
          count(*) filter (where e1)::int as e1, count(*) filter (where r1)::int as r1,
          count(*) filter (where e7)::int as e7, count(*) filter (where r7)::int as r7,
          count(*) filter (where e30)::int as e30, count(*) filter (where r30)::int as r30
        from r group by cohort order by cohort`),
    ]);

  const v = rows<{ signed_up: number; verified: number }>(verification)[0]!;
  const a = rows<{ verified_users: number; activated: number }>(activation)[0]!;
  const activeUsers = rows<{ day: string; dau: number; wau: number; mau: number }>(active);
  const last = activeUsers[activeUsers.length - 1];
  const cell = (e: number, r: number): RetentionCell => ({
    eligible: e,
    retained: r,
    rate: rate(r, e),
  });

  return {
    range,
    generatedAt: nowTs,
    totalUsers: rows<{ n: number }>(total)[0]!.n,
    signupsPerDay: rows<{ day: string; n: number }>(signups).map((r) => ({
      day: r.day,
      count: r.n,
    })),
    verification: {
      signedUp: v.signed_up,
      verified: v.verified,
      rate: rate(v.verified, v.signed_up),
    },
    activeUsers,
    current: { dau: last?.dau ?? 0, wau: last?.wau ?? 0, mau: last?.mau ?? 0 },
    tasksPerDay: rows<{ day: string; created: number; completed: number }>(tasksDaily),
    activation: {
      verifiedUsers: a.verified_users,
      activated: a.activated,
      rate: rate(a.activated, a.verified_users),
    },
    retention: rows<Record<string, number | string>>(retention).map((r) => ({
      cohortWeek: String(r.cohort),
      size: Number(r.size),
      d1: cell(Number(r.e1), Number(r.r1)),
      d7: cell(Number(r.e7), Number(r.r7)),
      d30: cell(Number(r.e30), Number(r.r30)),
    })),
  };
}

/** SQL columns `e<n>` (day n has fully elapsed) and `r<n>` (active exactly n days after sign-up). */
function retainedFlags(n: number): SQL {
  const eName = sql.raw(`e${n}`);
  const rName = sql.raw(`r${n}`);
  const offset = sql.raw(String(n));
  const activity = sql.join(
    ACTIVITY_TYPES.map((t) => sql`${t}`),
    sql`, `,
  );
  return sql`
    (c.signup_day + ${offset} < today.day) as ${eName},
    (c.signup_day + ${offset} < today.day and exists (
      select 1 from events e
      where e.user_id = c.id and e.type in (${activity})
        and e.created_at >= ((c.signup_day + ${offset})::timestamp at time zone 'UTC')
        and e.created_at < ((c.signup_day + ${offset} + 1)::timestamp at time zone 'UTC')
    )) as ${rName}`;
}
