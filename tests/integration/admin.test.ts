import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let cookieJar: Record<string, string> = {};
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar[name] ? { name, value: cookieJar[name] } : undefined),
  }),
}));

const BASE = "https://todo.example.test";
const PASSWORD = "correct horse battery";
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
    INTERNAL_EMAIL_DOMAINS: "staff.example",
  });
  sql = postgres(container.getConnectionUri(), { max: 2 });
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
  h = {
    users: await import("@/app/api/admin/users/route"),
    user: await import("@/app/api/admin/users/[id]/route"),
    disable: (await import("@/app/api/admin/users/[id]/disable/route")).POST,
    enable: (await import("@/app/api/admin/users/[id]/enable/route")).POST,
    role: (await import("@/app/api/admin/users/[id]/role/route")).PUT,
    audit: (await import("@/app/api/admin/audit-log/route")).GET,
    metrics: (await import("@/app/api/admin/metrics/route")).GET,
    stepUp: (await import("@/app/api/admin/step-up/route")).POST,
    tasksRoute: await import("@/app/api/tasks/route"),
    auth: await import("@/lib/auth"),
    analytics: await import("@/lib/analytics"),
    pw: await import("@/lib/password"),
    admin: await import("@/modules/admin/service"),
    stats: await import("@/modules/stats"),
    authSvc: await import("@/modules/auth/service"),
  };
});

afterAll(async () => {
  await sql?.end();
  await container?.stop();
});

beforeEach(() => {
  cookieJar = {};
  h.analytics.resetAppOpenedCache();
});

let n = 0;

async function makeUser(over: { role?: string; domain?: string; verified?: boolean } = {}) {
  const email = `admintest${++n}@${over.domain ?? "example.com"}`;
  const hash = await h.pw.hashPassword(PASSWORD);
  const [u] = await sql`
    insert into users (email, password_hash, email_verified_at, role)
    values (${email}, ${hash}, ${over.verified === false ? null : new Date().toISOString()}::timestamptz, ${over.role ?? "user"})
    returning id`;
  const token: string = await h.auth.createSession(u!.id);
  return { id: u!.id as string, email, token };
}

function req(method: string, path: string, body?: unknown) {
  return new Request(`${BASE}${path}`, {
    method,
    headers: { "content-type": "application/json", origin: BASE },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/** Signs in as an admin with a fresh step-up so mutating calls are allowed. */
async function adminSession() {
  const a = await makeUser({ role: "admin" });
  cookieJar.session = a.token;
  const res: Response = await h.stepUp(req("POST", "/api/admin/step-up", { password: PASSWORD }));
  expect(res.status).toBe(200);
  return a;
}

describe("REQ-018 access control", () => {
  it("returns 403 from every admin endpoint for non-admins and 401 when anonymous", async () => {
    const u = await makeUser();
    const target = await makeUser();
    const calls: [string, () => Promise<Response>][] = [
      ["users", () => h.users.GET(req("GET", "/api/admin/users"))],
      ["user", () => h.user.GET(req("GET", "/x"), ctx(target.id))],
      [
        "delete",
        () => h.user.DELETE(req("DELETE", "/x", { confirmEmail: target.email }), ctx(target.id)),
      ],
      ["disable", () => h.disable(req("POST", "/x"), ctx(target.id))],
      ["enable", () => h.enable(req("POST", "/x"), ctx(target.id))],
      ["role", () => h.role(req("PUT", "/x", { role: "admin" }), ctx(target.id))],
      ["audit", () => h.audit(req("GET", "/api/admin/audit-log"))],
      ["metrics", () => h.metrics(req("GET", "/api/admin/metrics"))],
      ["step-up", () => h.stepUp(req("POST", "/x", { password: PASSWORD }))],
    ];
    for (const [name, call] of calls) {
      cookieJar = {};
      expect((await call()).status, `${name} anonymous`).toBe(401);
      cookieJar.session = u.token;
      expect((await call()).status, `${name} user`).toBe(403);
    }
    const [row] = await sql`select role, status from users where id = ${target.id}`;
    expect(row).toMatchObject({ role: "user", status: "active" });
  });

  it("requires a recent password re-entry for mutating actions (SEC-005)", async () => {
    const a = await makeUser({ role: "admin" });
    const t = await makeUser();
    cookieJar.session = a.token;
    const res: Response = await h.disable(req("POST", "/x"), ctx(t.id));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("step_up_required");
    const bad: Response = await h.stepUp(req("POST", "/x", { password: "wrong password" }));
    expect(bad.status).toBe(400);
    expect((await h.disable(req("POST", "/x"), ctx(t.id))).status).toBe(403);
  });
});

describe("REQ-018 user list", () => {
  it("shows the required columns, searches by part of an email and pages by 25, without task content", async () => {
    await adminSession();
    const marker = `findme${Date.now()}`;
    const owner = await makeUser();
    await sql`update users set email = ${`${marker}-x@example.com`} where id = ${owner.id}`;
    await sql`insert into tasks (user_id, title, notes) values (${owner.id}, 'SECRET TITLE', 'SECRET NOTES')`;
    await sql`insert into tasks (user_id, title) values (${owner.id}, 'deleted one')`;
    await sql`update tasks set deleted_at = now() where title = 'deleted one'`;

    const res: Response = await h.users.GET(
      req("GET", `/api/admin/users?q=${marker.toUpperCase()}`),
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    const body = JSON.parse(text);
    expect(body.users).toHaveLength(1);
    expect(body.users[0]).toMatchObject({
      email: `${marker}-x@example.com`,
      verified: true,
      status: "active",
      taskCount: 1,
    });
    expect(body.users[0]).toHaveProperty("createdAt");
    expect(body.users[0]).toHaveProperty("lastActiveAt");

    for (let i = 0; i < 27; i++) await makeUser();
    const page1 = await (await h.users.GET(req("GET", "/api/admin/users?page=1"))).json();
    const page2 = await (await h.users.GET(req("GET", "/api/admin/users?page=2"))).json();
    expect(page1.users).toHaveLength(25);
    expect(page2.users.length).toBeGreaterThan(0);
    expect(page1.total).toBeGreaterThan(25);

    const detail = await (await h.user.GET(req("GET", "/x"), ctx(owner.id))).text();
    expect(detail).not.toContain("SECRET");
    // LIKE wildcards in the search are literal
    const wild = await (await h.users.GET(req("GET", "/api/admin/users?q=%25"))).json();
    expect(wild.users).toHaveLength(0);
  });
});

describe("REQ-018 disable, enable, delete", () => {
  it("disable ends sessions, blocks login and reminders; enable restores access", async () => {
    const a = await adminSession();
    const t = await makeUser();
    cookieJar.session = a.token;
    expect((await h.disable(req("POST", "/x"), ctx(t.id))).status).toBe(200);

    const sessions = await sql`select 1 from sessions where user_id = ${t.id}`;
    expect(sessions).toHaveLength(0);
    cookieJar.session = t.token;
    await expect(h.auth.requireUser()).rejects.toMatchObject({ status: 401 });
    const login = await h.authSvc.login(
      { email: t.email, password: PASSWORD },
      { ip: "203.0.113.9", userAgent: "test" },
    );
    expect(login.ok).toBe(false);

    // Reminders skip disabled users: the worker's eligibility clause requires u.status = 'active'
    // (covered by tests/integration/worker.test.ts).
    const [status] = await sql`select status from users where id = ${t.id}`;
    expect(status!.status).toBe("disabled");

    cookieJar.session = a.token;
    expect((await h.enable(req("POST", "/x"), ctx(t.id))).status).toBe(200);
    const again = await h.authSvc.login(
      { email: t.email, password: PASSWORD },
      { ip: "203.0.113.9", userAgent: "test" },
    );
    expect(again.ok).toBe(true);

    const log = await sql`select action, admin_email, target_email from admin_audit_log
      where target_email = ${t.email} order by id`;
    expect(log.map((l) => l.action)).toEqual(["disable", "enable"]);
    expect(log[0]).toMatchObject({ admin_email: a.email, target_email: t.email });
  });

  it("delete needs the exact email, removes the account data and keeps events anonymised", async () => {
    const a = await adminSession();
    const t = await makeUser();
    await sql`insert into tasks (user_id, title) values (${t.id}, 'to be removed')`;
    await sql`insert into events (user_id, type) values (${t.id}, 'task_created')`;
    cookieJar.session = a.token;

    const wrong: Response = await h.user.DELETE(
      req("DELETE", "/x", { confirmEmail: "someone@else.com" }),
      ctx(t.id),
    );
    expect(wrong.status).toBe(400);
    expect(await sql`select 1 from users where id = ${t.id}`).toHaveLength(1);

    const ok: Response = await h.user.DELETE(
      req("DELETE", "/x", { confirmEmail: t.email.toUpperCase() }),
      ctx(t.id),
    );
    expect(ok.status).toBe(200);
    expect(await sql`select 1 from users where id = ${t.id}`).toHaveLength(0);
    expect(await sql`select 1 from sessions where user_id = ${t.id}`).toHaveLength(0);
    expect(await sql`select 1 from tasks where user_id = ${t.id}`).toHaveLength(0);
    const ev =
      await sql`select user_id from events where type = 'task_created' and user_id is null`;
    expect(ev.length).toBeGreaterThan(0);
    const [entry] = await sql`select action, target_email, target_user_id from admin_audit_log
      where target_email = ${t.email}`;
    expect(entry).toMatchObject({ action: "delete", target_email: t.email, target_user_id: null });
  });

  it("an admin cannot disable, delete or change the role of their own account", async () => {
    const a = await adminSession();
    await makeUser({ role: "admin" }); // so the last-admin guard is not what blocks us
    expect((await h.disable(req("POST", "/x"), ctx(a.id))).status).toBe(403);
    expect(
      (await h.user.DELETE(req("DELETE", "/x", { confirmEmail: a.email }), ctx(a.id))).status,
    ).toBe(403);
    expect((await h.role(req("PUT", "/x", { role: "user" }), ctx(a.id))).status).toBe(403);
    const [row] = await sql`select status, role from users where id = ${a.id}`;
    expect(row).toMatchObject({ status: "active", role: "admin" });
  });
});

describe("REQ-019 roles and audit log", () => {
  it("grants and removes the admin role, audits each change, lists newest first, is append-only", async () => {
    const a = await adminSession();
    const t = await makeUser();
    cookieJar.session = a.token;
    expect((await h.role(req("PUT", "/x", { role: "admin" }), ctx(t.id))).status).toBe(200);
    expect((await h.role(req("PUT", "/x", { role: "user" }), ctx(t.id))).status).toBe(200);
    // strict schema: no extra fields
    expect(
      (await h.role(req("PUT", "/x", { role: "user", status: "disabled" }), ctx(t.id))).status,
    ).toBe(400);

    const body = await (await h.audit(req("GET", "/api/admin/audit-log"))).json();
    const mine = body.entries.filter((e: { targetEmail: string }) => e.targetEmail === t.email);
    expect(mine.map((e: { action: string }) => e.action)).toEqual(["revoke_admin", "grant_admin"]);
    const times = body.entries.map((e: { createdAt: string }) => Date.parse(e.createdAt));
    expect([...times].sort((x, y) => y - x)).toEqual(times);

    await expect(sql`update admin_audit_log set action = 'enable'`).rejects.toThrow(/append-only/);
    await expect(sql`delete from admin_audit_log`).rejects.toThrow(/append-only/);
    await expect(sql`truncate admin_audit_log`).rejects.toThrow(/append-only/);
  });

  it("create-admin promotes an existing user or creates a verified admin", async () => {
    const u = await makeUser({ verified: false });
    expect(await h.admin.createOrPromoteAdmin(u.email)).toEqual({ created: false, promoted: true });
    const [row] = await sql`select role, email_verified_at from users where id = ${u.id}`;
    expect(row!.role).toBe("admin");
    expect(row!.email_verified_at).not.toBeNull();
    expect(await h.admin.createOrPromoteAdmin(u.email)).toEqual({
      created: false,
      promoted: false,
    });

    const email = `first-admin-${Date.now()}@example.com`;
    await expect(h.admin.createOrPromoteAdmin(email)).rejects.toThrow(/password/i);
    expect(await h.admin.createOrPromoteAdmin(email, PASSWORD)).toEqual({
      created: true,
      promoted: true,
    });
    const login = await h.authSvc.login(
      { email, password: PASSWORD },
      { ip: "203.0.113.10", userAgent: "t" },
    );
    expect(login.ok).toBe(true);
  });
});

describe("REQ-016 events", () => {
  it("records app_opened at most once per user per UTC day, even across processes", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    await h.auth.requireUser();
    await h.auth.requireUser();
    h.analytics.resetAppOpenedCache(); // simulates another web instance
    await h.auth.requireUser();
    await h.analytics.track("app_opened", u.id);
    const rows =
      await sql`select user_id, created_at from events where type = 'app_opened' and user_id = ${u.id}`;
    expect(rows).toHaveLength(1);
  });

  it("never stores task titles, notes, passwords or tokens in properties", async () => {
    const u = await makeUser();
    await h.analytics.track("task_created", u.id, {
      title: "secret title",
      notes: "secret",
      password: "x",
      sessionToken: "t",
      hasDueDate: true,
    });
    const [row] =
      await sql`select payload from events where user_id = ${u.id} and type = 'task_created'`;
    expect(row!.payload).toEqual({ hasDueDate: true });
  });

  it("writes exactly one event per task action, with user id and a UTC timestamp", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const create: Response = await h.tasksRoute.POST(
      req("POST", "/api/tasks", { title: "Buy milk" }),
    );
    expect(create.status).toBe(201);
    const task = await create.json();
    const id: string = task.id ?? task.task?.id;
    const tasks = await import("@/modules/tasks/service");
    const user = await h.auth.requireUser();
    await tasks.completeTask(user, id);
    await tasks.reopenTask(user, id);
    await tasks.deleteTask(user, id);
    await tasks.restoreTask(user, id);
    const counts = await sql`select type, count(*)::int as n from events where user_id = ${u.id}
      and type like 'task_%' group by type`;
    const byType = Object.fromEntries(counts.map((c) => [c.type, c.n]));
    expect(byType).toEqual({
      task_created: 1,
      task_completed: 1,
      task_reopened: 1,
      task_deleted: 1,
      task_restored: 1,
    });
    const all = await sql`select payload::text as p from events where user_id = ${u.id}`;
    expect(all.map((r) => r.p).join()).not.toContain("Buy milk");
  });
});

describe("REQ-017 metrics match their SQL definitions", () => {
  it("computes sign-ups, verification, DAU/WAU/MAU, tasks, activation and retention", async () => {
    // Isolated window far in the past so other tests' rows do not interfere.
    const day = (d: string) => new Date(`${d}T10:00:00Z`).toISOString();
    const mk = async (email: string, signup: string, verifiedAt: string | null) => {
      const [u] = await sql`insert into users (email, password_hash, created_at, email_verified_at)
        values (${email}, 'x', ${day(signup)}::timestamptz, ${verifiedAt ? day(verifiedAt) : null}::timestamptz) returning id`;
      return u!.id as string;
    };
    const ev = (id: string, type: string, d: string) =>
      sql`insert into events (user_id, type, created_at) values (${id}, ${type}, ${day(d)}::timestamptz)`;

    // Weekly cohort of Mon 2025-03-03: three users, one unverified.
    const a = await mk("m-a@example.com", "2025-03-03", "2025-03-03");
    const b = await mk("m-b@example.com", "2025-03-04", "2025-03-04");
    await mk("m-c@example.com", "2025-03-05", null);
    // Excluded: staff domain and admin.
    const s = await mk("m-staff@staff.example", "2025-03-03", "2025-03-03");
    await ev(s, "task_created", "2025-03-03");
    await sql`insert into users (email, password_hash, role, created_at, email_verified_at)
      values ('m-admin@example.com', 'x', 'admin', ${day("2025-03-03")}, now())`;

    await ev(a, "task_created", "2025-03-03"); // activated (within 24h of verifying)
    await ev(a, "task_completed", "2025-03-04"); // a active D1
    await ev(a, "app_opened", "2025-03-10"); // a active D7
    await ev(b, "app_opened", "2025-03-04");
    await ev(b, "task_created", "2025-03-20"); // not within 24h: b not activated

    const m = await h.stats.getMetrics(
      { from: "2025-03-03", to: "2025-03-10" },
      new Date("2025-06-01T00:00:00Z"),
    );
    const sum = (xs: { count: number }[]) => xs.reduce((t, x) => t + x.count, 0);
    expect(sum(m.signupsPerDay)).toBe(3);
    expect(m.signupsPerDay[0]).toEqual({ day: "2025-03-03", count: 1 });
    expect(m.verification).toMatchObject({ signedUp: 3, verified: 2 });
    expect(m.activation).toMatchObject({ verifiedUsers: 2, activated: 1 });
    const d = (x: string) => m.activeUsers.find((r: { day: string }) => r.day === x);
    expect(d("2025-03-04")).toMatchObject({ dau: 2, wau: 2, mau: 2 });
    expect(d("2025-03-10")).toMatchObject({ dau: 1 });
    expect(m.tasksPerDay.find((r: { day: string }) => r.day === "2025-03-03")).toMatchObject({
      created: 1,
      completed: 0,
    });
    const cohort = m.retention.find((r: { cohortWeek: string }) => r.cohortWeek === "2025-03-03");
    expect(cohort.size).toBe(3);
    // D1: a (03-03 â†’ 03-04) and b (03-04 â†’ 03-05: no event) ; c signed up 03-05, no events
    expect(cohort.d1).toMatchObject({ eligible: 3, retained: 1 });
    // D7: a active on 03-10; b needs 03-11, c needs 03-12
    expect(cohort.d7).toMatchObject({ eligible: 3, retained: 1 });
  });

  it("is available to admins over the API with a default 30-day range", async () => {
    await adminSession();
    const res: Response = await h.metrics(req("GET", "/api/admin/metrics"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.signupsPerDay).toHaveLength(30);
    expect(
      (await h.metrics(req("GET", "/api/admin/metrics?from=2025-02-01&to=2025-01-01"))).status,
    ).toBe(400);
  });
});
