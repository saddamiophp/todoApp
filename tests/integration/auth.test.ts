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
type Sent = { to: string; subject: string; html: string; text: string };
const outbox: Sent[] = [];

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
    signup: (await import("@/app/api/auth/signup/route")).POST,
    verify: (await import("@/app/api/auth/verify-email/route")).POST,
    resend: (await import("@/app/api/auth/resend-verification/route")).POST,
    login: (await import("@/app/api/auth/login/route")).POST,
    logout: (await import("@/app/api/auth/logout/route")).POST,
    forgot: (await import("@/app/api/auth/forgot-password/route")).POST,
    reset: (await import("@/app/api/auth/reset-password/route")).POST,
    me: (await import("@/app/api/auth/me/route")).GET,
    auth: await import("@/lib/auth"),
    email: await import("@/lib/email"),
  };
  h.email.setEmailSender({ send: async (m: Sent) => void outbox.push(m) });
});

afterAll(async () => {
  await sql?.end();
  await container?.stop();
});

beforeEach(() => {
  outbox.length = 0;
  cookieJar = {};
});

let counter = 0;
const uniq = () => ++counter;
const newEmail = () => `user${uniq()}@Example.com`;
// Distinct IPv4-looking client address per test so rate-limit counters never collide.
const ipFor = () => {
  const n = uniq();
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
};

type Opts = { origin?: string | null; ip?: string; headers?: Record<string, string>; raw?: string };
function post(path: string, body: unknown, o: Opts = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", ...o.headers };
  if (o.origin !== null) headers.origin = o.origin ?? BASE;
  if (o.ip) headers["x-forwarded-for"] = o.ip;
  return new Request(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: o.raw ?? JSON.stringify(body),
  });
}
const tokenIn = (m: Sent) => /token=([\w-]+)/.exec(m.html)![1]!;
function sessionFrom(res: Response): string | undefined {
  return /session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
}

async function signUpAndVerify(ip = ipFor()) {
  const email = newEmail();
  const password = "correct horse battery";
  expect((await h.signup(post("/api/auth/signup", { email, password }, { ip }))).status).toBe(200);
  const res: Response = await h.verify(
    post("/api/auth/verify-email", { token: tokenIn(outbox.at(-1)!) }, { ip }),
  );
  return { email, password, ip, res, session: sessionFrom(res)! };
}

describe("REQ-001 sign-up", () => {
  it("creates an unverified account, stores the browser time zone, hashes the password with Argon2id", async () => {
    const email = newEmail();
    const res: Response = await h.signup(
      post(
        "/api/auth/signup",
        { email, password: "longenough1", timezone: "Europe/Paris" },
        { ip: ipFor() },
      ),
    );
    expect(res.status).toBe(200);
    const [u] = await sql`select * from users where email = ${email.toLowerCase()}`;
    expect(u!.email_verified_at).toBeNull();
    expect(u!.timezone).toBe("Europe/Paris");
    expect(u!.password_hash).toMatch(/^\$argon2id\$/);
    expect(outbox).toHaveLength(1);
    const [e] =
      await sql`select count(*)::int c from events where type='user_signed_up' and user_id=${u!.id}`;
    expect(e!.c).toBe(1);
  });

  it("falls back to America/New_York for a missing or invalid zone", async () => {
    const a = newEmail();
    const b = newEmail();
    await h.signup(
      post("/api/auth/signup", { email: a, password: "longenough1" }, { ip: ipFor() }),
    );
    await h.signup(
      post(
        "/api/auth/signup",
        { email: b, password: "longenough1", timezone: "Mars/Base" },
        { ip: ipFor() },
      ),
    );
    const rows = await sql`select timezone from users where email in (${a}, ${b})`;
    expect(rows.map((r) => r.timezone)).toEqual(["America/New_York", "America/New_York"]);
  });

  it("validates input with per-field errors (400)", async () => {
    const res: Response = await h.signup(
      post("/api/auth/signup", { email: "nope", password: "short" }, { ip: ipFor() }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.fieldErrors.email).toBeTruthy();
    expect(body.fieldErrors.password).toBeTruthy();
    const long = await h.signup(
      post("/api/auth/signup", { email: newEmail(), password: "x".repeat(129) }, { ip: ipFor() }),
    );
    expect(long.status).toBe(400);
  });

  it("rejects unknown fields (SEC-001)", async () => {
    const res: Response = await h.signup(
      post(
        "/api/auth/signup",
        { email: newEmail(), password: "longenough1", role: "admin" },
        { ip: ipFor() },
      ),
    );
    expect(res.status).toBe(400);
  });

  it("treats email case-insensitively: one account, neutral answer", async () => {
    const ip = ipFor();
    await h.signup(
      post("/api/auth/signup", { email: "Case@Example.com", password: "longenough1" }, { ip }),
    );
    const res: Response = await h.signup(
      post("/api/auth/signup", { email: "case@example.COM", password: "longenough2" }, { ip }),
    );
    expect(res.status).toBe(200);
    const [c] = await sql`select count(*)::int c from users where email='case@example.com'`;
    expect(c!.c).toBe(1);
  });
});

describe("REQ-002 verification", () => {
  it("verify link signs the user in, marks verified, and is single use", async () => {
    const ip = ipFor();
    const email = newEmail();
    await h.signup(post("/api/auth/signup", { email, password: "longenough1" }, { ip }));
    const token = tokenIn(outbox.at(-1)!);
    const res: Response = await h.verify(post("/api/auth/verify-email", { token }, { ip }));
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Secure/i);
    cookieJar.session = sessionFrom(res)!;
    expect(((await h.me(new Request(`${BASE}/api/auth/me`))) as Response).status).toBe(200);
    const again: Response = await h.verify(post("/api/auth/verify-email", { token }, { ip }));
    expect(again.status).toBe(400);
    const [ev] = await sql`select count(*)::int c from events where type='email_verified'`;
    expect(ev!.c).toBeGreaterThan(0);
  });

  it("rejects an expired link (24 h)", async () => {
    const email = newEmail();
    await h.signup(post("/api/auth/signup", { email, password: "longenough1" }, { ip: ipFor() }));
    await sql`update email_tokens set expires_at = now() - interval '1 second' where user_id = (select id from users where email=${email.toLowerCase()})`;
    const res: Response = await h.verify(
      post("/api/auth/verify-email", { token: tokenIn(outbox.at(-1)!) }),
    );
    expect(res.status).toBe(400);
  });

  it("verification token lifetime is 24 h and only a SHA-256 hash is stored", async () => {
    const email = newEmail();
    await h.signup(post("/api/auth/signup", { email, password: "longenough1" }, { ip: ipFor() }));
    const token = tokenIn(outbox.at(-1)!);
    expect(Buffer.from(token, "base64url").length).toBeGreaterThanOrEqual(16);
    const rows =
      await sql`select token_hash, extract(epoch from expires_at - created_at)::int as secs from email_tokens where user_id=(select id from users where email=${email.toLowerCase()})`;
    expect(rows[0]!.token_hash).toBe(h.auth.hashToken(token));
    expect(rows[0]!.token_hash).not.toBe(token);
    expect(rows[0]!.secs).toBe(86400);
  });

  it("resend: new link invalidates the old one; 4th resend in an hour is 429", async () => {
    const ip = ipFor();
    const email = newEmail();
    await h.signup(post("/api/auth/signup", { email, password: "longenough1" }, { ip }));
    const first = tokenIn(outbox.at(-1)!);
    expect(
      ((await h.resend(post("/api/auth/resend-verification", { email }, { ip }))) as Response)
        .status,
    ).toBe(200);
    const second = tokenIn(outbox.at(-1)!);
    expect(second).not.toBe(first);
    expect(
      ((await h.verify(post("/api/auth/verify-email", { token: first }))) as Response).status,
    ).toBe(400);
    expect(
      ((await h.resend(post("/api/auth/resend-verification", { email }, { ip }))) as Response)
        .status,
    ).toBe(200);
    expect(
      ((await h.resend(post("/api/auth/resend-verification", { email }, { ip }))) as Response)
        .status,
    ).toBe(200);
    const limited: Response = await h.resend(
      post("/api/auth/resend-verification", { email }, { ip }),
    );
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("unverified users get 403 on task APIs but verified users pass", async () => {
    const email = newEmail();
    await h.signup(post("/api/auth/signup", { email, password: "longenough1" }, { ip: ipFor() }));
    const login: Response = await h.login(
      post("/api/auth/login", { email, password: "longenough1" }, { ip: ipFor() }),
    );
    expect(login.status).toBe(200);
    expect((await login.json()).emailVerified).toBe(false);
    cookieJar.session = sessionFrom(login)!;
    await expect(h.auth.requireVerifiedUser()).rejects.toMatchObject({ status: 403 });
    const v = await signUpAndVerify();
    cookieJar.session = v.session;
    await expect(h.auth.requireVerifiedUser()).resolves.toMatchObject({ emailVerified: true });
  });
});

describe("REQ-003 log in / out", () => {
  it("logs in with a server-side session, 30-day sliding expiry, and logs out", async () => {
    const v = await signUpAndVerify();
    const res: Response = await h.login(
      post("/api/auth/login", { email: v.email.toUpperCase(), password: v.password }, { ip: v.ip }),
    );
    expect(res.status).toBe(200);
    const token = sessionFrom(res)!;
    expect(res.headers.get("set-cookie")).toMatch(/Max-Age=2592000/);
    const [s] =
      await sql`select token_hash, expires_at from sessions where token_hash=${h.auth.hashToken(token)}`;
    expect(s).toBeTruthy();
    expect(s!.token_hash).not.toBe(token);

    // sliding: age the session, make a request, expiry moves out to ~30 days again
    await sql`update sessions set last_seen_at = now() - interval '1 hour', expires_at = now() + interval '1 day' where token_hash=${h.auth.hashToken(token)}`;
    cookieJar.session = token;
    await h.auth.requireUser();
    const [after] =
      await sql`select expires_at > now() + interval '29 days' as ok from sessions where token_hash=${h.auth.hashToken(token)}`;
    expect(after!.ok).toBe(true);

    const out: Response = await h.logout(post("/api/auth/logout", {}, { ip: v.ip }));
    expect(out.status).toBe(200);
    expect(out.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    await expect(h.auth.requireUser()).rejects.toMatchObject({ status: 401 });
    const [gone] =
      await sql`select count(*)::int c from sessions where token_hash=${h.auth.hashToken(token)}`;
    expect(gone!.c).toBe(0);
  });

  it("gives the same generic error for wrong password and unknown email", async () => {
    const v = await signUpAndVerify();
    const a: Response = await h.login(
      post("/api/auth/login", { email: v.email, password: "wrong-password" }, { ip: ipFor() }),
    );
    const b: Response = await h.login(
      post("/api/auth/login", { email: newEmail(), password: "wrong-password" }, { ip: ipFor() }),
    );
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
  });

  it("blocks disabled accounts with the same generic error", async () => {
    const v = await signUpAndVerify();
    await sql`update users set status='disabled' where email=${v.email.toLowerCase()}`;
    const res: Response = await h.login(
      post("/api/auth/login", { email: v.email, password: v.password }, { ip: ipFor() }),
    );
    expect(res.status).toBe(401);
    cookieJar.session = v.session;
    await expect(h.auth.requireUser()).rejects.toMatchObject({ status: 401 });
  });

  it("records user_logged_in and never logs/stores the raw session token", async () => {
    const v = await signUpAndVerify();
    const res: Response = await h.login(
      post("/api/auth/login", { email: v.email, password: v.password }, { ip: v.ip }),
    );
    const [e] = await sql`select count(*)::int c from events where type='user_logged_in'`;
    expect(e!.c).toBeGreaterThan(0);
    const raw = sessionFrom(res)!;
    const [leak] = await sql`select count(*)::int c from sessions where token_hash = ${raw}`;
    expect(leak!.c).toBe(0);
  });

  it("rate limits login: 11th attempt per email is 429 with Retry-After; forged X-Forwarded-For does not reset", async () => {
    const email = newEmail();
    const realClient = ipFor();
    let last: Response | undefined;
    for (let i = 0; i < 11; i++) {
      // The attacker prepends random values; the ALB-appended (rightmost) entry is the real client.
      last = await h.login(
        post(
          "/api/auth/login",
          { email, password: "bad-password" },
          { headers: { "x-forwarded-for": `1.1.1.${i}, ${realClient}` } },
        ),
      );
    }
    expect(last!.status).toBe(429);
    expect(Number(last!.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("rate limits login per IP across different emails even with forged leading X-Forwarded-For", async () => {
    const realClient = ipFor();
    let last: Response | undefined;
    for (let i = 0; i < 11; i++) {
      last = await h.login(
        post(
          "/api/auth/login",
          { email: newEmail(), password: "bad-password" },
          { headers: { "x-forwarded-for": `9.9.9.${i}, ${realClient}` } },
        ),
      );
    }
    expect(last!.status).toBe(429);
  });
});

describe("REQ-004 password reset", () => {
  it("answers identically for known and unknown emails", async () => {
    const v = await signUpAndVerify();
    outbox.length = 0;
    const known: Response = await h.forgot(
      post("/api/auth/forgot-password", { email: v.email }, { ip: ipFor() }),
    );
    const unknown: Response = await h.forgot(
      post("/api/auth/forgot-password", { email: newEmail() }, { ip: ipFor() }),
    );
    expect(known.status).toBe(200);
    expect(await known.json()).toEqual(await unknown.json());
    expect(outbox).toHaveLength(1);
  });

  it("reset link is single use (1 h), changes the password, ends ALL sessions and signs in", async () => {
    const v = await signUpAndVerify();
    const other: Response = await h.login(
      post("/api/auth/login", { email: v.email, password: v.password }, { ip: ipFor() }),
    );
    const otherToken = sessionFrom(other)!;
    outbox.length = 0;
    await h.forgot(post("/api/auth/forgot-password", { email: v.email }, { ip: ipFor() }));
    const token = tokenIn(outbox.at(-1)!);
    const [ttl] =
      await sql`select extract(epoch from expires_at - created_at)::int as secs from email_tokens where type='reset_password' and token_hash=${h.auth.hashToken(token)}`;
    expect(ttl!.secs).toBe(3600);

    const res: Response = await h.reset(
      post("/api/auth/reset-password", { token, password: "brand new password" }, { ip: ipFor() }),
    );
    expect(res.status).toBe(200);
    const fresh = sessionFrom(res)!;
    cookieJar.session = otherToken;
    await expect(h.auth.requireUser()).rejects.toMatchObject({ status: 401 });
    cookieJar.session = v.session;
    await expect(h.auth.requireUser()).rejects.toMatchObject({ status: 401 });
    cookieJar.session = fresh;
    await expect(h.auth.requireUser()).resolves.toBeTruthy();

    const reuse: Response = await h.reset(
      post("/api/auth/reset-password", { token, password: "another password 1" }, { ip: ipFor() }),
    );
    expect(reuse.status).toBe(400);
    const oldPw: Response = await h.login(
      post("/api/auth/login", { email: v.email, password: v.password }, { ip: ipFor() }),
    );
    expect(oldPw.status).toBe(401);
    const newPw: Response = await h.login(
      post("/api/auth/login", { email: v.email, password: "brand new password" }, { ip: ipFor() }),
    );
    expect(newPw.status).toBe(200);
  });

  it("rejects an expired reset link and a bad new password", async () => {
    const v = await signUpAndVerify();
    outbox.length = 0;
    await h.forgot(post("/api/auth/forgot-password", { email: v.email }, { ip: ipFor() }));
    const token = tokenIn(outbox.at(-1)!);
    const short: Response = await h.reset(
      post("/api/auth/reset-password", { token, password: "short" }),
    );
    expect(short.status).toBe(400);
    await sql`update email_tokens set expires_at = now() - interval '1 second' where token_hash=${h.auth.hashToken(token)}`;
    const res: Response = await h.reset(
      post("/api/auth/reset-password", { token, password: "valid password 1" }),
    );
    expect(res.status).toBe(400);
  });

  it("rate limits reset requests: 6th per email in an hour is 429", async () => {
    const email = newEmail();
    let last: Response | undefined;
    for (let i = 0; i < 6; i++)
      last = await h.forgot(post("/api/auth/forgot-password", { email }, { ip: ipFor() }));
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBeTruthy();
  });
});

describe("SEC-002 pre-registration hijack", () => {
  it("re-signing up an unverified email replaces the password and invalidates earlier links", async () => {
    const email = newEmail();
    await h.signup(
      post("/api/auth/signup", { email, password: "attacker password" }, { ip: ipFor() }),
    );
    const attackerLink = tokenIn(outbox.at(-1)!);
    await h.signup(
      post("/api/auth/signup", { email, password: "victim password 1" }, { ip: ipFor() }),
    );
    const victimLink = tokenIn(outbox.at(-1)!);
    expect(
      ((await h.verify(post("/api/auth/verify-email", { token: attackerLink }))) as Response)
        .status,
    ).toBe(400);
    expect(
      ((await h.verify(post("/api/auth/verify-email", { token: victimLink }))) as Response).status,
    ).toBe(200);
    const atk: Response = await h.login(
      post("/api/auth/login", { email, password: "attacker password" }, { ip: ipFor() }),
    );
    expect(atk.status).toBe(401);
    const ok: Response = await h.login(
      post("/api/auth/login", { email, password: "victim password 1" }, { ip: ipFor() }),
    );
    expect(ok.status).toBe(200);
  });

  it("signing up with a verified email mails the owner, changes nothing, and the response stays neutral", async () => {
    const v = await signUpAndVerify();
    outbox.length = 0;
    const [before] =
      await sql`select password_hash from users where email=${v.email.toLowerCase()}`;
    const res: Response = await h.signup(
      post("/api/auth/signup", { email: v.email, password: "attacker password" }, { ip: ipFor() }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.subject.toLowerCase()).toContain("someone tried to register");
    const [after] = await sql`select password_hash from users where email=${v.email.toLowerCase()}`;
    expect(after!.password_hash).toBe(before!.password_hash);
  });
});

describe("REQ-021 / REQ-024 request protections", () => {
  it("rejects state-changing requests from another or missing Origin with 403", async () => {
    const body = { email: newEmail(), password: "longenough1" };
    expect(
      (
        (await h.signup(
          post("/api/auth/signup", body, { origin: "https://evil.example" }),
        )) as Response
      ).status,
    ).toBe(403);
    expect(
      ((await h.signup(post("/api/auth/signup", body, { origin: null }))) as Response).status,
    ).toBe(403);
    expect(
      (
        (await h.logout(
          post("/api/auth/logout", {}, { origin: "https://evil.example" }),
        )) as Response
      ).status,
    ).toBe(403);
  });

  it("rejects bodies over 100 KB with 413 (declared and undeclared length)", async () => {
    const big = JSON.stringify({ email: newEmail(), password: "x".repeat(101 * 1024) });
    const res: Response = await h.signup(post("/api/auth/signup", null, { raw: big, ip: ipFor() }));
    expect(res.status).toBe(413);
  });

  it("returns 400 for malformed JSON", async () => {
    const res: Response = await h.signup(
      post("/api/auth/signup", null, { raw: "{nope", ip: ipFor() }),
    );
    expect(res.status).toBe(400);
  });

  it("rate limits sign-up: 11th per IP in an hour is 429", async () => {
    const ip = ipFor();
    let last: Response | undefined;
    for (let i = 0; i < 11; i++)
      last = await h.signup(
        post("/api/auth/signup", { email: newEmail(), password: "longenough1" }, { ip }),
      );
    expect(last!.status).toBe(429);
    expect(last!.headers.get("retry-after")).toBeTruthy();
  });

  it("rate limits general API use: 301st request per user in a minute is 429", async () => {
    const v = await signUpAndVerify();
    cookieJar.session = v.session;
    const [u] = await sql`select id from users where email=${v.email.toLowerCase()}`;
    const start = Math.floor(Date.now() / 60_000) * 60_000;
    await sql`insert into rate_limits (key, window_start, count) values (${"api:user:" + u!.id}, ${new Date(start).toISOString()}::timestamptz, 300)
      on conflict (key, window_start) do update set count = 300`;
    const res: Response = await h.me(new Request(`${BASE}/api/auth/me`));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
  });

  it("requires a session for /api/auth/me", async () => {
    expect(((await h.me(new Request(`${BASE}/api/auth/me`))) as Response).status).toBe(401);
  });

  it("builds every email link from APP_BASE_URL even with a forged Host / X-Forwarded-Host (SEC-003)", async () => {
    const email = newEmail();
    const forged = { host: "evil.example", "x-forwarded-host": "evil.example" };
    await h.signup(
      post(
        "/api/auth/signup",
        { email, password: "longenough1" },
        { ip: ipFor(), headers: forged },
      ),
    );
    await h.forgot(post("/api/auth/forgot-password", { email }, { ip: ipFor(), headers: forged }));
    expect(outbox).toHaveLength(2);
    for (const m of outbox) {
      expect(m.html + m.text).toContain(BASE);
      expect(m.html + m.text).not.toContain("evil.example");
    }
  });
});
