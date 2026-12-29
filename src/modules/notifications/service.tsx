import { eq } from "drizzle-orm";
import {
  AdminAlertEmail,
  RegisterAttemptEmail,
  ReminderEmail,
  ResetPasswordEmail,
  VerifyEmail,
  type ReminderTask,
} from "@/emails/templates";
import { DEFAULT_PRODUCT_NAME } from "@/emails/layout";
import type { Db } from "@/db";
import { users } from "@/db/schema";
import { logger } from "@/lib/logger";
import { renderEmail } from "./render";
import type { EmailSender } from "./sender";

/** Link paths; every absolute URL is built from APP_BASE_URL via `url` (SEC-003). */
export const paths = {
  verify: (token: string) => `/verify-email?token=${encodeURIComponent(token)}`,
  reset: (token: string) => `/reset-password?token=${encodeURIComponent(token)}`,
  login: "/login",
  forgot: "/forgot-password",
  tasks: "/tasks",
  reminderSettings: "/settings/reminders",
};

export type NotifierDeps = {
  db: Db;
  sender: EmailSender;
  url: (path: string) => string;
  productName?: string;
};

export type SendResult = "sent" | "suppressed";

export function createNotifier(deps: NotifierDeps) {
  const productName = deps.productName ?? process.env.PRODUCT_NAME ?? DEFAULT_PRODUCT_NAME;

  async function isSuppressed(email: string): Promise<boolean> {
    const [row] = await deps.db
      .select({ at: users.emailSuppressedAt })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return row?.at != null;
  }

  async function deliver(
    to: string,
    subject: string,
    element: Parameters<typeof renderEmail>[0],
  ): Promise<SendResult> {
    if (await isSuppressed(to)) {
      logger.info("email skipped: address suppressed");
      return "suppressed";
    }
    const { html, text } = await renderEmail(element);
    await deps.sender.send({ to, subject, html, text });
    return "sent";
  }

  return {
    isSuppressed,
    sendVerification: (to: string, token: string) =>
      deliver(
        to,
        `Verify your ${productName} email`,
        <VerifyEmail productName={productName} verifyUrl={deps.url(paths.verify(token))} />,
      ),
    sendPasswordReset: (to: string, token: string) =>
      deliver(
        to,
        `Reset your ${productName} password`,
        <ResetPasswordEmail productName={productName} resetUrl={deps.url(paths.reset(token))} />,
      ),
    sendRegisterAttempt: (to: string) =>
      deliver(
        to,
        `Someone tried to register with your ${productName} email`,
        <RegisterAttemptEmail
          productName={productName}
          loginUrl={deps.url(paths.login)}
          resetUrl={deps.url(paths.forgot)}
        />,
      ),
    sendAdminAlert: (
      to: string,
      info: { action: "grant_admin" | "delete"; actorEmail: string; targetEmail: string },
    ) =>
      deliver(
        to,
        `${productName}: admin alert (${info.action === "delete" ? "account deleted" : "admin granted"})`,
        <AdminAlertEmail productName={productName} {...info} atIso={new Date().toISOString()} />,
      ),
    sendReminder: (to: string, tasks: ReminderTask[]) =>
      deliver(
        to,
        `${productName}: tasks coming due`,
        <ReminderEmail
          productName={productName}
          tasks={tasks}
          tasksUrl={deps.url(paths.tasks)}
          settingsUrl={deps.url(paths.reminderSettings)}
        />,
      ),
  };
}

export type Notifier = ReturnType<typeof createNotifier>;
