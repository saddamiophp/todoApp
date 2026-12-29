import { sql } from "drizzle-orm";
import {
  bigserial,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

/** Case-insensitive text (requires the `citext` extension, created in the first migration). */
const citext = customType<{ data: string }>({ dataType: () => "citext" });

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const userRole = pgEnum("user_role", ["user", "admin"]);
export const userStatus = pgEnum("user_status", ["active", "disabled"]);
export const emailTokenType = pgEnum("email_token_type", ["verify_email", "reset_password"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: citext("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name"),
  role: userRole("role").notNull().default("user"),
  status: userStatus("status").notNull().default("active"),
  timezone: text("timezone").notNull().default("UTC"),
  /** Account-wide reminder switch (Settings); the worker skips users who turned reminders off. */
  remindersEnabled: boolean("reminders_enabled").notNull().default(true),
  emailVerifiedAt: ts("email_verified_at"),
  /** Set on hard bounce / complaint (SES via SNS); the sender skips suppressed addresses. */
  emailSuppressedAt: ts("email_suppressed_at"),
  emailSuppressedReason: text("email_suppressed_reason"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** SHA-256 of the opaque session token; the raw token only lives in the cookie. */
    tokenHash: text("token_hash").notNull().unique(),
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    /** SEC-005: last successful password re-entry for admin actions (valid 5 minutes). */
    stepUpAt: ts("step_up_at"),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

export const emailTokens = pgTable(
  "email_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: emailTokenType("type").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    usedAt: ts("used_at"),
  },
  (t) => [index("email_tokens_user_type_idx").on(t.userId, t.type)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 500 }).notNull(),
    notes: text("notes"),
    /** Calendar date (YYYY-MM-DD) in the user's time zone; stored as entered, never shifted. */
    dueDate: date("due_date", { mode: "string" }),
    /** Optional local time (HH:MM:SS); only allowed when dueDate is set. */
    dueTime: time("due_time"),
    reminderEnabled: boolean("reminder_enabled").notNull().default(true),
    /** UTC instant of the reminder, computed from dueDate/dueTime and the owner's time zone. */
    remindAt: ts("remind_at"),
    reminderSentAt: ts("reminder_sent_at"),
    completedAt: ts("completed_at"),
    /** Soft delete for undo; rows are purged after 24 h. */
    deletedAt: ts("deleted_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("tasks_user_state_due_idx").on(t.userId, t.completedAt, t.deletedAt, t.dueDate),
    // Worker scan for due reminders.
    index("tasks_remind_at_idx")
      .on(t.remindAt)
      .where(
        sql`${t.reminderSentAt} IS NULL AND ${t.completedAt} IS NULL AND ${t.deletedAt} IS NULL`,
      ),
    index("tasks_deleted_at_idx")
      .on(t.deletedAt)
      .where(sql`${t.deletedAt} IS NOT NULL`),
  ],
);
export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("events_type_created_idx").on(t.type, t.createdAt),
    index("events_user_idx").on(t.userId),
    // REQ-016: app_opened at most once per user per UTC day, enforced by the database.
    uniqueIndex("events_app_opened_user_day_uq")
      .on(t.userId, sql`((${t.createdAt} AT TIME ZONE 'UTC')::date)`)
      .where(sql`${t.type} = 'app_opened' AND ${t.userId} IS NOT NULL`),
  ],
);

export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    adminId: uuid("admin_id").references(() => users.id, { onDelete: "set null" }),
    /** Snapshot of the acting admin's email (kept after the account is deleted). */
    adminEmail: text("admin_email"),
    /** disable | enable | delete | grant_admin | revoke_admin */
    action: text("action").notNull(),
    targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
    targetEmail: text("target_email"),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    ip: text("ip"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("admin_audit_created_idx").on(t.createdAt),
    index("admin_audit_admin_idx").on(t.adminId),
  ],
);

export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: ts("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    uniqueIndex("rate_limits_key_window_uq").on(t.key, t.windowStart),
  ],
);
