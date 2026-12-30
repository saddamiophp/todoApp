import { test as base, expect } from "@playwright/test";
import postgres from "postgres";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://todo:todo@localhost:5442/todo";

/**
 * Every e2e test signs up / logs in from the same loopback address, which would trip the real
 * per-IP limits (REQ-060: 10 sign-ups per hour, 10 logins per 15 minutes). Rate limiting itself is
 * verified by the integration suite, so the e2e suite starts each test with empty counters. This
 * touches only the test database; the application code is unchanged.
 */
export async function resetRateLimits() {
  const sql = postgres(DATABASE_URL, { max: 1 });
  try {
    await sql`delete from rate_limits`;
  } finally {
    await sql.end();
  }
}

export const test = base.extend<{ freshRateLimits: void }>({
  freshRateLimits: [
    async ({}, use) => {
      await resetRateLimits();
      await use();
    },
    { auto: true },
  ],
});

export { expect };
