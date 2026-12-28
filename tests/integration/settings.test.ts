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
  sql = postgres(container.getConnectionUri(), { max: 2 });
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
  h = {
    me: await import("@/app/api/me/route"),
    password: (await import("@/app/api/me/password/route")).POST,
    login: (await import("@/app/api/auth/login/route")).POST,
    auth: await import("@/lib/auth"),
    password_lib: await import("@/lib/password"),
    settings: await import("@/modules/settings/service"),
    tasks: await import("@/modules/tasks/service"), // registers the time-zone listener
  };
});

afterAll(async () => {
  await sql?.end();
  await container?.stop();
});

beforeEach(() => {
  cookieJar = {};
});

let n = 0;
const PASSWORD = "correct horse battery";

async function makeUser(over: Record<string, unknown> = {}) {
  const email = `settings${++n}@example.com`;
  const hash = await h.password_lib.hashPassword(PASSWORD);
  const [u] = await sql`
    insert into users (email, password_hash, email_verified_at, timezone)
    values (${email}, ${hash}, now(), ${(over.timezone as string) ?? "America/New_York"})
    returning id, email`;
  const token: string = await h.auth.createSession(u!.id);
  return { id: u!.id as string, email, token };
}

function req(method: string, path: string, body?: unknown, origin: string | null = BASE) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (origin) headers.origin = origin;
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("REQ-015 GET/PATCH /api/me", () => {
  it("requires a session", async () => {
    expect((await h.me.GET(req("GET", "/api/me"))).status).toBe(401);
    expect((await h.me.PATCH(req("PATCH", "/api/me", { remindersEnabled: false }))).status).toBe(
      401,
    );
  });

  it("returns the profile with email, time zone and reminder preference", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const res: Response = await h.me.GET(req("GET", "/api/me"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      email: u.email,
      timeZone: "America/New_York",
      remindersEnabled: true,
    });
  });

  it("changes the time zone and the reminder preference", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const res: Response = await h.me.PATCH(
      req("PATCH", "/api/me", { timeZone: "Asia/Kolkata", remindersEnabled: false }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ timeZone: "Asia/Kolkata", remindersEnabled: false });
    const [row] = await sql`select timezone, reminders_enabled from users where id = ${u.id}`;
    expect(row).toMatchObject({ timezone: "Asia/Kolkata", reminders_enabled: false });

    // turned back on
    await h.me.PATCH(req("PATCH", "/api/me", { remindersEnabled: true }));
    const [again] = await sql`select reminders_enabled from users where id = ${u.id}`;
    expect(again!.reminders_enabled).toBe(true);
  });

  it("rejects invalid time zones and empty updates", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    for (const body of [{ timeZone: "Mars/Base" }, { timeZone: "+01:00" }, { timeZone: "" }, {}]) {
      const res: Response = await h.me.PATCH(req("PATCH", "/api/me", body));
      expect(res.status).toBe(400);
    }
    const [row] = await sql`select timezone from users where id = ${u.id}`;
    expect(row!.timezone).toBe("America/New_York");
  });

  it("rejects cross-origin state changes", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const res: Response = await h.me.PATCH(
      req("PATCH", "/api/me", { remindersEnabled: false }, "https://evil.example"),
    );
    expect(res.status).toBe(403);
  });

  it("recomputes pending remind_at on a time-zone change without changing stored dates (REQ-015)", async () => {
    const u = await makeUser({ timezone: "America/New_York" });
    cookieJar.session = u.token;
    const [t] = await sql`
      insert into tasks (user_id, title, due_date, due_time, remind_at)
      values (${u.id}, 'timed', '2031-03-10', '15:00', '2031-03-10T20:00:00Z') returning id`;
    const [d] = await sql`
      insert into tasks (user_id, title, due_date, remind_at)
      values (${u.id}, 'date only', '2031-03-10', '2031-03-10T14:00:00Z') returning id`;
    expect((await h.me.PATCH(req("PATCH", "/api/me", { timeZone: "Asia/Tokyo" }))).status).toBe(
      200,
    );
    const rows =
      await sql`select id, due_date::text, due_time::text, remind_at from tasks where user_id = ${u.id}`;
    const timed = rows.find((r) => r.id === t!.id)!;
    const dateOnly = rows.find((r) => r.id === d!.id)!;
    expect(timed.due_date).toBe("2031-03-10");
    expect(timed.due_time).toBe("15:00:00");
    expect(new Date(timed.remind_at).toISOString()).toBe("2031-03-10T06:00:00.000Z"); // 15:00 JST
    expect(dateOnly.due_time).toBeNull();
    expect(new Date(dateOnly.remind_at).toISOString()).toBe("2031-03-10T00:00:00.000Z"); // 09:00 JST
  });
  it("runs registered time-zone listeners in the same transaction, only when the zone changes", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const seen: { from: string; to: string }[] = [];
    h.settings.onTimeZoneChange(async (_tx: unknown, c: { from: string; to: string }) => {
      seen.push({ from: c.from, to: c.to });
    });
    await h.me.PATCH(req("PATCH", "/api/me", { remindersEnabled: false }));
    expect(seen).toHaveLength(0);
    await h.me.PATCH(req("PATCH", "/api/me", { timeZone: "Pacific/Auckland" }));
    expect(seen).toEqual([{ from: "America/New_York", to: "Pacific/Auckland" }]);
  });
});

describe("SEC-001 PATCH /api/me mass-assignment negative tests", () => {
  for (const [field, value] of [
    ["role", "admin"],
    ["status", "disabled"],
    ["emailVerifiedAt", "2020-01-01T00:00:00.000Z"],
    ["email", "attacker@example.com"],
    ["passwordHash", "x"],
    ["id", "00000000-0000-0000-0000-000000000000"],
  ] as const) {
    it(`returns 400 and changes nothing when the body contains ${field}`, async () => {
      const u = await makeUser();
      cookieJar.session = u.token;
      const [before] = await sql`select * from users where id = ${u.id}`;
      const res: Response = await h.me.PATCH(
        req("PATCH", "/api/me", { remindersEnabled: false, [field]: value }),
      );
      expect(res.status).toBe(400);
      const [after] = await sql`select * from users where id = ${u.id}`;
      expect(after).toEqual(before); // including reminders_enabled and updated_at
    });
  }
});

describe("REQ-015 POST /api/me/password", () => {
  it("changes the password and ends all other sessions, keeping the current one", async () => {
    const u = await makeUser();
    const other = await h.auth.createSession(u.id);
    cookieJar.session = u.token;
    const res: Response = await h.password(
      req("POST", "/api/me/password", {
        currentPassword: PASSWORD,
        newPassword: "a brand new passphrase",
      }),
    );
    expect(res.status).toBe(200);

    const sessions = await sql`select token_hash from sessions where user_id = ${u.id}`;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.token_hash).toBe(h.auth.hashToken(u.token));
    cookieJar.session = other;
    expect((await h.me.GET(req("GET", "/api/me"))).status).toBe(401);
    cookieJar.session = u.token;
    expect((await h.me.GET(req("GET", "/api/me"))).status).toBe(200);

    const ok: Response = await h.login(
      req("POST", "/api/auth/login", { email: u.email, password: "a brand new passphrase" }),
    );
    expect(ok.status).toBe(200);
    const old: Response = await h.login(
      req("POST", "/api/auth/login", { email: u.email, password: PASSWORD }),
    );
    expect(old.status).toBe(401);
  });

  it("rejects a wrong current password and changes nothing", async () => {
    const u = await makeUser();
    const other = await h.auth.createSession(u.id);
    cookieJar.session = u.token;
    const res: Response = await h.password(
      req("POST", "/api/me/password", { currentPassword: "wrong one", newPassword: "whatever123" }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).fieldErrors.currentPassword).toBeTruthy();
    expect(await sql`select 1 from sessions where user_id = ${u.id}`).toHaveLength(2);
    cookieJar.session = other;
    expect((await h.me.GET(req("GET", "/api/me"))).status).toBe(200);
  });

  it("validates the new password length and rejects unknown keys", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const short: Response = await h.password(
      req("POST", "/api/me/password", { currentPassword: PASSWORD, newPassword: "short" }),
    );
    expect(short.status).toBe(400);
    expect((await short.json()).fieldErrors.newPassword).toBeTruthy();
    const extra: Response = await h.password(
      req("POST", "/api/me/password", {
        currentPassword: PASSWORD,
        newPassword: "long enough pw",
        role: "admin",
      }),
    );
    expect(extra.status).toBe(400);
  });

  it("rate-limits repeated attempts (429)", async () => {
    const u = await makeUser();
    cookieJar.session = u.token;
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const res: Response = await h.password(
        req("POST", "/api/me/password", { currentPassword: "nope", newPassword: "whatever123" }),
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
    expect(statuses.slice(5)).toEqual([429, 429]);
  });

  it("requires a session", async () => {
    const res: Response = await h.password(
      req("POST", "/api/me/password", { currentPassword: PASSWORD, newPassword: "long enough pw" }),
    );
    expect(res.status).toBe(401);
  });
});
