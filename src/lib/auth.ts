import { createHash } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb, schema } from "@/db";

export const SESSION_COOKIE = "session";

export type AuthUser = {
  id: string;
  email: string;
  role: "user" | "admin";
  timezone: string;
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

/**
 * SEC-006: every route handler and server component that needs a user MUST call requireUser()
 * (or requireAdmin()). Middleware is never the only gate.
 * Route handlers: catch AuthError and return `Response.json({error}, {status})`.
 */
export async function requireUser(): Promise<AuthUser> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) throw new AuthError(401, "Not authenticated");
  const [row] = await getDb()
    .select({
      id: schema.users.id,
      email: schema.users.email,
      role: schema.users.role,
      timezone: schema.users.timezone,
      status: schema.users.status,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(
      and(
        eq(schema.sessions.tokenHash, hashToken(token)),
        gt(schema.sessions.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!row || row.status !== "active") throw new AuthError(401, "Not authenticated");
  return { id: row.id, email: row.email, role: row.role, timezone: row.timezone };
}

export async function requireAdmin(): Promise<AuthUser> {
  const user = await requireUser();
  if (user.role !== "admin") throw new AuthError(403, "Forbidden");
  return user;
}
