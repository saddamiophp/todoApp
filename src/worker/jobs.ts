import { logger } from "@/lib/logger";

/** Runs a named job, logging its outcome and duration as structured fields (REQ-030). */
export async function runJob<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  const started = Date.now();
  try {
    const result = await fn();
    logger.info({ job: name, durationMs: Date.now() - started, result }, "job finished");
    return result;
  } catch (err) {
    logger.error(
      { job: name, durationMs: Date.now() - started, err: (err as Error).message },
      "job failed",
    );
    return undefined;
  }
}
