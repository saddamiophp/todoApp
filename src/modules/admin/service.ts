import { and, count, desc, eq, ilike, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { STEP_UP_TTL_MS, type AdminUser } from "@/lib/auth";
import { getNotifier } from "@/lib/email";
import { logger } from "@/lib/logger";
import { hashPassword, verifyPassword } from "@/lib/password";
import { consumeRateLimit } from "@/lib/rate-limit";
import { ApiError, rateLimited } from "@/lib/api";

const { users, sessions, adminAuditLog } = schema;

export const PAGE_SIZE = 25;
export const AUDIT_ACTIONS = [
  "disable",
  "enable",
  "delete",
  "grant_admin",
  "revoke_admin",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Escapes LIKE wildcards so a search for "100%" matches literally. */
function likePattern(q: string) {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export type AdminUserRow = {
  id: string;
  email: string;
  createdAt: Date;
  verified: boolean;
  status: "active" | "disabled";
  role: "user" | "admin";
  lastActiveAt: Date | null;
  taskCount: number;
};

/** The admin views never select task titles or notes: only counts (REQ-018, SEC REQ-022). */
const userColumns = {
  id: users.id,
  email: users.email,
  createdAt: users.createdAt,
  verified: sql<boolean>`${users.emailVerifiedAt} is not null`,
  status: users.status,
  role: users.role,
  // Drizzle drops the table qualifier in single-table selects, so `"users"."id"` is spelled out to
  // avoid resolving to the sub-select's own `id` column.
  lastActiveAt: sql<Date | null>`(select max(e.created_at) from events e where e.user_id = "users"."id")`,
  taskCount: sql<number>`(select count(*)::int from tasks t where t.user_id = "users"."id" and t.deleted_at is null)`,
};

export async function listUsers(input: { q?: string; page: number }) {
  const db = getDb();
  const where = input.q?.trim() ? ilike(users.email, likePattern(input.q.trim())) : undefined;
  const [totalRow] = await db.select({ total: count() }).from(users).where(where);
  const total = totalRow?.total ?? 0;
  const rows = (await db
    .select(userColumns)
    .from(users)
    .where(where)
    .orderBy(desc(users.createdAt), desc(users.id))
    .limit(PAGE_SIZE)
    .offset((input.page - 1) * PAGE_SIZE)) as AdminUserRow[];
  return { users: rows, page: input.page, pageSize: PAGE_SIZE, total: Number(total) };
}

export async function getUserDetail(id: string) {
  const db = getDb();
  const [row] = await db
    .select({
      ...userColumns,
      timezone: users.timezone,
      remindersEnabled: users.remindersEnabled,
      emailSuppressed: sql<boolean>`${users.emailSuppressedAt} is not null`,
      openTasks: sql<number>`(select count(*)::int from tasks t where t.user_id = "users"."id" and t.deleted_at is null and t.completed_at is null)`,
      completedTasks: sql<number>`(select count(*)::int from tasks t where t.user_id = "users"."id" and t.deleted_at is null and t.completed_at is not null)`,
    })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  return row ?? null;
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

async function audit(
  tx: Tx,
  admin: { id: string; email: string },
  action: AuditAction,
  target: { id: string; email: string },
  ip: string,
) {
  await tx.insert(adminAuditLog).values({
    adminId: admin.id,
    adminEmail: admin.email,
    action,
    targetUserId: target.id,
    targetEmail: target.email,
    ip,
  });
}

/** SEC-005: structured event the ops task turns into a CloudWatch metric filter / alarm. */
function logSecurityEvent(
  action: AuditAction,
  admin: { id: string; email: string },
  target: { id: string; email: string },
) {
  logger.warn(
    {
      event: "admin_security_event",
      action,
      adminId: admin.id,
      targetUserId: target.id,
    },
    "admin security event",
  );
}

/** Emails every admin about a role grant or deletion; never fails the action. */
async function alertAdmins(
  action: "grant_admin" | "delete",
  actorEmail: string,
  targetEmail: string,
) {
  try {
    const admins = await getDb()
      .select({ email: users.email })
      .from(users)
      .where(and(eq(users.role, "admin"), eq(users.status, "active")));
    const notifier = getNotifier();
    await Promise.all(
      admins.map((a) =>
        notifier
          .sendAdminAlert(a.email, { action, actorEmail, targetEmail })
          .catch((err) =>
            logger.error({ err: (err as Error).message }, "admin alert email failed"),
          ),
      ),
    );
  } catch (err) {
    logger.error({ err: (err as Error).message }, "admin alert failed");
  }
}

// --- SEC-005 step-up --------------------------------------------------------------------------

export const STEP_UP_ATTEMPTS = { limit: 5, window: 15 * 60 };

/** Verifies the admin's current password and stamps the session; valid for STEP_UP_TTL_MS. */
export async function stepUp(admin: AdminUser, password: string) {
  const rl = await consumeRateLimit(
    `stepup:user:${admin.id}`,
    STEP_UP_ATTEMPTS.limit,
    STEP_UP_ATTEMPTS.window,
  );
  if (!rl.allowed) throw rateLimited(rl.retryAfterSeconds);
  const db = getDb();
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, admin.id))
    .limit(1);
  if (!row || !(await verifyPassword(row.passwordHash, password))) {
    throw new ApiError(400, "Validation failed", {
      fieldErrors: { password: ["Password is incorrect"] },
    });
  }
  const expiresAt = new Date(Date.now() + STEP_UP_TTL_MS);
  await db.update(sessions).set({ stepUpAt: new Date() }).where(eq(sessions.id, admin.sessionId));
  return { ok: true, validUntil: expiresAt.toISOString() };
}

// --- actions ----------------------------------------------------------------------------------

async function loadTarget(id: string) {
  const [t] = await getDb()
    .select({ id: users.id, email: users.email, role: users.role, status: users.status })
    .from(users)
    .where(eq(users.id, id))
    .limit(1);
  if (!t) throw new ApiError(404, "User not found");
  return t;
}

function rejectSelf(admin: AdminUser, targetId: string, what: string) {
  if (admin.id === targetId) throw new ApiError(403, `You cannot ${what} your own account`);
}

export async function disableUser(admin: AdminUser, targetId: string, ip: string) {
  rejectSelf(admin, targetId, "disable");
  const target = await loadTarget(targetId);
  if (target.role === "admin") {
    // A disabled last admin would lock everyone out; protect it like a role removal.
    await assertNotLastAdmin(targetId);
  }
  await getDb().transaction(async (tx) => {
    await tx
      .update(users)
      .set({ status: "disabled", updatedAt: new Date() })
      .where(eq(users.id, targetId));
    // Ends all sessions immediately (REQ-018 requires within 1 minute); reminders skip disabled users.
    await tx.delete(sessions).where(eq(sessions.userId, targetId));
    await audit(tx, admin, "disable", target, ip);
  });
  logSecurityEvent("disable", admin, target);
  return { ok: true };
}

export async function enableUser(admin: AdminUser, targetId: string, ip: string) {
  const target = await loadTarget(targetId);
  await getDb().transaction(async (tx) => {
    await tx
      .update(users)
      .set({ status: "active", updatedAt: new Date() })
      .where(eq(users.id, targetId));
    await audit(tx, admin, "enable", target, ip);
  });
  return { ok: true };
}

async function assertNotLastAdmin(targetId: string) {
  const [row] = await getDb()
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.status, "active"), ne(users.id, targetId)));
  if (Number(row?.n ?? 0) === 0) throw new ApiError(409, "You cannot remove the last admin");
}

export async function deleteUser(
  admin: AdminUser,
  targetId: string,
  confirmEmail: string,
  ip: string,
) {
  rejectSelf(admin, targetId, "delete");
  const target = await loadTarget(targetId);
  if (confirmEmail.trim().toLowerCase() !== target.email.toLowerCase()) {
    throw new ApiError(400, "Validation failed", {
      fieldErrors: { confirmEmail: ["Type the user's email exactly to confirm"] },
    });
  }
  if (target.role === "admin") await assertNotLastAdmin(targetId);
  await getDb().transaction(async (tx) => {
    // Audit first: the FK to the user is set to NULL afterwards while the email snapshot stays.
    await audit(tx, admin, "delete", target, ip);
    // Cascades: sessions, email tokens, tasks. Events keep their rows with user_id set to NULL.
    await tx.delete(users).where(eq(users.id, targetId));
  });
  logSecurityEvent("delete", admin, target);
  await alertAdmins("delete", admin.email, target.email);
  return { ok: true };
}

export async function setRole(
  admin: AdminUser,
  targetId: string,
  role: "user" | "admin",
  ip: string,
) {
  if (admin.id === targetId) throw new ApiError(403, "You cannot change your own role");
  const target = await loadTarget(targetId);
  if (target.role === role) return { ok: true, role };
  if (role === "user") await assertNotLastAdmin(targetId);
  const action: AuditAction = role === "admin" ? "grant_admin" : "revoke_admin";
  await getDb().transaction(async (tx) => {
    await tx.update(users).set({ role, updatedAt: new Date() }).where(eq(users.id, targetId));
    await audit(tx, admin, action, target, ip);
  });
  logSecurityEvent(action, admin, target);
  if (role === "admin") await alertAdmins("grant_admin", admin.email, target.email);
  return { ok: true, role };
}

export async function listAudit(page: number) {
  const db = getDb();
  const [totalRow] = await db.select({ total: count() }).from(adminAuditLog);
  const total = totalRow?.total ?? 0;
  const rows = await db
    .select({
      id: adminAuditLog.id,
      adminEmail: adminAuditLog.adminEmail,
      action: adminAuditLog.action,
      targetEmail: adminAuditLog.targetEmail,
      createdAt: adminAuditLog.createdAt,
    })
    .from(adminAuditLog)
    .orderBy(desc(adminAuditLog.createdAt), desc(adminAuditLog.id))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  return { entries: rows, page, pageSize: PAGE_SIZE, total: Number(total) };
}

// --- create-admin (REQ-019 first admin) ---------------------------------------------------------

/**
 * Creates a verified admin, or promotes an existing user. Used by `scripts/create-admin.ts`.
 * A new account needs a password; an existing account keeps its own.
 */
export async function createOrPromoteAdmin(
  email: string,
  password?: string,
): Promise<{ created: boolean; promoted: boolean }> {
  const db = getDb();
  const normalized = email.trim().toLowerCase();
  const [existing] = await db.select().from(users).where(eq(users.email, normalized)).limit(1);
  if (existing) {
    const promoted = existing.role !== "admin";
    await db
      .update(users)
      .set({
        role: "admin",
        status: "active",
        emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(eq(users.id, existing.id));
    if (promoted) {
      await db.insert(adminAuditLog).values({
        adminEmail: "create-admin script",
        action: "grant_admin",
        targetUserId: existing.id,
        targetEmail: existing.email,
      });
    }
    return { created: false, promoted };
  }
  if (!password) throw new Error("A password is required to create a new admin account");
  const [u] = await db
    .insert(users)
    .values({
      email: normalized,
      passwordHash: await hashPassword(password),
      role: "admin",
      emailVerifiedAt: new Date(),
    })
    .returning({ id: users.id });
  await db.insert(adminAuditLog).values({
    adminEmail: "create-admin script",
    action: "grant_admin",
    targetUserId: u!.id,
    targetEmail: normalized,
  });
  return { created: true, promoted: true };
}
