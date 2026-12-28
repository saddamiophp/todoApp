import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { getConfig } from "@/lib/config";
import { getDb, schema } from "@/db";

export const SESSION_COOKIE = "session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Sliding expiry is refreshed at most this often to avoid a write per request. */
const TOUCH_INTERVAL_MS = 60 * 1000;

export type AuthUser = {
  id: string;
  email: string;
  role: "user" | "admin";
  timezone: string;
  remindersEnabled: boolean;
  emailVerified: boolean;
};

export class AuthError extends Error {
  constructor(
    public readonly status: 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** 256-bit URL-safe random token. Only its SHA-256 hash is ever stored. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sessionCookieHeader(token: string | null): string {
  const secure = getConfig().APP_BASE_URL.startsWith("https://");
  const parts = [
    `${SESSION_COOKIE}=${token ?? ""}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    token ? `Max-Age=${SESSION_TTL_MS / 1000}` : "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export async function createSession(
  userId: string,
  meta: { ip?: string | null; userAgent?: string | null } = {},
): Promise<string> {
  const token = generateToken();
  await getDb()
    .insert(schema.sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      ip: meta.ip ?? null,
      userAgent: meta.userAgent?.slice(0, 300) ?? null,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    });
  return token;
}

/**
 * SEC-006: every route handler and server component that needs a user MUST call requireUser()
 * (or requireAdmin()). Middleware is never the only gate.
 * Route handlers: catch AuthError and return `Response.json({error}, {status})`.
 * Task APIs must use requireVerifiedUser() (unverified accounts get 403).
 */
export async function requireUser(): Promise<AuthUser> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) throw new AuthError(401, "Not authenticated");
  const db = getDb();
  const tokenHash = hashToken(token);
  const now = new Date();
  const [row] = await db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      role: schema.users.role,
      timezone: schema.users.timezone,
      remindersEnabled: schema.users.remindersEnabled,
      status: schema.users.status,
      emailVerifiedAt: schema.users.emailVerifiedAt,
      lastSeenAt: schema.sessions.lastSeenAt,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.tokenHash, tokenHash), gt(schema.sessions.expiresAt, now)))
    .limit(1);
  if (!row || row.status !== "active") throw new AuthError(401, "Not authenticated");
  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db
      .update(schema.sessions)
      .set({ lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_TTL_MS) })
      .where(eq(schema.sessions.tokenHash, tokenHash));
  }
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    timezone: row.timezone,
    remindersEnabled: row.remindersEnabled,
    emailVerified: row.emailVerifiedAt !== null,
  };
}

export async function requireVerifiedUser(): Promise<AuthUser> {
  const user = await requireUser();
  if (!user.emailVerified) throw new AuthError(403, "Email not verified");
  return user;
}

export async function requireAdmin(): Promise<AuthUser> {
  const user = await requireVerifiedUser();
  if (user.role !== "admin") throw new AuthError(403, "Forbidden");
  return user;
}
