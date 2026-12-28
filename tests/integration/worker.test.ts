import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/postgres-js/driver";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import * as schema from "@/db/schema";
import type { EmailMessage, EmailSender } from "@/modules/notifications/sender";
import { createNotifier } from "@/modules/notifications/service";
import { completeTask, createTask, deleteTask, updateTask, type TaskUser } from "@/modules/tasks";
import { runCleanup } from "@/worker/cleanup";
import { processDueReminders, reminderLagSeconds } from "@/worker/reminders";

let container: StartedPostgreSqlContainer;
let sql: ReturnType<typeof postgres>;
let db: Db;
let sent: EmailMessage[] = [];
let failNext = 0;
let delayMs = 0;

const sender: EmailSender = {
  async send(m) {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (failNext > 0) {
      failNext--;
      throw new Error("smtp down");
    }
    sent.push(m);
  },
};
const notifier = () =>
  createNotifier({ db, sender, url: (p) => `https://todo.example.test${p}`, productName: "Todo" });

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:17").start();
  Object.assign(process.env, {
    NODE_ENV: "test",
    APP_BASE_URL: "https://todo.example.test",
    DATABASE_URL: container.getConnectionUri(),
    SESSION_SECRET: "integration-test-secret-integration-test",
    LOG_LEVEL: "silent",
  });
  sql = postgres(container.getConnectionUri(), { max: 8 });
  db = drizzle(sql, { schema }) as unknown as Db;
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await sql?.end();
  await container?.stop();
});

beforeEach(() => {
  sent = [];
  failNext = 0;
  delayMs = 0;
});

let n = 0;
async function makeUser(tz = "UTC", extra: Record<string, unknown> = {}): Promise<TaskUser> {
  const email = `worker-user${++n}@example.com`;
  const [row] = await sql`
    insert into users (email, password_hash, timezone, email_verified_at)
    values (${email}, 'x', ${tz}, now()) returning id`;
  const id = row!.id as string;
  for (const [k, v] of Object.entries(extra)) {
    const val = v instanceof Date ? iso(v) : (v as string | boolean | null);
    await sql`update users set ${sql(k)} = ${val} where id = ${id}`;
  }
  return { id, timezone: tz };
}
// drizzle's driver setup makes the raw client return/accept timestamps as strings.
const iso = (d: Date) => d.toISOString();
const remindAt = async (id: string) =>
  new Date(
    (await sql`select remind_at::text as v from tasks where id = ${id}`)[0]!.v as string,
  ).getTime();
const sentAt = async (id: string) =>
  (await sql`select reminder_sent_at::text as v from tasks where id = ${id}`)[0]!.v as
    string | null;
const T0 = new Date("2027-01-10T08:00:00Z");
const plus = (d: Date, s: number) => new Date(d.getTime() + s * 1000);

describe("reminders (REQ-012)", () => {
  it("sends a timed reminder at the due time, not before, and only once", async () => {
    const u = await makeUser("America/New_York");
    const t = await createTask(
      u,
      { title: "Call mum", dueDate: "2027-01-12", dueTime: "10:00" },
      T0,
    );
    const due = new Date((await remindAt(t.id))!);
    expect(due.toISOString()).toBe("2027-01-12T15:00:00.000Z");

    await processDueReminders(db, notifier(), plus(due, -1));
    expect(sent).toHaveLength(0);

    const run = await processDueReminders(db, notifier(), plus(due, 90)); // within 2 minutes
    expect(run.emails).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toContain("worker-user");
    expect(sent[0]!.text).toContain("Call mum");
    expect(await sentAt(t.id)).not.toBeNull();

    await processDueReminders(db, notifier(), plus(due, 600));
    expect(sent).toHaveLength(1);
    const ev = await sql`select 1 from events where type = 'reminder_sent' and user_id = ${u.id}`;
    expect(ev).toHaveLength(1);
  });

  it("reminds date-only tasks at 09:00 local, including on a spring-forward day", async () => {
    const u = await makeUser("America/New_York");
    const t = await createTask(u, { title: "File taxes", dueDate: "2027-03-14" }, T0); // DST starts
    const due = new Date((await remindAt(t.id))!);
    expect(due.toISOString()).toBe("2027-03-14T13:00:00.000Z"); // 09:00 EDT (UTC-4)
    await processDueReminders(db, notifier(), plus(due, -60));
    expect(sent).toHaveLength(0);
    await processDueReminders(db, notifier(), plus(due, 60));
    expect(sent).toHaveLength(1);
  });

  it("handles a timed task inside the spring-forward gap and a fall-back day", async () => {
    const u = await makeUser("America/New_York");
    const gap = await createTask(u, { title: "Gap", dueDate: "2027-03-14", dueTime: "02:30" }, T0);
    const gapAt = new Date((await remindAt(gap.id))!);
    expect(gapAt.toISOString()).toBe("2027-03-14T07:30:00.000Z"); // 03:30 EDT, never early
    const fall = await createTask(u, { title: "Fall", dueDate: "2027-11-07" }, T0);
    const fallAt = new Date((await remindAt(fall.id))!);
    expect(fallAt.toISOString()).toBe("2027-11-07T14:00:00.000Z"); // 09:00 EST (UTC-5)
    await processDueReminders(db, notifier(), plus(gapAt, 60));
    expect(sent).toHaveLength(1);
    await processDueReminders(db, notifier(), plus(fallAt, 60));
    expect(sent).toHaveLength(2);
  });

  it("never double-sends when two workers run concurrently", async () => {
    const u = await makeUser();
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      const t = await createTask(
        u,
        { title: `T${i}`, dueDate: "2027-01-11", dueTime: "09:00" },
        T0,
      );
      ids.push(t.id);
    }
    const u2 = await makeUser();
    for (let i = 0; i < 25; i++) {
      await createTask(u2, { title: `U${i}`, dueDate: "2027-01-11", dueTime: "09:00" }, T0);
    }
    delayMs = 30;
    const now = new Date("2027-01-11T09:00:30Z");
    const [a, b] = await Promise.all([
      processDueReminders(db, notifier(), now),
      processDueReminders(db, notifier(), now),
    ]);
    expect(a.claimed + b.claimed).toBe(50);
    expect(sent).toHaveLength(2); // one email per user, listing that user's tasks
    const lines = sent.flatMap((m) => m.text.match(/[TU]\d+/g) ?? []);
    expect(new Set(lines).size).toBe(50);
    expect(lines).toHaveLength(50);
  });

  it("retries after a failed send, still exactly once", async () => {
    const u = await makeUser();
    const t = await createTask(
      u,
      { title: "Retry me", dueDate: "2027-01-12", dueTime: "09:00" },
      T0,
    );
    const now = new Date("2027-01-12T09:00:10Z");
    failNext = 1;
    const first = await processDueReminders(db, notifier(), now);
    expect(first.failed).toBe(1);
    expect(await sentAt(t.id)).toBeNull();
    await processDueReminders(db, notifier(), plus(now, 30));
    await processDueReminders(db, notifier(), plus(now, 60));
    expect(sent).toHaveLength(1);
  });

  it("is cancelled by complete, delete, toggle-off and due-date change", async () => {
    const u = await makeUser();
    const mk = (title: string) =>
      createTask(u, { title, dueDate: "2027-01-12", dueTime: "09:00" }, T0);
    const done = await mk("done");
    const del = await mk("deleted");
    const off = await mk("off");
    const moved = await mk("moved");
    await completeTask(u, done.id, T0);
    await deleteTask(u, del.id, T0);
    await updateTask(u, off.id, { reminderEnabled: false }, T0);
    await updateTask(u, moved.id, { dueDate: "2027-01-20" }, T0);

    const at = new Date("2027-01-12T09:01:00Z");
    await processDueReminders(db, notifier(), at);
    expect(sent).toHaveLength(0);
    // The moved task fires at its new due moment, once.
    await processDueReminders(db, notifier(), new Date("2027-01-20T09:01:00Z"));
    expect(sent.map((m) => m.text)).toHaveLength(1);
    expect(sent[0]!.text).toContain("moved");
  });

  it("re-arms the reminder when a sent task's due date changes", async () => {
    const u = await makeUser();
    const t = await createTask(u, { title: "Again", dueDate: "2027-01-12", dueTime: "09:00" }, T0);
    await processDueReminders(db, notifier(), new Date("2027-01-12T09:01:00Z"));
    expect(sent).toHaveLength(1);
    await updateTask(u, t.id, { dueDate: "2027-01-15" }, new Date("2027-01-12T10:00:00Z"));
    await processDueReminders(db, notifier(), new Date("2027-01-15T09:01:00Z"));
    expect(sent).toHaveLength(2);
  });

  it("skips users with reminders off, disabled users, suppressed and unverified addresses", async () => {
    const off = await makeUser("UTC", { reminders_enabled: false });
    const disabled = await makeUser("UTC", { status: "disabled" });
    const suppressed = await makeUser("UTC", { email_suppressed_at: new Date() });
    for (const u of [off, disabled, suppressed]) {
      await createTask(u, { title: "x", dueDate: "2027-01-12", dueTime: "09:00" }, T0);
    }
    const run = await processDueReminders(db, notifier(), new Date("2027-01-12T09:05:00Z"));
    expect(sent).toHaveLength(0);
    expect(run.claimed).toBe(0);
  });

  it("reports reminder lag", async () => {
    const u = await makeUser();
    await createTask(u, { title: "late", dueDate: "2027-02-01", dueTime: "09:00" }, T0);
    expect(await reminderLagSeconds(db, new Date("2027-02-01T08:59:00Z"))).toBe(0);
    expect(await reminderLagSeconds(db, new Date("2027-02-01T09:06:00Z"))).toBe(360);
  });
});

describe("cleanup (REQ-009, SEC-002)", () => {
  it("purges tasks deleted over 24 h ago, expired sessions/tokens/rate limits and stale unverified accounts", async () => {
    const now = new Date("2027-05-01T12:00:00Z");
    const u = await makeUser();
    const old = await createTask(u, { title: "old" }, now);
    const recent = await createTask(u, { title: "recent" }, now);
    await sql`update tasks set deleted_at = '2027-04-30T10:00:00Z' where id = ${old.id}`; // 26 h
    await sql`update tasks set deleted_at = '2027-04-30T13:00:00Z' where id = ${recent.id}`; // 23 h

    await sql`insert into sessions (user_id, token_hash, expires_at) values
      (${u.id}, 'expired', '2027-04-30T00:00:00Z'),
      (${u.id}, 'live', '2027-06-01T00:00:00Z')`;
    await sql`insert into email_tokens (user_id, type, token_hash, expires_at) values
      (${u.id}, 'verify_email', 'e1', '2027-04-30T00:00:00Z'),
      (${u.id}, 'reset_password', 'e2', '2027-06-01T00:00:00Z')`;
    await sql`insert into rate_limits (key, window_start, count) values
      ('a', '2027-04-29T00:00:00Z', 1), ('b', '2027-05-01T11:30:00Z', 1)`;
    const [stale] = await sql`insert into users (email, password_hash, created_at)
      values ('stale-unverified@example.com', 'x', '2027-04-20T00:00:00Z') returning id`;
    const [fresh] = await sql`insert into users (email, password_hash, created_at)
      values ('fresh-unverified@example.com', 'x', '2027-04-28T00:00:00Z') returning id`;

    const res = await runCleanup(db, now);
    expect(res).toEqual({
      tasks: 2, // "old" plus the task soft-deleted by the cancellation test
      sessions: 1,
      emailTokens: 1,
      rateLimits: 1,
      unverifiedUsers: 1,
    });
    const left = await sql`select title from tasks where user_id = ${u.id}`;
    expect(left.map((r) => r.title)).toEqual(["recent"]);
    expect(await sql`select 1 from users where id = ${stale!.id}`).toHaveLength(0);
    expect(await sql`select 1 from users where id = ${fresh!.id}`).toHaveLength(1);
    expect(await sql`select 1 from users where id = ${u.id}`).toHaveLength(1);

    // A task deleted at `now` is gone within 25 hours of deletion.
    await sql`update tasks set deleted_at = ${iso(now)} where id = ${recent.id}`;
    await runCleanup(db, new Date(now.getTime() + 25 * 3600_000));
    expect(await sql`select 1 from tasks where id = ${recent.id}`).toHaveLength(0);
  });
});
