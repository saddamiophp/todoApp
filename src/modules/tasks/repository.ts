import { and, asc, desc, eq, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { getDb, schema, type Db } from "@/db";

const { tasks } = schema;

export type TaskRow = typeof tasks.$inferSelect;
export type TaskUpdate = Partial<
  Pick<
    typeof tasks.$inferInsert,
    | "title"
    | "notes"
    | "dueDate"
    | "dueTime"
    | "reminderEnabled"
    | "remindAt"
    | "reminderSentAt"
    | "completedAt"
    | "deletedAt"
  >
>;
export type TaskInsert = Pick<
  typeof tasks.$inferInsert,
  "title" | "notes" | "dueDate" | "dueTime" | "reminderEnabled" | "remindAt"
>;
/** A transaction handle or the plain connection. */
export type Executor = Pick<Db, "select" | "insert" | "update" | "delete" | "execute">;

/** Completed list is capped so the payload stays bounded. */
export const COMPLETED_LIMIT = 500;

/**
 * REQ-022: the ONLY place task rows are read or written. Every query carries `tasks.user_id = $userId`,
 * so a task id that belongs to someone else behaves exactly like one that does not exist.
 * Code review rule: no other module may query `schema.tasks` directly.
 */
export class TaskRepository {
  constructor(
    private readonly userId: string,
    private readonly db: Executor = getDb(),
  ) {}

  /** Same repository inside a transaction. */
  withExecutor(db: Executor) {
    return new TaskRepository(this.userId, db);
  }

  private owned(...extra: (SQL | undefined)[]) {
    return and(eq(tasks.userId, this.userId), ...extra);
  }

  private static readonly open = and(isNull(tasks.completedAt), isNull(tasks.deletedAt));

  /** Serialises open-task-count checks for this user within a transaction. */
  async lockOwner() {
    await this.db.execute(sql`select pg_advisory_xact_lock(hashtext(${"tasks:" + this.userId}))`);
  }

  async countOpen(): Promise<number> {
    const [row] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(tasks)
      .where(this.owned(TaskRepository.open));
    return row?.n ?? 0;
  }

  async counts(today: string): Promise<{ all: number; today: number; completed: number }> {
    const [row] = await this.db
      .select({
        all: sql<number>`count(*) filter (where ${tasks.completedAt} is null)::int`,
        today: sql<number>`count(*) filter (where ${tasks.completedAt} is null and ${tasks.dueDate} <= ${today}::date)::int`,
        completed: sql<number>`count(*) filter (where ${tasks.completedAt} is not null)::int`,
      })
      .from(tasks)
      .where(this.owned(isNull(tasks.deletedAt)));
    return row ?? { all: 0, today: 0, completed: 0 };
  }

  /** Open, not deleted: dated first by due date then time (date-only last that day), undated newest first. */
  listAll(): Promise<TaskRow[]> {
    return this.db
      .select()
      .from(tasks)
      .where(this.owned(TaskRepository.open))
      .orderBy(
        sql`${tasks.dueDate} asc nulls last`,
        sql`${tasks.dueTime} asc nulls last`,
        desc(tasks.createdAt),
        asc(tasks.id),
      );
  }

  /** Open tasks due `today` or earlier, in due-moment order (so overdue tasks come first). */
  listToday(today: string): Promise<TaskRow[]> {
    return this.db
      .select()
      .from(tasks)
      .where(this.owned(TaskRepository.open, lte(tasks.dueDate, today)))
      .orderBy(
        asc(tasks.dueDate),
        sql`${tasks.dueTime} asc nulls last`,
        desc(tasks.createdAt),
        asc(tasks.id),
      );
  }

  listCompleted(): Promise<TaskRow[]> {
    return this.db
      .select()
      .from(tasks)
      .where(this.owned(isNotNull(tasks.completedAt), isNull(tasks.deletedAt)))
      .orderBy(desc(tasks.completedAt), asc(tasks.id))
      .limit(COMPLETED_LIMIT);
  }

  /** Visible (not soft-deleted) task by id, or undefined. */
  async find(id: string): Promise<TaskRow | undefined> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(this.owned(eq(tasks.id, id), isNull(tasks.deletedAt)))
      .limit(1);
    return row;
  }

  /** Soft-deleted task by id (for restore). */
  async findDeleted(id: string): Promise<TaskRow | undefined> {
    const [row] = await this.db
      .select()
      .from(tasks)
      .where(this.owned(eq(tasks.id, id), isNotNull(tasks.deletedAt)))
      .limit(1);
    return row;
  }

  async insert(values: TaskInsert): Promise<TaskRow> {
    const [row] = await this.db
      .insert(tasks)
      .values({ ...values, userId: this.userId })
      .returning();
    return row!;
  }

  /** Updates a visible or deleted task by id; returns undefined when it is not the caller's. */
  async update(id: string, set: TaskUpdate): Promise<TaskRow | undefined> {
    const [row] = await this.db
      .update(tasks)
      .set({ ...set, updatedAt: new Date() })
      .where(this.owned(eq(tasks.id, id)))
      .returning();
    return row;
  }

  /** Open tasks that have a due date, for reminder recomputation after a time-zone change. */
  listOpenWithDueDate(): Promise<TaskRow[]> {
    return this.db
      .select()
      .from(tasks)
      .where(this.owned(TaskRepository.open, isNotNull(tasks.dueDate)));
  }
}

/** Worker maintenance (not user-scoped by design): permanently removes tasks deleted over `maxAgeHours` ago. */
export async function purgeDeletedTasks(maxAgeHours = 24, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - maxAgeHours * 3600_000);
  const rows = await getDb()
    .delete(tasks)
    .where(and(isNotNull(tasks.deletedAt), lte(tasks.deletedAt, cutoff)))
    .returning({ id: tasks.id });
  return rows.length;
}
