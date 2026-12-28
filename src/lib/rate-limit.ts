import { sql } from "drizzle-orm";
import { getDb } from "@/db";
import { rateLimits } from "@/db/schema";

export type RateLimitResult = { allowed: boolean; retryAfterSeconds: number };

/**
 * Fixed-window counter in the `rate_limits` table. The attempt is always counted, so repeated
 * blocked requests cannot be used to probe. Keys must be built from trusted values only
 * (e.g. `login:email:<lowercased>`, `login:ip:<getClientIp()>`).
 */
export async function consumeRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  now = new Date(),
): Promise<RateLimitResult> {
  const windowMs = windowSeconds * 1000;
  const start = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
  const [row] = await getDb()
    .insert(rateLimits)
    .values({ key, windowStart: start, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((start.getTime() + windowMs - now.getTime()) / 1000),
  );
  return { allowed: (row?.count ?? 1) <= limit, retryAfterSeconds };
}

export const LIMITS = {
  loginEmail: { limit: 10, window: 15 * 60 },
  loginIp: { limit: 10, window: 15 * 60 },
  signupIp: { limit: 10, window: 60 * 60 },
  resetEmail: { limit: 5, window: 60 * 60 },
  resetIp: { limit: 5, window: 60 * 60 },
  resendEmail: { limit: 3, window: 60 * 60 },
  apiUser: { limit: 300, window: 60 },
} as const;

