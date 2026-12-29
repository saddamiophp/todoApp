"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type U = { id: string; email: string; status: "active" | "disabled"; role: "user" | "admin" };

type ApiData = { error?: string; code?: string; fieldErrors?: Record<string, string[]> };

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as ApiData;
  return { res, data };
}

const btn = "min-h-11 rounded border px-4 disabled:opacity-50";

export function UserActions({ user, isSelf }: { user: U; isSelf: boolean }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmEmail, setConfirmEmail] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  /** Sends the action; on "step_up_required" re-checks the password (SEC-005) and retries once. */
  async function run(method: string, path: string, body?: unknown, after?: () => void) {
    setBusy(true);
    setMsg("");
    try {
      let r = await call(method, path, body);
      if (r.res.status === 403 && r.data.code === "step_up_required") {
        if (!password) {
          setMsg("Enter your own password above to confirm this action.");
          return;
        }
        const s = await call("POST", "/api/admin/step-up", { password });
        if (!s.res.ok) {
          setMsg(s.data.fieldErrors?.password?.[0] ?? s.data.error ?? "Could not confirm password");
          return;
        }
        r = await call(method, path, body);
      }
      if (!r.res.ok) {
        setMsg(r.data.fieldErrors?.confirmEmail?.[0] ?? r.data.error ?? "Action failed");
        return;
      }
      setMsg("Done.");
      setPassword("");
      if (after) after();
      else router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const base = `/api/admin/users/${user.id}`;
  const emailMatches = confirmEmail.trim().toLowerCase() === user.email.toLowerCase();
  return (
    <section aria-labelledby="actions">
      <h2 id="actions" className="mb-2 text-lg font-semibold">
        Actions
      </h2>
      {isSelf && (
        <p className="mb-2 text-sm text-slate-700">
          This is your own account: you cannot disable it, delete it or change its role.
        </p>
      )}
      <label className="mb-4 flex max-w-sm flex-col text-sm">
        Your password (needed to confirm admin actions)
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="min-h-11 rounded border px-2"
        />
      </label>
      <div className="mb-4 flex flex-wrap gap-3">
        {user.status === "active" ? (
          <button
            className={btn}
            disabled={busy || isSelf}
            onClick={() => void run("POST", `${base}/disable`)}
          >
            Disable account
          </button>
        ) : (
          <button
            className={btn}
            disabled={busy}
            onClick={() => void run("POST", `${base}/enable`)}
          >
            Enable account
          </button>
        )}
        <button
          className={btn}
          disabled={busy || isSelf}
          onClick={() =>
            void run("PUT", `${base}/role`, { role: user.role === "admin" ? "user" : "admin" })
          }
        >
          {user.role === "admin" ? "Remove admin" : "Make admin"}
        </button>
      </div>
      <div className="max-w-sm rounded border border-red-700 p-3">
        <h3 className="font-semibold text-red-900">Delete account</h3>
        <p className="mb-2 text-sm">
          Removes the account, sessions, tokens and tasks permanently. Type{" "}
          <strong>{user.email}</strong> to confirm.
        </p>
        <label className="flex flex-col text-sm">
          Confirm email
          <input
            value={confirmEmail}
            onChange={(e) => setConfirmEmail(e.target.value)}
            className="min-h-11 rounded border px-2"
          />
        </label>
        <button
          className={`${btn} mt-2 border-red-700 text-red-900`}
          disabled={busy || isSelf || !emailMatches}
          onClick={() =>
            void run("DELETE", base, { confirmEmail }, () => router.push("/admin/users"))
          }
        >
          Delete permanently
        </button>
      </div>
      <p role="status" className="mt-3 text-sm">
        {msg}
      </p>
    </section>
  );
}
