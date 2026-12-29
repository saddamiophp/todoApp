import { getDb, getSql } from "@/db";
import { absoluteUrl, getConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { createEmailSender, createNotifier } from "@/modules/notifications";
import { runCleanup } from "./cleanup";
import { runJob } from "./jobs";
import { processDueReminders, reminderLagSeconds } from "./reminders";

/** Background worker entry point (same image, `node worker.js`). SRD §5.1 worker design. */
const REMINDER_EVERY_MS = 30_000;
const CLEANUP_EVERY_MS = 3_600_000;

const cfg = getConfig();
const db = getDb();
const notifier = createNotifier({ db, sender: createEmailSender(cfg), url: absoluteUrl });

/**
 * Heartbeat/lag metric (REQ-030) as a CloudWatch Embedded Metric Format log line: `ReminderLagSeconds`
 * is how overdue the oldest unsent reminder is. The line itself is the heartbeat: alarm on
 * ReminderLagSeconds > 300, or on missing data for `WorkerHeartbeat`.
 */
function emitHeartbeat(lagSeconds: number) {
  process.stdout.write(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [
          {
            // Per-environment namespace (set by the CDK stack) so staging and production never mix.
            Namespace: process.env.METRICS_NAMESPACE ?? "TodoApp/Worker",
            Dimensions: [[]],
            Metrics: [
              { Name: "WorkerHeartbeat", Unit: "Count" },
              { Name: "ReminderLagSeconds", Unit: "Seconds" },
            ],
          },
        ],
      },
      WorkerHeartbeat: 1,
      ReminderLagSeconds: lagSeconds,
      msg: "worker heartbeat",
    }) + "\n",
  );
}

let remindersRunning = false;
async function reminderTick() {
  if (remindersRunning) return;
  remindersRunning = true;
  try {
    await runJob("reminders", () => processDueReminders(db, notifier));
    const lag = await reminderLagSeconds(db).catch(() => -1);
    if (lag >= 0) emitHeartbeat(lag);
  } finally {
    remindersRunning = false;
  }
}

let cleanupRunning = false;
async function cleanupTick() {
  if (cleanupRunning) return;
  cleanupRunning = true;
  try {
    await runJob("cleanup", () => runCleanup(db));
  } finally {
    cleanupRunning = false;
  }
}

logger.info("worker started");
void cleanupTick();
void reminderTick();
const timers = [
  setInterval(() => void reminderTick(), REMINDER_EVERY_MS),
  setInterval(() => void cleanupTick(), CLEANUP_EVERY_MS),
];

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    timers.forEach(clearInterval);
    logger.info("worker stopping");
    void getSql()
      .end({ timeout: 5 })
      .finally(() => process.exit(0));
  });
}
