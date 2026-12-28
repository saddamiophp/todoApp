import { getDb } from "@/db";
import { ApiError } from "@/lib/api";
import { track } from "@/lib/analytics";
import { onTimeZoneChange } from "@/modules/settings/service";
import { idSchema, MAX_OPEN_TASKS, type View } from "./http";
import { TaskRepository, type TaskRow, type TaskUpdate } from "./repository";
import { computeRemindAt, isOverdue, normalizeTime, todayIn, type LocalDue } from "./time";

export type TaskUser = { id: string; timezone: string };

export type TaskDto = {
  id: string;
  title: string;
  notes: string | null;
  dueDate: string | null;
  /** "HH:MM", local to the user's time zone. */
  dueTime: string | null;
  reminderEnabled: boolean;
  completed: boolean;
  completedAt: string | null;
  /** Open, and the due moment (due time, or end of due date) has passed. */
  overdue: boolean;
  createdAt: string;
  updatedAt: string;
};

export type TaskList = {
  view: View;
  tasks: TaskDto[];
  counts: { all: number; today: number; completed: number };
};

/** Deleted tasks can be restored for this long (they are purged after 24 h). */
export const RESTORE_WINDOW_MS = 24 * 3600_000;

export const taskNotFound = () => new ApiError(404, "Task not found");

export function toDto(row: TaskRow, timeZone: string, now: Date = new Date()): TaskDto {
  const completed = row.completedAt !== null;
  return {
    id: row.id,
    title: row.title,
    notes: row.notes,
    dueDate: row.dueDate,
    dueTime: row.dueTime ? row.dueTime.slice(0, 5) : null,
    reminderEnabled: row.reminderEnabled,
    completed,
    completedAt: row.completedAt?.toISOString() ?? null,
    overdue: !completed && isOverdue({ dueDate: row.dueDate, dueTime: row.dueTime }, timeZone, now),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * The reminder instant for an open task: null when reminders are off, there is no due date, or the
 * moment has already passed (saving a task whose time is past must not fire an instant email).
 */
function reminderFor(
  state: { reminderEnabled: boolean; completed: boolean; deleted: boolean },
  due: LocalDue,
  timeZone: string,
  now: Date,
): Date | null {
  if (!state.reminderEnabled || state.completed || state.deleted) return null;
  const at = computeRemindAt(due, timeZone);
  return at && at.getTime() > now.getTime() ? at : null;
}

const repo = (user: TaskUser) => new TaskRepository(user.id);

function limitReached() {
  return new ApiError(
    409,
    `You have reached the limit of ${MAX_OPEN_TASKS.toLocaleString("en-US")} open tasks. Complete or delete some to add more.`,
  );
}

/** Runs `fn` in a transaction holding this user's task lock, after checking the open-task cap. */
async function withCapCheck<T>(user: TaskUser, fn: (r: TaskRepository) => Promise<T>): Promise<T> {
  return getDb().transaction(async (tx) => {
    const r = repo(user).withExecutor(tx);
    await r.lockOwner();
    if ((await r.countOpen()) >= MAX_OPEN_TASKS) throw limitReached();
    return fn(r);
  });
}

export async function listTasks(user: TaskUser, view: View, now = new Date()): Promise<TaskList> {
  const r = repo(user);
  const today = todayIn(user.timezone, now);
  const [rows, counts] = await Promise.all([
    view === "today" ? r.listToday(today) : view === "completed" ? r.listCompleted() : r.listAll(),
    r.counts(today),
  ]);
  return { view, tasks: rows.map((t) => toDto(t, user.timezone, now)), counts };
}

export type CreateInput = {
  title: string;
  notes?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  reminderEnabled?: boolean;
};

export async function createTask(user: TaskUser, input: CreateInput, now = new Date()) {
  const dueDate = input.dueDate ?? null;
  const dueTime = dueDate && input.dueTime ? normalizeTime(input.dueTime) : null;
  const reminderEnabled = input.reminderEnabled ?? true;
  const row = await withCapCheck(user, (r) =>
    r.insert({
      title: input.title,
      notes: input.notes || null,
      dueDate,
      dueTime,
      reminderEnabled,
      remindAt: reminderFor(
        { reminderEnabled, completed: false, deleted: false },
        { dueDate, dueTime },
        user.timezone,
        now,
      ),
    }),
  );
  await track("task_created", user.id, { hasDueDate: dueDate !== null });
  return toDto(row, user.timezone, now);
}

export async function getTask(user: TaskUser, id: string, now = new Date()) {
  const row = await repo(user).find(id);
  if (!row) throw taskNotFound();
  return toDto(row, user.timezone, now);
}

export type PatchInput = {
  title?: string;
  notes?: string | null;
  dueDate?: string | null;
  dueTime?: string | null;
  reminderEnabled?: boolean;
};

/** SEC-001: columns are mapped by hand from the five allow-listed fields; the body is never spread. */
export async function updateTask(user: TaskUser, id: string, input: PatchInput, now = new Date()) {
  const r = repo(user);
  const existing = await r.find(id);
  if (!existing) throw taskNotFound();

  const dueDate = input.dueDate !== undefined ? input.dueDate : existing.dueDate;
  let dueTime: string | null;
  if (!dueDate) {
    if (input.dueTime) {
      throw new ApiError(400, "Validation failed", {
        fieldErrors: { dueTime: ["A time needs a due date"] },
      });
    }
    dueTime = null; // clearing the date clears the time
  } else if (input.dueTime !== undefined) {
    dueTime = input.dueTime ? normalizeTime(input.dueTime) : null;
  } else {
    dueTime = existing.dueTime;
  }

  const reminderEnabled = input.reminderEnabled ?? existing.reminderEnabled;
  const dueChanged = dueDate !== existing.dueDate || dueTime !== existing.dueTime;

  const set: TaskUpdate = {};
  if (input.title !== undefined) set.title = input.title;
  if (input.notes !== undefined) set.notes = input.notes || null;
  if (input.reminderEnabled !== undefined) set.reminderEnabled = reminderEnabled;
  if (dueChanged) {
    set.dueDate = dueDate;
    set.dueTime = dueTime;
    set.reminderSentAt = null; // a new due moment gets its own reminder
  }
  if (dueChanged || input.reminderEnabled !== undefined) {
    set.remindAt = reminderFor(
      { reminderEnabled, completed: existing.completedAt !== null, deleted: false },
      { dueDate, dueTime },
      user.timezone,
      now,
    );
  }
  const row = await r.update(id, set);
  if (!row) throw taskNotFound();
  return toDto(row, user.timezone, now);
}

export async function completeTask(user: TaskUser, id: string, now = new Date()) {
  const r = repo(user);
  const existing = await r.find(id);
  if (!existing) throw taskNotFound();
  if (existing.completedAt) return toDto(existing, user.timezone, now);
  const row = await r.update(id, { completedAt: now, remindAt: null });
  if (!row) throw taskNotFound();
  await track("task_completed", user.id);
  return toDto(row, user.timezone, now);
}

export async function reopenTask(user: TaskUser, id: string, now = new Date()) {
  const existing = await repo(user).find(id);
  if (!existing) throw taskNotFound();
  if (!existing.completedAt) return toDto(existing, user.timezone, now);
  const row = await withCapCheck(user, async (r) => {
    return r.update(id, {
      completedAt: null,
      remindAt: reminderFor(
        { reminderEnabled: existing.reminderEnabled, completed: false, deleted: false },
        { dueDate: existing.dueDate, dueTime: existing.dueTime },
        user.timezone,
        now,
      ),
    });
  });
  if (!row) throw taskNotFound();
  await track("task_reopened", user.id);
  return toDto(row, user.timezone, now);
}

/** Soft delete. The row stays (for undo) until the worker purges it after 24 h. */
export async function deleteTask(user: TaskUser, id: string, now = new Date()) {
  const r = repo(user);
  if (!(await r.find(id))) throw taskNotFound();
  const row = await r.update(id, { deletedAt: now, remindAt: null });
  if (!row) throw taskNotFound();
  await track("task_deleted", user.id);
  return { id, deleted: true as const };
}

export async function restoreTask(user: TaskUser, id: string, now = new Date()) {
  const r = repo(user);
  const visible = await r.find(id);
  if (visible) return toDto(visible, user.timezone, now); // already restored (e.g. double click)
  const deleted = await r.findDeleted(id);
  if (!deleted?.deletedAt || now.getTime() - deleted.deletedAt.getTime() > RESTORE_WINDOW_MS) {
    throw taskNotFound();
  }
  const isOpen = deleted.completedAt === null;
  const update = (tr: TaskRepository) =>
    tr.update(id, {
      deletedAt: null,
      remindAt: reminderFor(
        { reminderEnabled: deleted.reminderEnabled, completed: !isOpen, deleted: false },
        { dueDate: deleted.dueDate, dueTime: deleted.dueTime },
        user.timezone,
        now,
      ),
    });
  const row = isOpen ? await withCapCheck(user, update) : await update(r);
  if (!row) throw taskNotFound();
  await track("task_restored", user.id);
  return toDto(row, user.timezone, now);
}

/**
 * REQ-015 / REQ-012: when a profile time zone changes, pending reminders are recomputed from the
 * stored local due date/time (the stored values themselves do not change). Runs inside the
 * profile-update transaction.
 */
onTimeZoneChange(async (tx, { userId, to }) => {
  const r = new TaskRepository(userId, tx);
  const now = new Date();
  for (const t of await r.listOpenWithDueDate()) {
    const remindAt = reminderFor(
      { reminderEnabled: t.reminderEnabled, completed: false, deleted: false },
      { dueDate: t.dueDate, dueTime: t.dueTime },
      to,
      now,
    );
    if (remindAt?.getTime() !== t.remindAt?.getTime()) await r.update(t.id, { remindAt });
  }
});

/** Malformed ids are treated like unknown ones: 404, never a distinguishable 400. */
export function parseTaskId(params: Record<string, string>): string {
  const parsed = idSchema.safeParse(params.id);
  if (!parsed.success) throw taskNotFound();
  return parsed.data;
}
