import { getDb } from "@/db";
import { events } from "@/db/schema";
import { logger } from "./logger";

/** Minimal product-event tracker (events table). Never throws; never put secrets in payloads. */
export async function track(
  type: string,
  userId: string | null,
  payload: Record<string, unknown> = {},
): Promise<void> {
  try {
    await getDb().insert(events).values({ type, userId, payload });
  } catch (err) {
    logger.warn({ err: (err as Error).message, type }, "failed to record event");
  }
}
