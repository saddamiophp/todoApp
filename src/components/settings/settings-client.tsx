"use client";

import { useMemo, useState, useSyncExternalStore, type FormEvent } from "react";
import { Field, useSubmit, type ApiResult } from "@/components/auth/shared";

type Profile = { email: string; timeZone: string; remindersEnabled: boolean };

async function request(method: string, url: string, body: unknown): Promise<ApiResult> {
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Partial<ApiResult>;
    return { ok: res.ok, status: res.status, error: data.error, fieldErrors: data.fieldErrors };
  } catch {
    return { ok: false, status: 0, error: "Network error. Check your connection and try again." };
  }
}

const DISMISS_KEY = "tz-banner-dismissed";
const DISMISS_EVENT = "tz-banner-dismissed-change";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(DISMISS_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(DISMISS_EVENT, onChange);
  };
}

function allTimeZones(current: string): string[] {
  let zones: string[] = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch {
    /* older runtimes: fall back to the current zone only */
  }
  const set = new Set(zones);
  set.add("UTC");
  set.add(current);
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function SettingsClient({ initial }: { initial: Profile }) {
  const [profile, setProfile] = useState(initial);
  const [status, setStatus] = useState("");
  const [saveError, setSaveError] = useState("");
  const [query, setQuery] = useState("");
  // Browser-only values: null on the server, so the banner never causes a hydration mismatch.
  const browserZone = useSyncExternalStore(
    subscribe,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => null,
  );
  const dismissedZone = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(DISMISS_KEY),
    () => null,
  );
  const dismissed = dismissedZone === browserZone;

  const zones = useMemo(() => allTimeZones(profile.timeZone), [profile.timeZone]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, "_");
    const list = q ? zones.filter((z) => z.toLowerCase().includes(q)) : zones;
    // Keep the selected zone in the list so the select always reflects the saved value.
    return list.includes(profile.timeZone) ? list : [profile.timeZone, ...list];
  }, [zones, query, profile.timeZone]);

  async function save(patch: Partial<Omit<Profile, "email">>) {
    setSaveError("");
    setStatus("Saving…");
    const r = await request("PATCH", "/api/me", patch);
    if (r.ok) {
      setProfile((p) => ({ ...p, ...patch }));
      setStatus("Saved");
    } else {
      setStatus("");
      setSaveError(r.fieldErrors?.timeZone?.join(" ") ?? r.error ?? "Could not save.");
    }
    return r.ok;
  }

  const showBanner = browserZone !== null && !dismissed && browserZone !== profile.timeZone;

  return (
    <div>
      {showBanner && (
        <section
          aria-label="Time zone suggestion"
          className="mb-6 rounded border border-blue-700 bg-blue-50 p-4"
        >
          <p>
            Your browser is set to <strong>{browserZone}</strong>, but your account uses{" "}
            <strong>{profile.timeZone}</strong>.
          </p>
          <div className="mt-3 flex gap-3">
            <button
              type="button"
              className="rounded bg-slate-900 px-3 py-1.5 text-white"
              onClick={() => void save({ timeZone: browserZone })}
            >
              Update to {browserZone}
            </button>
            <button
              type="button"
              className="rounded border border-slate-500 px-3 py-1.5"
              onClick={() => {
                localStorage.setItem(DISMISS_KEY, browserZone);
                window.dispatchEvent(new Event(DISMISS_EVENT));
              }}
            >
              Dismiss
            </button>
          </div>
        </section>
      )}

      <p role="status" aria-live="polite" className="mb-4 min-h-6 text-sm text-slate-700">
        {status}
      </p>
      {saveError && (
        <p role="alert" className="mb-4 rounded bg-red-50 p-3 text-red-800">
          {saveError}
        </p>
      )}

      <section aria-labelledby="account-h" className="mb-8">
        <h2 id="account-h" className="mb-2 text-lg font-semibold">
          Account
        </h2>
        <p className="text-sm font-medium">Email</p>
        <p data-testid="settings-email">{profile.email}</p>
      </section>

      <section aria-labelledby="tz-h" className="mb-8">
        <h2 id="tz-h" className="mb-2 text-lg font-semibold">
          Time zone
        </h2>
        <label htmlFor="tz-search" className="block text-sm font-medium">
          Search time zones
        </label>
        <input
          id="tz-search"
          type="search"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-describedby="tz-count"
          className="mt-1 block w-full rounded border border-slate-500 px-3 py-2"
        />
        <p id="tz-count" className="mt-1 text-sm text-slate-700" aria-live="polite">
          {filtered.length} {filtered.length === 1 ? "time zone" : "time zones"} shown
        </p>
        <label htmlFor="tz-select" className="mt-3 block text-sm font-medium">
          Time zone
        </label>
        <select
          id="tz-select"
          value={profile.timeZone}
          onChange={(e) => void save({ timeZone: e.target.value })}
          className="mt-1 block w-full rounded border border-slate-500 px-3 py-2"
        >
          {filtered.map((z) => (
            <option key={z} value={z}>
              {z}
            </option>
          ))}
        </select>
        <p className="mt-1 text-sm text-slate-700">
          Due dates, Today and overdue, and reminder times use this zone.
        </p>
      </section>

      <section aria-labelledby="rem-h" className="mb-8">
        <h2 id="rem-h" className="mb-2 text-lg font-semibold">
          Reminders
        </h2>
        <label className="flex items-center gap-3">
          <input
            type="checkbox"
            checked={profile.remindersEnabled}
            onChange={(e) => void save({ remindersEnabled: e.target.checked })}
            className="h-5 w-5"
          />
          <span>Send me reminder emails when tasks are due</span>
        </label>
      </section>

      <PasswordForm />
    </div>
  );
}

function PasswordForm() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [done, setDone] = useState(false);
  const { pending, error, fieldErrors, run } = useSubmit();

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    setDone(false);
    void run(
      () => request("POST", "/api/me/password", { currentPassword: current, newPassword: next }),
      () => {
        setCurrent("");
        setNext("");
        setDone(true);
      },
    );
  }

  return (
    <section aria-labelledby="pw-h">
      <h2 id="pw-h" className="mb-2 text-lg font-semibold">
        Change password
      </h2>
      <form onSubmit={onSubmit} noValidate>
        <div role="alert" aria-live="assertive">
          {error && <p className="mb-4 rounded bg-red-50 p-3 text-red-800">{error}</p>}
        </div>
        <div role="status" aria-live="polite">
          {done && (
            <p className="mb-4 rounded bg-green-50 p-3 text-green-900">
              Password changed. You were signed out on all other devices.
            </p>
          )}
        </div>
        <Field
          id="currentPassword"
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={setCurrent}
          errors={fieldErrors.currentPassword}
        />
        <Field
          id="newPassword"
          label="New password"
          type="password"
          autoComplete="new-password"
          value={next}
          onChange={setNext}
          errors={fieldErrors.newPassword}
          hint="8–128 characters."
        />
        <button
          type="submit"
          disabled={pending}
          className="rounded bg-slate-900 px-4 py-2 font-medium text-white disabled:opacity-60"
        >
          {pending ? "Please wait…" : "Change password"}
        </button>
      </form>
    </section>
  );
}
