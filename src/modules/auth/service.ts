import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { track } from "@/lib/analytics";
import { createSession, generateToken, hashToken } from "@/lib/auth";
import { getNotifier } from "@/lib/email";
import { burnPasswordTime, hashPassword, verifyPassword } from "@/lib/password";
import { consumeRateLimit, LIMITS } from "@/lib/rate-limit";
import { rateLimited } from "@/lib/api";

const { users, emailTokens, sessions } = schema;

export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 60 * 60 * 1000;
export const DEFAULT_TIMEZONE = "America/New_York";

export type SessionMeta = { ip: string; userAgent: string | null };

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Browser-reported IANA zone, falling back to America/New_York when missing or invalid. */
export function resolveTimezone(tz: string | undefined): string {
  if (!tz) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

async function issueToken(userId: string, type: "verify_email" | "reset_password", ttlMs: number) {
  const db = getDb();
  // A new link invalidates every older unused link of the same type.
  await db
    .update(emailTokens)
    .set({ usedAt: new Date() })
    .where(
      and(eq(emailTokens.userId, userId), eq(emailTokens.type, type), isNull(emailTokens.usedAt)),
    );
  const token = generateToken();
  await db
    .insert(emailTokens)
    .values({ userId, type, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs) });
  return token;
}

/** Atomically consumes a valid, unused, unexpired token; returns its user id or null. */
async function consumeToken(token: string, type: "verify_email" | "reset_password") {
  const [row] = await getDb()
    .update(emailTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(emailTokens.tokenHash, hashToken(token)),
        eq(emailTokens.type, type),
        isNull(emailTokens.usedAt),
        sql`${emailTokens.expiresAt} > now()`,
      ),
    )
    .returning({ userId: emailTokens.userId });
  return row?.userId ?? null;
}

export async function signUp(
  input: { email: string; password: string; timezone?: string },
  ip: string,
) {
  const rl = await consumeRateLimit(
    `signup:ip:${ip}`,
    LIMITS.signupIp.limit,
    LIMITS.signupIp.window,
  );
  if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);

  const email = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password);
  const db = getDb();
  const [existing] = await db.select().from(users).where(eq(users.email, email)).limit(1);

  if (existing?.emailVerifiedAt) {
    // SEC-002: the screen stays neutral; the owner is warned by email.
    await getNotifier().sendRegisterAttempt(email);
    return;
  }

  let userId: string;
  if (existing) {
    // SEC-002 (Option A): re-registering an unverified address replaces the password hash, so
    // whoever pre-registered it cannot keep a known password; earlier links are invalidated below.
    await db
      .update(users)
      .set({ passwordHash, timezone: resolveTimezone(input.timezone), updatedAt: new Date() })
      .where(eq(users.id, existing.id));
    await db.delete(sessions).where(eq(sessions.userId, existing.id));
    userId = existing.id;
  } else {
    try {
      const [created] = await db
        .insert(users)
        .values({ email, passwordHash, timezone: resolveTimezone(input.timezone) })
        .returning({ id: users.id });
      userId = created!.id;
      await track("user_signed_up", userId);
    } catch {
      return; // lost a race with a concurrent sign-up for the same email; stay neutral
    }
  }
  await getNotifier().sendVerification(
    email,
    await issueToken(userId, "verify_email", VERIFY_TTL_MS),
  );
}

/** Resend: rate-limited per email (3/h) whether or not the account exists; always neutral. */
export async function resendVerification(emailRaw: string, ip: string) {
  const email = normalizeEmail(emailRaw);
  const rl = await consumeRateLimit(
    `resend:email:${email}`,
    LIMITS.resendEmail.limit,
    LIMITS.resendEmail.window,
  );
  if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);
  const ipRl = await consumeRateLimit(`resend:ip:${ip}`, 30, 3600);
  if (!ipRl.allowed) throw rateLimited(ipRl.retryAfterSeconds);
  const [user] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
  if (!user || user.emailVerifiedAt || user.status !== "active") return;
  await getNotifier().sendVerification(
    email,
    await issueToken(user.id, "verify_email", VERIFY_TTL_MS),
  );
}

/** Returns a new session token, or null when the link is invalid/expired/used. */
export async function verifyEmail(token: string, meta: SessionMeta): Promise<string | null> {
  const userId = await consumeToken(token, "verify_email");
  if (!userId) return null;
  const [user] = await getDb()
    .update(users)
    .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`, updatedAt: new Date() })
    .where(and(eq(users.id, userId), eq(users.status, "active")))
    .returning({ id: users.id });
  if (!user) return null;
  await track("email_verified", userId);
  return createSession(userId, meta);
}

export type LoginResult =
  { ok: true; token: string; emailVerified: boolean } | { ok: false; retryAfterSeconds?: number };

export async function login(
  input: { email: string; password: string },
  meta: SessionMeta,
): Promise<LoginResult> {
  const email = normalizeEmail(input.email);
  const byEmail = await consumeRateLimit(
    `login:email:${email}`,
    LIMITS.loginEmail.limit,
    LIMITS.loginEmail.window,
  );
  const byIp = await consumeRateLimit(
    `login:ip:${meta.ip}`,
    LIMITS.loginIp.limit,
    LIMITS.loginIp.window,
  );
  if (!byEmail.allowed || !byIp.allowed) {
    const wait = Math.max(
      byEmail.allowed ? 0 : byEmail.retryAfterSeconds,
      byIp.allowed ? 0 : byIp.retryAfterSeconds,
    );
    return { ok: false, retryAfterSeconds: wait };
  }
  const [user] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
  if (!user) {
    await burnPasswordTime(input.password);
    return { ok: false };
  }
  const valid = await verifyPassword(user.passwordHash, input.password);
  if (!valid || user.status !== "active") return { ok: false };
  const token = await createSession(user.id, meta);
  await track("user_logged_in", user.id);
  return { ok: true, token, emailVerified: user.emailVerifiedAt !== null };
}

export async function logout(token: string | undefined) {
  if (!token) return;
  await getDb()
    .delete(sessions)
    .where(eq(sessions.tokenHash, hashToken(token)));
}

/** Always neutral to the caller; throws only for rate limiting (5/h per email and per IP). */
export async function requestPasswordReset(emailRaw: string, ip: string) {
  const email = normalizeEmail(emailRaw);
  const byEmail = await consumeRateLimit(
    `reset:email:${email}`,
    LIMITS.resetEmail.limit,
    LIMITS.resetEmail.window,
  );
  const byIp = await consumeRateLimit(
    `reset:ip:${ip}`,
    LIMITS.resetIp.limit,
    LIMITS.resetIp.window,
  );
  if (!byEmail.allowed || !byIp.allowed) {
    throw rateLimited(
      Math.max(
        byEmail.allowed ? 0 : byEmail.retryAfterSeconds,
        byIp.allowed ? 0 : byIp.retryAfterSeconds,
      ),
    );
  }
  const [user] = await getDb().select().from(users).where(eq(users.email, email)).limit(1);
  if (!user || user.status !== "active") return;
  await getNotifier().sendPasswordReset(
    email,
    await issueToken(user.id, "reset_password", RESET_TTL_MS),
  );
}

/** Sets the new password, ends ALL sessions and returns a fresh session token (null if link invalid). */
export async function resetPassword(
  input: { token: string; password: string },
  meta: SessionMeta,
): Promise<string | null> {
  const userId = await consumeToken(input.token, "reset_password");
  if (!userId) return null;
  const passwordHash = await hashPassword(input.password);
  const db = getDb();
  const [user] = await db
    .update(users)
    .set({
      passwordHash,
      // Following an emailed link proves ownership of the address.
      emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, userId), ne(users.status, "disabled")))
    .returning({ id: users.id });
  if (!user) return null;
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db
    .update(emailTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(emailTokens.userId, userId),
        eq(emailTokens.type, "reset_password"),
        isNull(emailTokens.usedAt),
      ),
    );
  return createSession(userId, meta);
}

