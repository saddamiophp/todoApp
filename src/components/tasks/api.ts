import type { TaskDto, TaskList } from "@/modules/tasks/service";

export type { TaskDto, TaskList };

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message);
  }
  /** Message for display: field errors first, then the server message. */
  get display(): string {
    const fields = this.fieldErrors ? Object.values(this.fieldErrors).flat() : [];
    return fields.length ? fields.join(" ") : this.message;
  }
}

export const NETWORK_ERROR = "Can't reach the server. Check your connection and try again.";

export async function api<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new HttpError(0, NETWORK_ERROR);
  }
  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    fieldErrors?: Record<string, string[]>;
  };
  if (res.status === 401) {
    window.location.assign("/login");
    throw new HttpError(401, "Your session has ended. Please log in again.");
  }
  if (!res.ok) {
    throw new HttpError(
      res.status,
      data.error ?? "Something went wrong. Please try again.",
      data.fieldErrors,
    );
  }
  return data as T;
}

/** Today's date (YYYY-MM-DD) in the given IANA time zone. */
export function todayIn(timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** Same order as the server: due date, due time (nulls last), then newest first. */
export function compareTasks(a: TaskDto, b: TaskDto): number {
  const by = (x: string | null, y: string | null) =>
    x === y ? 0 : x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
  return (
    by(a.dueDate, b.dueDate) ||
    by(a.dueTime, b.dueTime) ||
    (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)
  );
}

export function formatDue(task: TaskDto): string | null {
  if (!task.dueDate) return null;
  const [y, m, d] = task.dueDate.split("-").map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: y === new Date().getFullYear() ? undefined : "numeric",
  });
  return task.dueTime ? `${date}, ${task.dueTime}` : date;
}
