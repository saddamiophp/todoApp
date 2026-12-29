import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { getConfig } from "@/lib/config";
import { getDb, schema } from "@/db";
import { trackAppOpened } from "@/lib/analytics";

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

/** SEC-005: admin sessions expire after 30 minutes idle and 12 hours absolute. */
export const ADMIN_IDLE_MS = 30 * 60 * 1000;
export const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
/** SEC-005: a password re-entry authorises sensitive admin actions for this long. */
export const STEP_UP_TTL_MS = 5 * 60 * 1000;

export type AdminUser = AuthUser & { sessionId: string; stepUpAt: Date | null };

export class AuthError extends Error {
  constructor(
    public readonly status: 401 | 403,
    message: string,
    public readonly code?: string,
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
async function loadSession(): Promise<AdminUser> {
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
      sessionId: schema.sessions.id,
      sessionCreatedAt: schema.sessions.createdAt,
      stepUpAt: schema.sessions.stepUpAt,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.tokenHash, tokenHash), gt(schema.sessions.expiresAt, now)))
    .limit(1);
  if (!row || row.status !== "active") throw new AuthError(401, "Not authenticated");
  if (
    row.role === "admin" &&
    (now.getTime() - row.lastSeenAt.getTime() > ADMIN_IDLE_MS ||
      now.getTime() - row.sessionCreatedAt.getTime() > ADMIN_ABSOLUTE_MS)
  ) {
    await db.delete(schema.sessions).where(eq(schema.sessions.id, row.sessionId));
    throw new AuthError(401, "Session expired");
  }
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
    sessionId: row.sessionId,
    stepUpAt: row.stepUpAt,
  };
}

export async function requireUser(): Promise<AuthUser> {
  const { sessionId: _s, stepUpAt: _t, ...user } = await loadSession();
  void _s;
  void _t;
  // REQ-016: first authenticated request of the UTC day records app_opened (deduplicated).
  await trackAppOpened(user.id);
  return user;
}

export async function requireVerifiedUser(): Promise<AuthUser> {
  const user = await requireUser();
  if (!user.emailVerified) throw new AuthError(403, "Email not verified");
  return user;
}

/** SEC-006: every admin handler and page calls this. Non-admins get 403 (APIs) or 404 (pages). */
export async function requireAdmin(): Promise<AdminUser> {
  const session = await loadSession();
  if (session.emailVerified === false || session.role !== "admin") {
    throw new AuthError(403, "Forbidden");
  }
  return session;
}

/** SEC-005: throws 403 `step_up_required` unless the admin re-entered their password < 5 min ago. */
export function assertStepUp(admin: AdminUser, now = new Date()) {
  if (!admin.stepUpAt || now.getTime() - admin.stepUpAt.getTime() > STEP_UP_TTL_MS) {
    throw new AuthError(403, "Password confirmation required", "step_up_required");
  }
}

