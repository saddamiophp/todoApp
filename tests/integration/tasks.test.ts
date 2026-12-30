import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// requireUser() reads the session cookie through next/headers; tests supply it per call.
let cookieJar: Record<string, string> = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar[name] ? { name, value: cookieJar[name] } : undefined),
  }),
}));

const BASE = "https://todo.example.test";

let container: StartedPostgreSqlContainer;
let sql: ReturnType<typeof postgres>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let h: Record<string, any> = {};

beforeAll(async () => {
  container = await new PostgreSqlContainer("postgres:17").start();
  Object.assign(process.env, {
    NODE_ENV: "test",
    APP_BASE_URL: BASE,
    DATABASE_URL: container.getConnectionUri(),
    SESSION_SECRET: "integration-test-secret-integration-test",
    TRUSTED_PROXY_COUNT: "1",
    LOG_LEVEL: "silent",
  });
  sql = postgres(container.getConnectionUri(), { max: 4 });
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
  h = {
    list: await import("@/app/api/tasks/route"),
    one: await import("@/app/api/tasks/[id]/route"),
    complete: await import("@/app/api/tasks/[id]/complete/route"),
    reopen: await import("@/app/api/tasks/[id]/reopen/route"),
    restore: await import("@/app/api/tasks/[id]/restore/route"),
    me: await import("@/app/api/me/route"),
    auth: await import("@/lib/auth"),
    time: await import("@/modules/tasks/time"),
    tasks: await import("@/modules/tasks"),
  };
});

afterAll(async () => {
  await sql?.end();
  await container?.stop();
});

beforeEach(() => {
  cookieJar = {};
});

// ---------- helpers ----------
type TestUser = { id: string; token: string; tz: string };
let counter = 0;

async function makeUser(tz = "UTC", verified = true): Promise<TestUser> {
  const n = ++counter;
  const [row] = await sql`
    insert into users (email, password_hash, timezone, email_verified_at)
    values (${`tasks-user${n}@example.com`}, 'x', ${tz}, ${verified ? sql`now()` : null})
    returning id`;
  const id = row!.id as string;
  return { id, token: await h.auth.createSession(id), tz };
}

type Res = { status: number; body: any; headers: Headers }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(
  handler: (req: Request, ctx?: { params: Promise<Record<string, string>> }) => Promise<Response>,
  method: string,
  path: string,
  u: TestUser | null,
  opts: { body?: unknown; raw?: string; id?: string } = {},
): Promise<Res> {
  cookieJar = u ? { session: u.token } : {};
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (method !== "GET") headers.origin = BASE;
  const res = await handler(
    new Request(`${BASE}${path}`, {
      method,
      headers,
      body:
        method === "GET" || method === "DELETE"
          ? undefined
          : (opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body))),
    }),
    { params: Promise.resolve<Record<string, string>>(opts.id ? { id: opts.id } : {}) },
  );
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
}

const api = {
  list: (u: TestUser | null, view?: string) =>
    call(h.list.GET, "GET", `/api/tasks${view ? `?view=${view}` : ""}`, u),
  create: (u: TestUser | null, body: unknown) =>
    call(h.list.POST, "POST", "/api/tasks", u, { body }),
  get: (u: TestUser, id: string) => call(h.one.GET, "GET", `/api/tasks/${id}`, u, { id }),
  patch: (u: TestUser, id: string, body: unknown) =>
    call(h.one.PATCH, "PATCH", `/api/tasks/${id}`, u, { id, body }),
  del: (u: TestUser, id: string) => call(h.one.DELETE, "DELETE", `/api/tasks/${id}`, u, { id }),
  complete: (u: TestUser, id: string) =>
    call(h.complete.POST, "POST", `/api/tasks/${id}/complete`, u, { id }),
  reopen: (u: TestUser, id: string) =>
    call(h.reopen.POST, "POST", `/api/tasks/${id}/reopen`, u, { id }),
  restore: (u: TestUser, id: string) =>
    call(h.restore.POST, "POST", `/api/tasks/${id}/restore`, u, { id }),
};

const rowOf = async (id: string) =>
  (await sql`select * from tasks where id = ${id}`)[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const iso = (v: unknown) => new Date(v as string | Date).toISOString();
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const today = (tz: string) => h.time.todayIn(tz) as string;
const titles = (r: Res) => r.body.tasks.map((t: { title: string }) => t.title);

async function seedOpenTasks(userId: string, n: number) {
  await sql`insert into tasks (user_id, title) select ${userId}, 'seed ' || g from generate_series(1, ${n}) g`;
}

// ---------- access ----------
describe("access", () => {
  it("rejects anonymous requests with 401", async () => {
    expect((await api.list(null)).status).toBe(401);
    expect((await api.create(null, { title: "x" })).status).toBe(401);
  });

  it("rejects unverified accounts with 403", async () => {
    const u = await makeUser("UTC", false);
    expect((await api.list(u)).status).toBe(403);
    expect((await api.create(u, { title: "x" })).status).toBe(403);
  });

  it("rejects state-changing requests from another origin with 403", async () => {
    const u = await makeUser();
    cookieJar = { session: u.token };
    const res = await h.list.POST(
      new Request(`${BASE}/api/tasks`, {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ title: "x" }),
      }),
    );
    expect(res.status).toBe(403);
  });
});

// ---------- REQ-005 create ----------
describe("POST /api/tasks (REQ-005, REQ-024)", () => {
  it("creates a task with a random UUID id, trimmed title and defaults", async () => {
    const u = await makeUser();
    const r = await api.create(u, { title: "  Buy milk  " });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({
      title: "Buy milk",
      notes: null,
      dueDate: null,
      dueTime: null,
      reminderEnabled: true,
      completed: false,
      overdue: false,
    });
    expect(r.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const row = await rowOf(r.body.id);
    expect(row.user_id).toBe(u.id);
  });

  it("does not add an empty or whitespace-only title", async () => {
    const u = await makeUser();
    for (const title of ["", "   ", "\n\t"]) {
      const r = await api.create(u, { title });
      expect(r.status).toBe(400);
      expect(r.body.fieldErrors.title).toBeDefined();
    }
    expect((await api.list(u)).body.tasks).toHaveLength(0);
  });

  it("accepts a 500-character title and rejects 501 with a field error", async () => {
    const u = await makeUser();
    expect((await api.create(u, { title: "a".repeat(500) })).status).toBe(201);
    const r = await api.create(u, { title: "a".repeat(501) });
    expect(r.status).toBe(400);
    expect(r.body.fieldErrors.title[0]).toMatch(/500/);
    expect((await api.list(u)).body.tasks).toHaveLength(1);
  });

  it("measures the title length after trimming", async () => {
    const u = await makeUser();
    expect((await api.create(u, { title: ` ${"a".repeat(500)} ` })).status).toBe(201);
  });

  it("accepts notes up to 10,000 characters and rejects more", async () => {
    const u = await makeUser();
    const ok = await api.create(u, { title: "n", notes: "x".repeat(10_000) });
    expect(ok.status).toBe(201);
    const bad = await api.create(u, { title: "n", notes: "x".repeat(10_001) });
    expect(bad.status).toBe(400);
    expect(bad.body.fieldErrors.notes).toBeDefined();
  });

  it("validates dates and times and saves nothing on error", async () => {
    const u = await makeUser();
    const cases: [unknown, string][] = [
      [{ title: "t", dueDate: "2026-13-40" }, "dueDate"],
      [{ title: "t", dueDate: "tomorrow" }, "dueDate"],
      [{ title: "t", dueDate: "2026-06-15", dueTime: "25:00" }, "dueTime"],
      [{ title: "t", dueDate: "2026-06-15", dueTime: "9am" }, "dueTime"],
      [{ title: "t", dueTime: "09:00" }, "dueTime"], // a time needs a date
      [{ title: "t", reminderEnabled: "yes" }, "reminderEnabled"],
    ];
    for (const [body, field] of cases) {
      const r = await api.create(u, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.fieldErrors[field]).toBeDefined();
    }
    expect((await api.list(u)).body.tasks).toHaveLength(0);
  });

  it("rejects unknown and server-owned fields (SEC-001)", async () => {
    const u = await makeUser();
    const other = await makeUser();
    for (const extra of [
      { userId: other.id },
      { completedAt: new Date().toISOString() },
      { deletedAt: new Date().toISOString() },
      { reminderSentAt: new Date().toISOString() },
      { id: "11111111-1111-4111-8111-111111111111" },
      { priority: "high" },
    ]) {
      expect((await api.create(u, { title: "t", ...extra })).status).toBe(400);
    }
    expect((await api.list(u)).body.tasks).toHaveLength(0);
    expect((await api.list(other)).body.tasks).toHaveLength(0);
  });

  it("rejects malformed JSON with 400 and bodies over 100 KB with 413", async () => {
    const u = await makeUser();
    const bad = await call(h.list.POST, "POST", "/api/tasks", u, { raw: "{nope" });
    expect(bad.status).toBe(400);
    const big = await call(h.list.POST, "POST", "/api/tasks", u, {
      raw: JSON.stringify({ title: "t", notes: "x".repeat(101 * 1024) }),
    });
    expect(big.status).toBe(413);
    expect((await api.list(u)).body.tasks).toHaveLength(0);
  });
});

// ---------- REQ-024 cap ----------
describe("10,000 open-task cap (REQ-024)", () => {
  it("refuses the 10,001st open task with a clear error, but completed tasks do not count", async () => {
    const u = await makeUser();
    await seedOpenTasks(u.id, 9_999);
    await sql`insert into tasks (user_id, title, completed_at) select ${u.id}, 'done ' || g, now() from generate_series(1, 5) g`;
    expect((await api.create(u, { title: "the 10,000th" })).status).toBe(201);
    const r = await api.create(u, { title: "one too many" });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/10,000 open tasks/);
    expect((await api.list(u)).body.counts.all).toBe(10_000);
  });

  it("also applies to reopening and restoring", async () => {
    const u = await makeUser();
    const a = (await api.create(u, { title: "will complete" })).body.id;
    const b = (await api.create(u, { title: "will delete" })).body.id;
    await api.complete(u, a);
    await api.del(u, b);
    await seedOpenTasks(u.id, 10_000);
    const reopen = await api.reopen(u, a);
    expect(reopen.status).toBe(409);
    const restore = await api.restore(u, b);
    expect(restore.status).toBe(409);
    expect((await rowOf(a)).completed_at).not.toBeNull();
    expect((await rowOf(b)).deleted_at).not.toBeNull();
  });
});

// ---------- REQ-007 read / patch ----------
describe("GET/PATCH /api/tasks/:id (REQ-007)", () => {
  it("reads a task and edits title, notes, due date/time and reminder flag", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "Original" })).body.id;
    expect((await api.get(u, id)).body.title).toBe("Original");

    const r = await api.patch(u, id, {
      title: "  Edited  ",
      notes: "line one\nline two <b>not html</b>",
      dueDate: "2030-06-15",
      dueTime: "15:30",
      reminderEnabled: false,
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      title: "Edited",
      notes: "line one\nline two <b>not html</b>",
      dueDate: "2030-06-15",
      dueTime: "15:30",
      reminderEnabled: false,
    });
    expect((await api.get(u, id)).body).toMatchObject({ title: "Edited", dueTime: "15:30" });
  });

  it("does not allow clearing the title and keeps the old one", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "Keep me" })).body.id;
    for (const title of ["", "   "]) {
      const r = await api.patch(u, id, { title });
      expect(r.status).toBe(400);
      expect(r.body.fieldErrors.title).toBeDefined();
    }
    expect((await api.get(u, id)).body.title).toBe("Keep me");
  });

  it("clearing the due date also clears the time; clearing notes stores null", async () => {
    const u = await makeUser();
    const id = (
      await api.create(u, { title: "t", notes: "n", dueDate: "2030-06-15", dueTime: "10:00" })
    ).body.id;
    const r = await api.patch(u, id, { dueDate: null, notes: "" });
    expect(r.body).toMatchObject({ dueDate: null, dueTime: null, notes: null });
    const row = await rowOf(id);
    expect(row.due_time).toBeNull();
    expect(row.remind_at).toBeNull();
  });

  it("can clear only the time, and rejects a time without a date", async () => {
    const u = await makeUser();
    const dated = (await api.create(u, { title: "t", dueDate: "2030-06-15", dueTime: "10:00" }))
      .body.id;
    expect((await api.patch(u, dated, { dueTime: null })).body).toMatchObject({
      dueDate: "2030-06-15",
      dueTime: null,
    });
    const undated = (await api.create(u, { title: "t" })).body.id;
    const r = await api.patch(u, undated, { dueTime: "10:00" });
    expect(r.status).toBe(400);
    expect(r.body.fieldErrors.dueTime).toBeDefined();
  });

  it("keeps the existing time when only the date changes", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "t", dueDate: "2030-06-15", dueTime: "10:00" })).body
      .id;
    expect((await api.patch(u, id, { dueDate: "2030-06-20" })).body).toMatchObject({
      dueDate: "2030-06-20",
      dueTime: "10:00",
    });
  });

  it("SEC-001: PATCH with userId, reminderSentAt, deletedAt or completedAt returns 400 and changes nothing", async () => {
    const u = await makeUser();
    const other = await makeUser();
    const id = (await api.create(u, { title: "Untouched", dueDate: "2030-06-15" })).body.id;
    const before = await rowOf(id);
    const forbidden: Record<string, unknown>[] = [
      { userId: other.id },
      { reminderSentAt: new Date().toISOString() },
      { deletedAt: new Date().toISOString() },
      { completedAt: new Date().toISOString() },
      { remindAt: new Date().toISOString() },
      { id: "11111111-1111-4111-8111-111111111111" },
      { createdAt: "2000-01-01T00:00:00Z" },
      // a valid field next to a forbidden one must not be applied either
      { title: "Hijacked", userId: other.id },
      { title: "Hijacked", completedAt: new Date().toISOString() },
    ];
    for (const body of forbidden) {
      const r = await api.patch(u, id, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
    expect(await rowOf(id)).toEqual(before);
    expect((await api.get(other, id)).status).toBe(404);
  });
});

// ---------- REQ-006 reminders ----------
describe("due date, overdue and remind_at (REQ-006)", () => {
  it("computes remind_at in UTC from the owner's zone (date-only â†’ 09:00 local; timed â†’ due time)", async () => {
    const u = await makeUser("Asia/Kolkata");
    const dateOnly = (await api.create(u, { title: "a", dueDate: "2030-06-15" })).body.id;
    const timed = (await api.create(u, { title: "b", dueDate: "2030-06-15", dueTime: "15:00" }))
      .body.id;
    expect(iso((await rowOf(dateOnly)).remind_at)).toBe("2030-06-15T03:30:00.000Z");
    expect(iso((await rowOf(timed)).remind_at)).toBe("2030-06-15T09:30:00.000Z");
    // The stored due date/time are the local values, not shifted.
    const row = await rowOf(timed);
    expect(row.due_date).toBe("2030-06-15");
    expect(row.due_time).toBe("15:00:00");
  });

  it("has no reminder without a due date or with reminders off, and none for moments already past", async () => {
    const u = await makeUser();
    const undated = (await api.create(u, { title: "a" })).body.id;
    const off = (await api.create(u, { title: "b", dueDate: "2030-06-15", reminderEnabled: false }))
      .body.id;
    const past = (await api.create(u, { title: "c", dueDate: "2020-01-01" })).body.id;
    for (const id of [undated, off, past]) expect((await rowOf(id)).remind_at).toBeNull();
  });

  it("recomputes remind_at and re-arms the reminder when the due date changes; turning it off clears it", async () => {
    const u = await makeUser("America/New_York");
    const id = (await api.create(u, { title: "t", dueDate: "2030-03-07" })).body.id;
    expect(iso((await rowOf(id)).remind_at)).toBe("2030-03-07T14:00:00.000Z"); // EST
    await sql`update tasks set reminder_sent_at = now() where id = ${id}`;

    await api.patch(u, id, { dueDate: "2030-07-04" });
    const moved = await rowOf(id);
    expect(iso(moved.remind_at)).toBe("2030-07-04T13:00:00.000Z"); // EDT
    expect(moved.reminder_sent_at).toBeNull();

    await api.patch(u, id, { title: "renamed only" });
    expect(iso((await rowOf(id)).remind_at)).toBe("2030-07-04T13:00:00.000Z");

    await api.patch(u, id, { reminderEnabled: false });
    expect((await rowOf(id)).remind_at).toBeNull();
    await api.patch(u, id, { reminderEnabled: true });
    expect(iso((await rowOf(id)).remind_at)).toBe("2030-07-04T13:00:00.000Z");
  });

  it("changing the profile time zone recomputes remind_at without changing stored dates and times", async () => {
    const u = await makeUser("UTC");
    const id = (await api.create(u, { title: "t", dueDate: "2030-06-15", dueTime: "09:00" })).body
      .id;
    expect(iso((await rowOf(id)).remind_at)).toBe("2030-06-15T09:00:00.000Z");

    cookieJar = { session: u.token };
    const res: Response = await h.me.PATCH(
      new Request(`${BASE}/api/me`, {
        method: "PATCH",
        headers: { origin: BASE, "content-type": "application/json" },
        body: JSON.stringify({ timeZone: "Asia/Tokyo" }),
      }),
    );
    expect(res.status).toBe(200);
    const row = await rowOf(id);
    expect(iso(row.remind_at)).toBe("2030-06-15T00:00:00.000Z");
    expect(row.due_date).toBe("2030-06-15");
    expect(row.due_time).toBe("09:00:00");
  });

  it("marks open tasks overdue in the owner's time zone, and date-only tasks only after their day ends", async () => {
    const u = await makeUser("Pacific/Kiritimati"); // UTC+14
    const t = today(u.tz);
    const yesterday = (await api.create(u, { title: "y", dueDate: addDays(t, -1) })).body;
    const todayDateOnly = (await api.create(u, { title: "d", dueDate: t })).body;
    const todayEarly = (await api.create(u, { title: "e", dueDate: t, dueTime: "00:00" })).body;
    const tomorrow = (await api.create(u, { title: "m", dueDate: addDays(t, 1), dueTime: "00:00" }))
      .body;
    expect(yesterday.overdue).toBe(true);
    expect(todayDateOnly.overdue).toBe(false);
    expect(todayEarly.overdue).toBe(true); // 00:00 local has passed
    expect(tomorrow.overdue).toBe(false);
    await api.complete(u, yesterday.id);
    expect((await api.get(u, yesterday.id)).body.overdue).toBe(false); // completed tasks are never overdue
  });
});

// ---------- REQ-008 complete / reopen ----------
describe("complete and reopen (REQ-008)", () => {
  it("completing moves a task out of All and Today into Completed and records the time", async () => {
    const u = await makeUser();
    const t = today(u.tz);
    const id = (await api.create(u, { title: "do it", dueDate: t })).body.id;
    const r = await api.complete(u, id);
    expect(r.status).toBe(200);
    expect(r.body.completed).toBe(true);
    expect(r.body.completedAt).toBeTruthy();
    expect(titles(await api.list(u, "all"))).not.toContain("do it");
    expect(titles(await api.list(u, "today"))).not.toContain("do it");
    expect(titles(await api.list(u, "completed"))).toEqual(["do it"]);
  });

  it("cancels the pending reminder on completion", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "t", dueDate: "2030-06-15" })).body.id;
    expect((await rowOf(id)).remind_at).not.toBeNull();
    await api.complete(u, id);
    expect((await rowOf(id)).remind_at).toBeNull();
  });

  it("completing twice is idempotent and keeps the first completion time", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "t" })).body.id;
    const first = (await api.complete(u, id)).body.completedAt;
    const second = (await api.complete(u, id)).body.completedAt;
    expect(second).toBe(first);
  });

  it("reopening returns the task to All and Today with its original details and re-arms the reminder", async () => {
    const u = await makeUser();
    const t = today(u.tz);
    const dueDate = addDays(t, 0);
    const id = (await api.create(u, { title: "back", notes: "keep", dueDate, dueTime: "23:59" }))
      .body.id;
    await api.complete(u, id);
    const r = await api.reopen(u, id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      title: "back",
      notes: "keep",
      dueDate,
      dueTime: "23:59",
      completed: false,
      completedAt: null,
    });
    expect(titles(await api.list(u, "all"))).toContain("back");
    expect(titles(await api.list(u, "today"))).toContain("back");
    expect(titles(await api.list(u, "completed"))).not.toContain("back");

    const future = (await api.create(u, { title: "future", dueDate: "2030-06-15" })).body.id;
    await api.complete(u, future);
    await api.reopen(u, future);
    expect(iso((await rowOf(future)).remind_at)).toBe("2030-06-15T09:00:00.000Z");
  });

  it("reopening an open task is a no-op", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "t" })).body.id;
    expect((await api.reopen(u, id)).body.completed).toBe(false);
  });
});

// ---------- REQ-009 delete / restore ----------
describe("soft delete and restore (REQ-009)", () => {
  it("removes the task from every view and from GET, keeping the row for undo", async () => {
    const u = await makeUser();
    const t = today(u.tz);
    const open = (await api.create(u, { title: "open", dueDate: t })).body.id;
    const done = (await api.create(u, { title: "done" })).body.id;
    await api.complete(u, done);
    expect((await api.del(u, open)).status).toBe(200);
    expect((await api.del(u, done)).status).toBe(200);
    for (const view of ["all", "today", "completed"])
      expect((await api.list(u, view)).body.tasks).toEqual([]);
    expect((await api.get(u, open)).status).toBe(404);
    expect((await api.patch(u, open, { title: "x" })).status).toBe(404);
    expect((await api.complete(u, open)).status).toBe(404);
    expect((await api.del(u, open)).status).toBe(404);
    const row = await rowOf(open);
    expect(row.deleted_at).not.toBeNull();
    expect(row.remind_at).toBeNull();
    expect((await api.list(u)).body.counts).toEqual({ all: 0, today: 0, completed: 0 });
  });

  it("restore brings the task back exactly as it was (title, notes, due date, status, reminder)", async () => {
    const u = await makeUser();
    const id = (
      await api.create(u, {
        title: "Undo me",
        notes: "n\nm",
        dueDate: "2030-06-15",
        dueTime: "08:15",
      })
    ).body.id;
    const before = (await api.get(u, id)).body;
    await api.del(u, id);
    const r = await api.restore(u, id);
    expect(r.status).toBe(200);
    expect({ ...r.body, updatedAt: null }).toEqual({ ...before, updatedAt: null });
    expect((await rowOf(id)).deleted_at).toBeNull();
    expect(iso((await rowOf(id)).remind_at)).toBe("2030-06-15T08:15:00.000Z");
    expect(titles(await api.list(u))).toContain("Undo me");

    const doneId = (await api.create(u, { title: "was done" })).body.id;
    await api.complete(u, doneId);
    await api.del(u, doneId);
    expect((await api.restore(u, doneId)).body.completed).toBe(true);
  });

  it("restore is idempotent and 404s for tasks that were never deleted elsewhere", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "t" })).body.id;
    expect((await api.restore(u, id)).status).toBe(200); // already visible
    expect((await api.restore(u, "11111111-1111-4111-8111-111111111111")).status).toBe(404);
  });

  it("cannot restore after the 24 h window and the purge removes expired deleted tasks only", async () => {
    const u = await makeUser();
    const old = (await api.create(u, { title: "old" })).body.id;
    const recent = (await api.create(u, { title: "recent" })).body.id;
    const keep = (await api.create(u, { title: "keep" })).body.id;
    await api.del(u, old);
    await api.del(u, recent);
    await sql`update tasks set deleted_at = now() - interval '25 hours' where id = ${old}`;
    await sql`update tasks set deleted_at = now() - interval '2 hours' where id = ${recent}`;
    expect((await api.restore(u, old)).status).toBe(404);

    expect(await h.tasks.purgeDeletedTasks()).toBeGreaterThanOrEqual(1);
    expect(await sql`select 1 from tasks where id = ${old}`).toHaveLength(0);
    expect(await sql`select 1 from tasks where id = ${recent}`).toHaveLength(1);
    expect(await sql`select 1 from tasks where id = ${keep}`).toHaveLength(1);
  });
});

// ---------- REQ-010 views ----------
describe("GET /api/tasks?view= (REQ-010)", () => {
  it("All: open tasks only, dated first by date and time (date-only last that day), then undated newest first", async () => {
    const u = await makeUser();
    const t = today(u.tz);
    const mk = async (title: string, extra: object = {}) => {
      const id = (await api.create(u, { title, ...extra })).body.id;
      // Distinct, ordered creation times so the undated ordering is deterministic.
      await sql`update tasks set created_at = now() + (${++counter} || ' seconds')::interval where id = ${id}`;
      return id;
    };
    await mk("undated old");
    await mk("later date", { dueDate: addDays(t, 5) });
    await mk("today date-only", { dueDate: t });
    await mk("today 14:00", { dueDate: t, dueTime: "14:00" });
    await mk("today 08:00", { dueDate: t, dueTime: "08:00" });
    await mk("yesterday", { dueDate: addDays(t, -1) });
    await mk("undated new");
    const done = await mk("completed");
    const gone = await mk("deleted");
    await api.complete(u, done);
    await api.del(u, gone);

    const r = await api.list(u); // default view is "all"
    expect(r.status).toBe(200);
    expect(r.body.view).toBe("all");
    expect(titles(r)).toEqual([
      "yesterday",
      "today 08:00",
      "today 14:00",
      "today date-only",
      "later date",
      "undated new",
      "undated old",
    ]);
  });

  it("Today: open tasks due today or earlier in the user's zone, overdue first and flagged", async () => {
    const u = await makeUser("Pacific/Honolulu");
    const t = today(u.tz);
    await api.create(u, { title: "tomorrow", dueDate: addDays(t, 1) });
    await api.create(u, { title: "undated" });
    await api.create(u, { title: "today", dueDate: t });
    await api.create(u, { title: "last week", dueDate: addDays(t, -7) });
    await api.create(u, { title: "yesterday", dueDate: addDays(t, -1) });
    const done = (await api.create(u, { title: "done today", dueDate: t })).body.id;
    await api.complete(u, done);

    const r = await api.list(u, "today");
    expect(titles(r)).toEqual(["last week", "yesterday", "today"]);
    expect(r.body.tasks.map((x: { overdue: boolean }) => x.overdue)).toEqual([true, true, false]);
    expect(r.body.counts).toMatchObject({ all: 5, today: 3 });
  });

  it("Today puts earlier timed tasks (overdue) ahead of later ones on the same day", async () => {
    const u = await makeUser("UTC");
    const t = today(u.tz);
    await api.create(u, { title: "date-only", dueDate: t });
    await api.create(u, { title: "23:59", dueDate: t, dueTime: "23:59" });
    await api.create(u, { title: "00:00", dueDate: t, dueTime: "00:00" });
    await api.create(u, { title: "older", dueDate: addDays(t, -2) });
    expect(titles(await api.list(u, "today"))).toEqual(["older", "00:00", "23:59", "date-only"]);
  });

  it("Today follows the profile time zone without changing stored dates", async () => {
    // At any instant the zones UTCâˆ’10 and UTC+14 are on different calendar days.
    const u = await makeUser("Pacific/Honolulu");
    const ahead = today("Pacific/Kiritimati");
    const behind = today("Pacific/Honolulu");
    expect(ahead).not.toBe(behind);
    const id = (await api.create(u, { title: "edge", dueDate: ahead })).body.id;
    expect(titles(await api.list(u, "today"))).not.toContain("edge"); // still tomorrow in Honolulu

    await sql`update users set timezone = 'Pacific/Kiritimati' where id = ${u.id}`;
    const moved = { ...u, tz: "Pacific/Kiritimati" };
    expect(titles(await api.list(moved, "today"))).toContain("edge");
    expect((await rowOf(id)).due_date).toBe(ahead); // stored value untouched
  });

  it("Completed: only completed tasks, most recently completed first", async () => {
    const u = await makeUser();
    const ids: string[] = [];
    for (const title of ["first", "second", "third"])
      ids.push((await api.create(u, { title })).body.id);
    await api.create(u, { title: "still open" });
    await api.complete(u, ids[1]!);
    await api.complete(u, ids[2]!);
    await api.complete(u, ids[0]!);
    const r = await api.list(u, "completed");
    expect(titles(r)).toEqual(["first", "third", "second"]);
    expect(r.body.counts.completed).toBe(3);
    expect(r.body.counts.all).toBe(1);
  });

  it("returns counts for every view and rejects an unknown view", async () => {
    const u = await makeUser();
    const t = today(u.tz);
    await api.create(u, { title: "a", dueDate: t });
    await api.create(u, { title: "b" });
    const c = (await api.create(u, { title: "c" })).body.id;
    await api.complete(u, c);
    expect((await api.list(u, "completed")).body.counts).toEqual({
      all: 2,
      today: 1,
      completed: 1,
    });
    const bad = await api.list(u, "nope");
    expect(bad.status).toBe(400);
    expect(bad.body.fieldErrors.view).toBeDefined();
  });
});

// ---------- REQ-022 isolation ----------
describe("data isolation between users (REQ-022)", () => {
  it("user A gets 404 reading, editing, completing, reopening, deleting and restoring user B's task", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const open = (await api.create(b, { title: "B open", notes: "secret", dueDate: "2030-06-15" }))
      .body.id;
    const done = (await api.create(b, { title: "B done" })).body.id;
    await api.complete(b, done);
    const gone = (await api.create(b, { title: "B deleted" })).body.id;
    await api.del(b, gone);
    const before = await Promise.all([open, done, gone].map(rowOf));

    for (const id of [open, done, gone]) {
      for (const res of [
        await api.get(a, id),
        await api.patch(a, id, { title: "pwned" }),
        await api.complete(a, id),
        await api.reopen(a, id),
        await api.del(a, id),
        await api.restore(a, id),
      ]) {
        expect(res.status).toBe(404);
        expect(JSON.stringify(res.body)).not.toMatch(/secret|B open/);
      }
    }
    expect(await Promise.all([open, done, gone].map(rowOf))).toEqual(before);
    // â€¦and the owner is unaffected.
    expect((await api.get(b, open)).body.title).toBe("B open");
  });

  it("answers identically for another user's task and for a task that does not exist", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const id = (await api.create(b, { title: "t" })).body.id;
    const theirs = await api.get(a, id);
    const missing = await api.get(a, "11111111-1111-4111-8111-111111111111");
    const malformed = await api.get(a, "not-a-uuid");
    expect(theirs.status).toBe(404);
    expect(theirs.body).toEqual(missing.body);
    expect(malformed.status).toBe(404);
    expect(malformed.body).toEqual(missing.body);
  });

  it("list endpoints and counts return only the caller's tasks", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const t = today(a.tz);
    await api.create(a, { title: "A1", dueDate: t });
    const a2 = (await api.create(a, { title: "A2" })).body.id;
    await api.complete(a, a2);
    await api.create(b, { title: "B1", dueDate: t });
    await api.create(b, { title: "B2" });
    const b3 = (await api.create(b, { title: "B3" })).body.id;
    await api.complete(b, b3);

    expect(titles(await api.list(a, "all"))).toEqual(["A1"]);
    expect(titles(await api.list(a, "today"))).toEqual(["A1"]);
    expect(titles(await api.list(a, "completed"))).toEqual(["A2"]);
    expect((await api.list(a)).body.counts).toEqual({ all: 1, today: 1, completed: 1 });
    expect(titles(await api.list(b, "all")).sort()).toEqual(["B1", "B2"]);
    expect(titles(await api.list(b, "completed"))).toEqual(["B3"]);
  });

  it("the open-task cap is per user", async () => {
    const a = await makeUser();
    const b = await makeUser();
    await seedOpenTasks(a.id, 10_000);
    expect((await api.create(a, { title: "x" })).status).toBe(409);
    expect((await api.create(b, { title: "x" })).status).toBe(201);
  });

  it("TaskRepository filters every query by owner", async () => {
    const a = await makeUser();
    const b = await makeUser();
    const id = (await api.create(b, { title: "t" })).body.id;
    const repoA = new h.tasks.TaskRepository(a.id);
    expect(await repoA.find(id)).toBeUndefined();
    expect(await repoA.findDeleted(id)).toBeUndefined();
    expect(await repoA.update(id, { title: "x" })).toBeUndefined();
    expect(await repoA.listAll()).toEqual([]);
    expect(await repoA.countOpen()).toBe(0);
    expect((await rowOf(id)).title).toBe("t");
  });
});

// ---------- analytics ----------
describe("product events", () => {
  it("records created, completed, reopened, deleted and restored without titles or notes", async () => {
    const u = await makeUser();
    const id = (await api.create(u, { title: "TOP-SECRET-TITLE", notes: "TOP-SECRET-NOTES" })).body
      .id;
    await api.complete(u, id);
    await api.reopen(u, id);
    await api.del(u, id);
    await api.restore(u, id);
    const events =
      await sql`select type, payload from events where user_id = ${u.id} and type <> 'app_opened' order by id`;
    expect(events.map((e) => e.type)).toEqual([
      "task_created",
      "task_completed",
      "task_reopened",
      "task_deleted",
      "task_restored",
    ]);
    expect(JSON.stringify(events)).not.toMatch(/TOP-SECRET/);
  });
});
