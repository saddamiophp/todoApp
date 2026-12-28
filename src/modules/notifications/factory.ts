import type { Config } from "@/lib/config";
import { SesEmailSender } from "./ses-sender";
import type { EmailSender } from "./sender";
import { SmtpEmailSender } from "./smtp-sender";

/** Chooses the transport from config (EMAIL_TRANSPORT=smtp|ses). */
export function createEmailSender(cfg: Config): EmailSender {
  if (cfg.EMAIL_TRANSPORT === "ses") {
    return new SesEmailSender({ region: cfg.AWS_REGION, from: cfg.EMAIL_FROM });
  }
  return new SmtpEmailSender({ host: cfg.SMTP_HOST, port: cfg.SMTP_PORT, from: cfg.EMAIL_FROM });
}
