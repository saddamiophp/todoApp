import { logger } from "@/lib/logger";

/** Background worker entry point (reminders, email sending, cleanup). Jobs are added by later tasks. */
const tickMs = 60_000;

async function tick() {
  logger.debug("worker tick");
}

logger.info("worker started");
const timer = setInterval(() => void tick().catch((e) => logger.error(e, "tick failed")), tickMs);
for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    clearInterval(timer);
    logger.info("worker stopping");
    process.exit(0);
  });
}
