"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, HttpError, type TaskDto } from "./api";

const DESKTOP = "(min-width: 768px)";

function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(DESKTOP);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

type Status = "idle" | "saving" | "saved" | "error";
const AUTOSAVE_PAUSE_MS = 700;

const inputClass = "mt-1 block min-h-11 w-full rounded border border-slate-500 px-3 py-2";
const buttonClass =
  "min-h-11 min-w-11 rounded border border-slate-600 px-4 py-2 font-medium text-slate-900 hover:bg-slate-100";

/**
 * Task detail: a side panel at >= 768 px, a full-screen sheet below. Edits autosave on blur and
 * after a short pause. All API calls for the open task happen here; the parent is told what changed.
 */
export function DetailPanel({
  initial,
  onClose,
  onChanged,
  onDeleted,
}: {
  initial: TaskDto;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: (task: TaskDto) => void;
}) {
  const desktop = useIsDesktop();
  const [task, setTask] = useState(initial); // last state confirmed by the server
  const [title, setTitle] = useState(initial.title);
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [dueDate, setDueDate] = useState(initial.dueDate ?? "");
  const [dueTime, setDueTime] = useState(initial.dueTime ?? "");
  const [reminder, setReminder] = useState(initial.reminderEnabled);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const panelRef = useRef<HTMLElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inFlight = useRef(false);
  const again = useRef(false);
  // Latest values for the async save loop (state captured in closures would be stale).
  const form = useRef({ title, notes, dueDate, dueTime, reminder });
  const server = useRef(task);
  useEffect(() => {
    form.current = { title, notes, dueDate, dueTime, reminder };
    server.current = task;
  });

  useEffect(() => {
    titleRef.current?.focus();
    return () => clearTimeout(timer.current);
  }, []);

  function schedule() {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(false), AUTOSAVE_PAUSE_MS);
  }

  async function save(fromBlur: boolean): Promise<void> {
    clearTimeout(timer.current);
    if (inFlight.current) {
      again.current = true;
      return;
    }
    const f = form.current;
    const s = server.current;
    const patch: Record<string, unknown> = {};
    const t = f.title.trim();
    if (t === "") {
      if (fromBlur) {
        setTitle(s.title);
        setMessage("A task needs a title, so the previous title was restored.");
      }
    } else if (t !== s.title) {
      patch.title = t;
    }
    if (f.notes !== (s.notes ?? "")) patch.notes = f.notes;
    if ((f.dueDate || null) !== s.dueDate) patch.dueDate = f.dueDate || null;
    if ((f.dueDate ? f.dueTime || null : null) !== s.dueTime) {
      patch.dueTime = f.dueDate ? f.dueTime || null : null;
    }
    if (f.reminder !== s.reminderEnabled) patch.reminderEnabled = f.reminder;
    if (Object.keys(patch).length === 0) return;

    inFlight.current = true;
    setStatus("saving");
    try {
      const updated = await api<TaskDto>("PATCH", `/api/tasks/${s.id}`, patch);
      server.current = updated;
      setTask(updated);
      setStatus("saved");
      if (t !== "" || patch.title === undefined) setMessage("");
      onChanged();
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof HttpError ? err.display : "Could not save.");
    } finally {
      inFlight.current = false;
    }
    if (again.current) {
      again.current = false;
      await save(false);
    }
  }

  async function toggleComplete() {
    clearTimeout(timer.current);
    setBusy(true);
    await save(false);
    try {
      const updated = await api<TaskDto>(
        "POST",
        `/api/tasks/${task.id}/${task.completed ? "reopen" : "complete"}`,
      );
      server.current = updated;
      setTask(updated);
      setStatus("idle");
      setMessage("");
      onChanged();
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof HttpError ? err.display : "Could not update the task.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    clearTimeout(timer.current);
    setBusy(true);
    try {
      await api("DELETE", `/api/tasks/${task.id}`);
      onDeleted(task);
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof HttpError ? err.display : "Could not delete the task.");
      setBusy(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      void save(false).then(onClose);
      return;
    }
    if (e.key === "Tab" && !desktop && panelRef.current) {
      // The sheet is modal on phones: keep Tab inside it.
      const items = [
        ...panelRef.current.querySelectorAll<HTMLElement>(
          "button:not([disabled]), input:not([disabled]), textarea:not([disabled])",
        ),
      ];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  const statusText =
    status === "saving"
      ? "Saving…"
      : status === "saved"
        ? "Saved"
        : status === "error"
          ? "Not saved"
          : "";

  return (
    <section
      ref={panelRef}
      role="dialog"
      aria-modal={desktop ? undefined : true}
      aria-labelledby="detail-heading"
      onKeyDown={onKeyDown}
      className="fixed inset-0 z-40 overflow-y-auto bg-white p-4 md:static md:z-auto md:w-96 md:shrink-0 md:self-start md:rounded md:border md:border-slate-400"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="detail-heading" className="text-lg font-bold">
          Task details
        </h2>
        <button
          type="button"
          onClick={() => void save(false).then(onClose)}
          className={buttonClass}
        >
          Close
        </button>
      </div>

      <div className="mt-4">
        <label htmlFor="detail-title" className="block text-sm font-medium">
          Title
        </label>
        <input
          id="detail-title"
          ref={titleRef}
          value={title}
          maxLength={500}
          onChange={(e) => {
            setTitle(e.target.value);
            schedule();
          }}
          onBlur={() => void save(true)}
          className={inputClass}
        />
      </div>

      <div className="mt-4">
        <label htmlFor="detail-notes" className="block text-sm font-medium">
          Notes
        </label>
        <textarea
          id="detail-notes"
          value={notes}
          rows={5}
          maxLength={10000}
          onChange={(e) => {
            setNotes(e.target.value);
            schedule();
          }}
          onBlur={() => void save(true)}
          className={`${inputClass} whitespace-pre-wrap`}
        />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="detail-date" className="block text-sm font-medium">
            Due date
          </label>
          <input
            id="detail-date"
            type="date"
            value={dueDate}
            onChange={(e) => {
              setDueDate(e.target.value);
              if (!e.target.value) setDueTime("");
              schedule();
            }}
            onBlur={() => void save(true)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="detail-time" className="block text-sm font-medium">
            Due time
          </label>
          <input
            id="detail-time"
            type="time"
            value={dueTime}
            disabled={!dueDate}
            onChange={(e) => {
              setDueTime(e.target.value);
              schedule();
            }}
            onBlur={() => void save(true)}
            className={`${inputClass} disabled:bg-slate-100 disabled:text-slate-600`}
          />
        </div>
      </div>
      {dueDate && (
        <button
          type="button"
          onClick={() => {
            setDueDate("");
            setDueTime("");
            schedule();
          }}
          className="mt-2 min-h-11 px-1 text-sm underline"
        >
          Clear due date
        </button>
      )}

      <label className="mt-2 flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={reminder}
          onChange={(e) => {
            setReminder(e.target.checked);
            schedule();
          }}
          className="h-5 w-5"
        />
        Email me a reminder when this is due
      </label>

      <div className="mt-2 min-h-6 text-sm" data-testid="detail-status">
        <p role="status">{statusText}</p>
        {message && (
          <p role="alert" className="text-red-800">
            {message}
          </p>
        )}
        {status === "error" && (
          <button
            type="button"
            onClick={() => void save(false)}
            className="mt-1 min-h-11 px-1 underline"
          >
            Retry
          </button>
        )}
      </div>

      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => void toggleComplete()}
          className="min-h-11 min-w-11 rounded bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-60"
        >
          {task.completed ? "Reopen" : "Complete"}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void remove()}
          className="min-h-11 min-w-11 rounded border border-red-800 px-4 py-2 font-medium text-red-800 hover:bg-red-50 disabled:opacity-60"
        >
          Delete
        </button>
      </div>
    </section>
  );
}
