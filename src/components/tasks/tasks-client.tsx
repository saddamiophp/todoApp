"use client";

import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { DetailPanel } from "./detail-panel";
import {
  api,
  compareTasks,
  formatDue,
  HttpError,
  NETWORK_ERROR,
  todayIn,
  type TaskDto,
  type TaskList,
} from "./api";

type View = "all" | "today" | "completed";
type Counts = TaskList["counts"];

const REFRESH_MS = 60_000;
const UNDO_MS = 8_000;
const SKELETON_DELAY_MS = 300;
const TITLE_MAX = 500;

const VIEW_LABEL: Record<View, string> = { all: "All", today: "Today", completed: "Completed" };
const EMPTY: Record<View, string> = {
  all: "No tasks yet. Add your first task above.",
  today: "Nothing is due today. Add a task above to plan your day.",
  completed: "No completed tasks yet.",
};

const btn =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded border border-slate-600 px-4 py-2 font-medium text-slate-900 hover:bg-slate-100";

type Draft = {
  id: string;
  title: string;
  dueDate: string | null;
  status: "saving" | "failed";
  error?: string;
};

export function TasksClient(props: { view: View; timeZone: string; isAdmin: boolean }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { refetchOnWindowFocus: true, retry: 1, staleTime: 10_000 } },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <Screen {...props} />
    </QueryClientProvider>
  );
}

function useDelayed(active: boolean, ms: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) return;
    const t = setTimeout(() => setElapsed(true), ms);
    return () => {
      clearTimeout(t);
      setElapsed(false);
    };
  }, [active, ms]);
  return active && elapsed;
}

function Screen({ view, timeZone, isAdmin }: { view: View; timeZone: string; isAdmin: boolean }) {
  const qc = useQueryClient();
  const addRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [title, setTitle] = useState("");
  const [addError, setAddError] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [open, setOpen] = useState<TaskDto | null>(null);
  const [toast, setToast] = useState<{ id: number; taskId: string } | null>(null);
  const [announce, setAnnounce] = useState("");
  const [actionError, setActionError] = useState("");
  const [counts, setCounts] = useState<Counts | null>(null);
  const draftSeq = useRef(0);

  const query = useQuery({
    queryKey: ["tasks", view],
    queryFn: () => api<TaskList>("GET", `/api/tasks?view=${view}`),
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: false,
  });
  const data = query.data;
  if (
    data &&
    (!counts ||
      counts.all !== data.counts.all ||
      counts.today !== data.counts.today ||
      counts.completed !== data.counts.completed)
  ) {
    setCounts(data.counts);
  }
  const showSkeleton = useDelayed(query.isPending, SKELETON_DELAY_MS);

  // Desktop (fine pointer): the add field is focused on load. Phones keep the keyboard closed.
  useEffect(() => {
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) addRef.current?.focus();
  }, []);

  const refresh = () => void qc.invalidateQueries({ queryKey: ["tasks"] });
  const today = () => todayIn(timeZone);

  // ---- add ---------------------------------------------------------------------------------
  async function send(draft: Draft) {
    try {
      const task = await api<TaskDto>("POST", "/api/tasks", {
        title: draft.title,
        ...(draft.dueDate ? { dueDate: draft.dueDate } : {}),
      });
      setDrafts((d) => d.filter((x) => x.id !== draft.id));
      qc.setQueryData<TaskList>(["tasks", view], (old) =>
        old && view !== "completed"
          ? { ...old, tasks: [...old.tasks, task].sort(compareTasks) }
          : old,
      );
      refresh();
    } catch (err) {
      const error = err instanceof HttpError ? err.display : NETWORK_ERROR;
      setDrafts((d) => d.map((x) => (x.id === draft.id ? { ...x, status: "failed", error } : x)));
      setAnnounce(`Not saved: ${draft.title}`);
    }
  }

  function onAdd(e: FormEvent) {
    e.preventDefault();
    const value = title.trim();
    if (!value) {
      setAddError("Enter a title");
      addRef.current?.focus();
      return;
    }
    if (value.length > TITLE_MAX) {
      setAddError(`Title must be at most ${TITLE_MAX} characters`);
      return;
    }
    setAddError("");
    const draft: Draft = {
      id: `draft-${++draftSeq.current}`,
      title: value,
      dueDate: view === "today" ? today() : null,
      status: "saving",
    };
    setDrafts((d) => [...d, draft]); // optimistic: visible in the same render as the click
    setTitle("");
    addRef.current?.focus();
    void send(draft);
  }

  function retry(draft: Draft) {
    const next: Draft = { ...draft, status: "saving", error: undefined };
    setDrafts((d) => d.map((x) => (x.id === draft.id ? next : x)));
    void send(next);
  }

  // ---- complete / reopen ----------------------------------------------------------------------
  const toggle = useMutation({
    mutationFn: ({ task }: { task: TaskDto }) =>
      api<TaskDto>("POST", `/api/tasks/${task.id}/${task.completed ? "reopen" : "complete"}`),
    onMutate: async ({ task }) => {
      await qc.cancelQueries({ queryKey: ["tasks"] });
      const previous = qc.getQueriesData<TaskList>({ queryKey: ["tasks"] });
      const delta = task.completed ? -1 : 1;
      const inToday = task.dueDate !== null && task.dueDate <= today();
      qc.setQueriesData<TaskList>({ queryKey: ["tasks"] }, (old) =>
        old
          ? {
              ...old,
              tasks: old.tasks.filter((t) => t.id !== task.id),
              counts: {
                all: old.counts.all - delta,
                today: old.counts.today - (inToday ? delta : 0),
                completed: old.counts.completed + delta,
              },
            }
          : old,
      );
      setAnnounce(task.completed ? `Reopened: ${task.title}` : `Completed: ${task.title}`);
      headingRef.current?.focus(); // the row is leaving the list; do not drop focus on <body>
      return { previous };
    },
    onError: (err, _v, ctx) => {
      ctx?.previous.forEach(([key, value]) => qc.setQueryData(key, value));
      setActionError(err instanceof HttpError ? err.display : NETWORK_ERROR);
    },
    onSettled: refresh,
  });

  // ---- panel, delete, undo ----------------------------------------------------------------------
  // Focus returns to the task that was open. The row can be briefly absent while the list
  // refetches (e.g. after Complete then Reopen), so wait for it and only fall back to the add
  // field once the refetch has settled.
  const returnFocusTo = useRef<string | null>(null);
  const settled = !query.isFetching;
  useEffect(() => {
    const id = returnFocusTo.current;
    if (open || !id) return;
    const row = document.querySelector<HTMLElement>(`[data-task-open="${id}"]`);
    if (row) {
      row.focus();
      returnFocusTo.current = null;
    } else if (settled) {
      addRef.current?.focus();
      returnFocusTo.current = null;
    }
  }, [open, settled, data]);

  function closePanel(taskId: string) {
    returnFocusTo.current = taskId;
    setOpen(null);
  }

  function onDeleted(task: TaskDto) {
    setOpen(null);
    setToast({ id: Date.now(), taskId: task.id });
    setAnnounce(`Task deleted. Undo is available for 8 seconds.`);
    refresh();
    requestAnimationFrame(() => addRef.current?.focus());
  }

  async function undo(taskId: string) {
    setToast(null);
    try {
      await api("POST", `/api/tasks/${taskId}/restore`);
      setAnnounce("Task restored");
      refresh();
    } catch (err) {
      setActionError(err instanceof HttpError ? err.display : NETWORK_ERROR);
    }
  }

  async function logout() {
    try {
      await api("POST", "/api/auth/logout");
    } finally {
      window.location.assign("/login");
    }
  }

  const tasks = data?.tasks ?? [];
  const visibleDrafts = view === "completed" ? [] : drafts;

  return (
    <>
      <header className="border-b border-slate-300">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-4 px-4 py-2">
          <p className="text-lg font-bold">Todo Web App</p>
          <nav aria-label="Account" className="flex flex-wrap items-center gap-1">
            <Link href="/settings" className="inline-flex min-h-11 items-center px-3 underline">
              Settings
            </Link>
            {isAdmin && (
              <Link href="/admin" className="inline-flex min-h-11 items-center px-3 underline">
                Admin
              </Link>
            )}
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex min-h-11 items-center px-3 underline"
            >
              Log out
            </button>
          </nav>
        </div>
      </header>

      <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-4 md:flex-row">
        <main className="min-w-0 flex-1">
          <h1 className="sr-only">Tasks</h1>
          <nav aria-label="Task views" className="mb-4 flex flex-wrap gap-2">
            {(Object.keys(VIEW_LABEL) as View[]).map((v) => (
              <Link
                key={v}
                href={`/tasks?view=${v}`}
                aria-current={v === view ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded border px-4 py-2 font-medium ${
                  v === view
                    ? "border-slate-900 bg-slate-900 text-white"
                    : "border-slate-600 text-slate-900 hover:bg-slate-100"
                }`}
              >
                {VIEW_LABEL[v]}
                {v !== "completed" && counts && (
                  <span className="ml-2" data-testid={`count-${v}`}>
                    {counts[v]}
                  </span>
                )}
              </Link>
            ))}
          </nav>

          <form onSubmit={onAdd} noValidate className="mb-4">
            <label htmlFor="new-task" className="block text-sm font-medium">
              Add a task{view === "today" ? " for today" : ""}
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="new-task"
                ref={addRef}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                autoComplete="off"
                aria-invalid={addError ? true : undefined}
                aria-describedby={addError ? "new-task-error" : undefined}
                className="min-h-11 min-w-0 flex-1 rounded border border-slate-500 px-3 py-2"
              />
              <button
                type="submit"
                className="min-h-11 min-w-11 rounded bg-slate-900 px-4 py-2 font-medium text-white"
              >
                Add
              </button>
            </div>
            {addError && (
              <p id="new-task-error" role="alert" className="mt-1 text-sm text-red-800">
                {addError}
              </p>
            )}
          </form>

          {toast && (
            <Toast
              key={toast.id}
              onUndo={() => void undo(toast.taskId)}
              onExpire={() => setToast(null)}
            />
          )}

          <div role="status" aria-live="polite" className="sr-only" data-testid="announcer">
            {announce}
          </div>

          {actionError && (
            <div
              role="alert"
              className="mb-4 flex items-center justify-between gap-2 rounded bg-red-50 p-3 text-red-900"
            >
              <p>{actionError}</p>
              <button type="button" className={btn} onClick={() => setActionError("")}>
                Dismiss
              </button>
            </div>
          )}

          <h2 ref={headingRef} tabIndex={-1} className="mb-2 text-xl font-bold outline-none">
            {VIEW_LABEL[view]} tasks
          </h2>

          {query.isError && !data && (
            <div role="alert" className="rounded bg-red-50 p-4 text-red-900">
              <p>Can&apos;t load your tasks right now. The server may be unreachable.</p>
              <button type="button" className={`${btn} mt-3`} onClick={() => void query.refetch()}>
                Retry
              </button>
            </div>
          )}
          {query.isError && data && (
            <div role="alert" className="mb-2 rounded bg-amber-50 p-3 text-amber-950">
              Couldn&apos;t refresh your tasks.{" "}
              <button
                type="button"
                className="inline-flex min-h-11 items-center underline"
                onClick={() => void query.refetch()}
              >
                Retry
              </button>
            </div>
          )}
          {showSkeleton && (
            <div data-testid="skeleton" aria-busy="true">
              <p className="sr-only">Loading tasks…</p>
              {[0, 1, 2].map((i) => (
                <div key={i} className="skeleton mb-2 h-11 rounded bg-slate-200" aria-hidden />
              ))}
            </div>
          )}

          {data && tasks.length === 0 && visibleDrafts.length === 0 && (
            <p className="text-slate-700" data-testid="empty">
              {EMPTY[view]}
            </p>
          )}

          <ul className="divide-y divide-slate-200" aria-label={`${VIEW_LABEL[view]} tasks`}>
            {visibleDrafts.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2 py-1" data-testid="draft">
                <span className="min-h-11 flex-1 py-2.5">{d.title}</span>
                {d.status === "saving" ? (
                  <span className="text-sm text-slate-700">Saving…</span>
                ) : (
                  <span role="alert" className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-red-800">Not saved{d.error ? `: ${d.error}` : ""}</span>
                    <button type="button" className={btn} onClick={() => retry(d)}>
                      Retry
                    </button>
                    <button
                      type="button"
                      className={btn}
                      onClick={() => setDrafts((all) => all.filter((x) => x.id !== d.id))}
                    >
                      Discard
                    </button>
                  </span>
                )}
              </li>
            ))}
            {tasks.map((t) => (
              <li key={t.id} className="flex items-start gap-1 py-1" data-testid="task">
                <label className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
                  <input
                    type="checkbox"
                    checked={t.completed}
                    onChange={() => toggle.mutate({ task: t })}
                    aria-label={`${t.completed ? "Reopen" : "Complete"}: ${t.title}`}
                    className="h-5 w-5"
                  />
                </label>
                <button
                  type="button"
                  data-task-open={t.id}
                  onClick={() => setOpen(t)}
                  className="min-h-11 min-w-0 flex-1 px-1 py-2 text-left"
                >
                  <span
                    className={`break-words ${t.completed ? "text-slate-700 line-through" : ""}`}
                  >
                    {t.title}
                  </span>
                  {formatDue(t) && (
                    <span
                      className={`block text-sm ${t.overdue ? "font-medium text-red-800" : "text-slate-700"}`}
                    >
                      {t.overdue ? "Overdue: " : "Due "}
                      {formatDue(t)}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </main>

        {open && (
          <DetailPanel
            key={open.id}
            initial={open}
            onClose={() => closePanel(open.id)}
            onChanged={refresh}
            onDeleted={onDeleted}
          />
        )}
      </div>
    </>
  );
}

/** "Task deleted – Undo" for 8 s. The timer pauses while the pointer or keyboard focus is on it. */
function Toast({ onUndo, onExpire }: { onUndo: () => void; onExpire: () => void }) {
  const [paused, setPaused] = useState(false);
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    if (paused) return;
    const t = setTimeout(() => expire.current(), UNDO_MS);
    return () => clearTimeout(t);
  }, [paused]);
  return (
    <div
      role="group"
      aria-label="Notification"
      data-testid="toast"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      className="fixed bottom-16 left-1/2 z-50 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 items-center justify-between gap-3 rounded bg-slate-900 p-2 pl-4 text-white shadow-lg"
    >
      <span>Task deleted</span>
      <button
        type="button"
        onClick={onUndo}
        className="min-h-11 min-w-11 rounded border border-white px-4 py-2 font-medium hover:bg-slate-700"
      >
        Undo
      </button>
    </div>
  );
}
