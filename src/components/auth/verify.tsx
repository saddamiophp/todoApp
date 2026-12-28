"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { postJson } from "./shared";

export function VerifyEmailClient({ token }: { token: string }) {
  const [state, setState] = useState<"working" | "failed">("working");
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void postJson("/api/auth/verify-email", { token }).then((r) => {
      if (r.ok) window.location.assign("/tasks");
      else setState("failed");
    });
  }, [token]);
  return (
    <main className="mx-auto max-w-md p-8">
      <h1 className="mb-4 text-2xl font-bold">Verify your email</h1>
      {state === "working" ? (
        <p role="status">Verifying your email…</p>
      ) : (
        <div role="alert">
          <p>This verification link is invalid, expired or already used.</p>
          <p className="mt-4">
            <Link href="/login" className="underline">
              Log in
            </Link>{" "}
            to request a new link, or{" "}
            <Link href="/signup" className="underline">
              sign up again
            </Link>
            .
          </p>
        </div>
      )}
    </main>
  );
}
