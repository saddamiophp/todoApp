import { and, eq, ne } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { hashToken, type AuthUser } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/password";
import { consumeRateLimit } from "@/lib/rate-limit";
import { rateLimited } from "@/lib/api";

const { users, sessions } = schema;

type Db = ReturnType<typeof getDb>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * REQ-015: a profile time-zone change must recompute pending reminder times (`remind_at`) from the
 * stored local due date/time, without touching the stored dates. The tasks module registers its
 * recompute here; it runs in the same transaction as the profile update.
 */
export type TimeZoneChangeListener = (
  tx: Tx,
  change: { userId: string; from: string; to: string },
) => Promise<void>;
const timeZoneListeners: TimeZoneChangeListener[] = [];
export function onTimeZoneChange(listener: TimeZoneChangeListener) {
  timeZoneListeners.push(listener);
}

export type Profile = {
  email: string;
  timeZone: string;
  remindersEnabled: boolean;
};

export function toProfile(user: AuthUser): Profile {
  return {
    email: user.email,
    timeZone: user.timezone,
    remindersEnabled: user.remindersEnabled,
  };
}

/** SEC-001: the caller passes the already-validated allow-listed fields; columns are mapped by hand. */
export async function updateProfile(
  user: AuthUser,
  input: { timeZone?: string; remindersEnabled?: boolean },
): Promise<Profile> {
  const set: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
  if (input.timeZone !== undefined) set.timezone = input.timeZone;
  if (input.remindersEnabled !== undefined) set.remindersEnabled = input.remindersEnabled;

  const [row] = await getDb().transaction(async (tx) => {
    const updated = await tx
      .update(users)
      .set(set)
      .where(eq(users.id, user.id))
      .returning({ timezone: users.timezone, remindersEnabled: users.remindersEnabled });
    if (input.timeZone !== undefined && input.timeZone !== user.timezone) {
      for (const listener of timeZoneListeners) {
        await listener(tx, { userId: user.id, from: user.timezone, to: input.timeZone });
      }
    }
    return updated;
  });
  return {
    email: user.email,
    timeZone: row!.timezone,
    remindersEnabled: row!.remindersEnabled,
  };
}

export const PASSWORD_ATTEMPTS = { limit: 5, window: 15 * 60 };

export type ChangePasswordResult = { ok: true } | { ok: false; reason: "wrong_password" };

/** Verifies the current password, sets the new one and ends every other session. */
export async function changePassword(
  user: AuthUser,
  currentSessionToken: string,
  input: { currentPassword: string; newPassword: string },
): Promise<ChangePasswordResult> {
  const rl = await consumeRateLimit(
    `password:user:${user.id}`,
    PASSWORD_ATTEMPTS.limit,
    PASSWORD_ATTEMPTS.window,
  );
  if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);

  const db = getDb();
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  if (!row || !(await verifyPassword(row.passwordHash, input.currentPassword))) {
    return { ok: false, reason: "wrong_password" };
  }
  const passwordHash = await hashPassword(input.newPassword);
  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    await tx
      .delete(sessions)
      .where(
        and(eq(sessions.userId, user.id), ne(sessions.tokenHash, hashToken(currentSessionToken))),
      );
  });
  return { ok: true };
}
