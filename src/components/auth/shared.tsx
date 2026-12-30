"use client";

import { useState, type FormEvent, type ReactNode } from "react";

export type ApiResult = {
  ok: boolean;
  status: number;
  error?: string;
  fieldErrors?: Record<string, string[]>;
};

export async function postJson(url: string, body: unknown): Promise<ApiResult> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<ApiResult>;
    return { ok: res.ok, status: res.status, error: data.error, fieldErrors: data.fieldErrors };
  } catch {
    return { ok: false, status: 0, error: "Network error. Check your connection and try again." };
  }
}

/** Client-side mirror of the API's password rule (REQ-037): no request is sent when it fails. */
export function passwordLengthProblem(password: string): ApiResult | undefined {
  if (password.length >= 8 && password.length <= 128) return undefined;
  return {
    ok: false,
    status: 400,
    fieldErrors: { password: ["Use between 8 and 128 characters."] },
  };
}

export function Field(props: {
  id: string;
  label: string;
  type?: string;
  autoComplete?: string;
  value: string;
  onChange: (v: string) => void;
  errors?: string[];
  hint?: string;
}) {
  const errId = `${props.id}-error`;
  return (
    <div className="mb-4">
      <label htmlFor={props.id} className="block text-sm font-medium">
        {props.label}
      </label>
      <input
        id={props.id}
        name={props.id}
        type={props.type ?? "text"}
        autoComplete={props.autoComplete}
        required
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        aria-invalid={props.errors?.length ? true : undefined}
        aria-describedby={props.errors?.length ? errId : undefined}
        className="mt-1 block w-full rounded border border-slate-500 px-3 py-2"
      />
      {props.hint && <p className="mt-1 text-sm text-slate-700">{props.hint}</p>}
      {props.errors?.length ? (
        <p id={errId} className="mt-1 text-sm text-red-700">
          {props.errors.join(" ")}
        </p>
      ) : null}
    </div>
  );
}

/** Shared shell: heading, live error region, submit button with pending state. */
export function FormShell(props: {
  title: string;
  submitLabel: string;
  pending: boolean;
  error?: string;
  onSubmit: (e: FormEvent) => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="mb-6 text-2xl font-bold">{props.title}</h1>
      <form onSubmit={props.onSubmit} noValidate>
        <div role="alert" aria-live="assertive">
          {props.error && <p className="mb-4 rounded bg-red-50 p-3 text-red-800">{props.error}</p>}
        </div>
        {props.children}
        <button
          type="submit"
          disabled={props.pending}
          className="w-full rounded bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-60"
        >
          {props.pending ? "Please wait…" : props.submitLabel}
        </button>
      </form>
      {props.footer && <div className="mt-6 text-sm">{props.footer}</div>}
    </main>
  );
}

export function useSubmit() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  async function run(fn: () => Promise<ApiResult>, onOk: () => void) {
    setPending(true);
    setError(undefined);
    setFieldErrors({});
    const r = await fn();
    setPending(false);
    if (r.ok) return onOk();
    setFieldErrors(r.fieldErrors ?? {});
    setError(r.fieldErrors ? "Please fix the highlighted fields." : r.error);
  }
  return { pending, error, fieldErrors, run };
}
