"use client";

import Link from "next/link";
import { useState } from "react";
import { Field, FormShell, passwordLengthProblem, postJson, useSubmit } from "./shared";

function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

export function SignUpForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const s = useSubmit();
  return (
    <FormShell
      title="Create your account"
      submitLabel="Sign up"
      pending={s.pending}
      error={s.error}
      onSubmit={(e) => {
        e.preventDefault();
        void s.run(
          async () =>
            passwordLengthProblem(password) ??
            postJson("/api/auth/signup", { email, password, timezone: browserTimeZone() }),
          () => window.location.assign(`/check-email?email=${encodeURIComponent(email)}`),
        );
      }}
      footer={
        <>
          <p>
            Already have an account?{" "}
            <Link href="/login" className="underline">
              Log in
            </Link>
          </p>
          <p className="mt-2">
            By signing up you agree to the{" "}
            <Link href="/terms" className="underline">
              Terms
            </Link>{" "}
            and{" "}
            <Link href="/privacy" className="underline">
              Privacy Policy
            </Link>
            .
          </p>
        </>
      }
    >
      <Field
        id="email"
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        errors={s.fieldErrors.email}
      />
      <Field
        id="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        errors={s.fieldErrors.password}
        hint="8 to 128 characters."
      />
    </FormShell>
  );
}

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const s = useSubmit();
  return (
    <FormShell
      title="Log in"
      submitLabel="Log in"
      pending={s.pending}
      error={s.error}
      onSubmit={(e) => {
        e.preventDefault();
        void s.run(
          async () => {
            const r = await postJson("/api/auth/login", { email, password });
            if (r.ok) {
              // Verified users go to their tasks; unverified ones are asked to verify first.
              const me = await fetch("/api/auth/me").then(
                (x) => x.json() as Promise<{ emailVerified?: boolean }>,
              );
              window.location.assign(
                me.emailVerified ? "/tasks" : `/check-email?email=${encodeURIComponent(email)}`,
              );
            }
            return r;
          },
          () => undefined,
        );
      }}
      footer={
        <>
          <p>
            <Link href="/forgot-password" className="underline">
              Forgot your password?
            </Link>
          </p>
          <p className="mt-2">
            No account?{" "}
            <Link href="/signup" className="underline">
              Sign up
            </Link>
          </p>
        </>
      }
    >
      <Field
        id="email"
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        errors={s.fieldErrors.email}
      />
      <Field
        id="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        errors={s.fieldErrors.password}
      />
    </FormShell>
  );
}

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const s = useSubmit();
  if (sent) {
    return (
      <main className="mx-auto max-w-md p-8">
        <h1 className="mb-4 text-2xl font-bold">Check your email</h1>
        <p role="status">
          If an account exists for that address, we sent a link to reset your password. It expires
          in 1 hour.
        </p>
        <p className="mt-6 text-sm">
          <Link href="/login" className="underline">
            Back to log in
          </Link>
        </p>
      </main>
    );
  }
  return (
    <FormShell
      title="Reset your password"
      submitLabel="Send reset link"
      pending={s.pending}
      error={s.error}
      onSubmit={(e) => {
        e.preventDefault();
        void s.run(
          () => postJson("/api/auth/forgot-password", { email }),
          () => setSent(true),
        );
      }}
      footer={
        <Link href="/login" className="underline">
          Back to log in
        </Link>
      }
    >
      <Field
        id="email"
        label="Email"
        type="email"
        autoComplete="email"
        value={email}
        onChange={setEmail}
        errors={s.fieldErrors.email}
      />
    </FormShell>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const s = useSubmit();
  return (
    <FormShell
      title="Choose a new password"
      submitLabel="Reset password"
      pending={s.pending}
      error={s.error}
      onSubmit={(e) => {
        e.preventDefault();
        void s.run(
          async () =>
            passwordLengthProblem(password) ??
            postJson("/api/auth/reset-password", { token, password }),
          () => window.location.assign("/tasks"),
        );
      }}
      footer={
        <Link href="/forgot-password" className="underline">
          Request a new link
        </Link>
      }
    >
      <Field
        id="password"
        label="New password"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={setPassword}
        errors={s.fieldErrors.password}
        hint="8 to 128 characters. All other sessions will be signed out."
      />
    </FormShell>
  );
}

export function CheckEmail({ email }: { email: string }) {
  const [status, setStatus] = useState<string>();
  const [pending, setPending] = useState(false);
  async function resend() {
    setPending(true);
    const r = await postJson("/api/auth/resend-verification", { email });
    setPending(false);
    setStatus(
      r.ok
        ? "If your account still needs verifying, we sent a new link."
        : r.status === 429
          ? "Too many resend requests. Please try again in an hour."
          : (r.error ?? "Something went wrong."),
    );
  }
  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="mb-4 text-2xl font-bold">Check your email</h1>
      <p>
        We sent a verification link to {email ? <strong>{email}</strong> : "your email address"}. It
        expires in 24 hours. Opening it verifies your address and signs you in.
      </p>
      {email && (
        <button
          type="button"
          onClick={resend}
          disabled={pending}
          className="mt-6 rounded border border-slate-900 px-4 py-2 disabled:opacity-60"
        >
          Resend verification email
        </button>
      )}
      <p role="status" className="mt-4">
        {status}
      </p>
      <p className="mt-6 text-sm">
        <Link href="/login" className="underline">
          Back to log in
        </Link>
      </p>
    </main>
  );
}
