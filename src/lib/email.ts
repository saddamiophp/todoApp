import { getDb } from "@/db";
import { absoluteUrl, getConfig } from "@/lib/config";
import {
  createEmailSender,
  createNotifier,
  type EmailSender,
  type Notifier,
} from "@/modules/notifications";

let override: EmailSender | undefined;
/** Tests inject a capturing sender here. */
export function setEmailSender(s: EmailSender | undefined) {
  override = s;
}

/** Notifier wired to the configured transport; all links come from APP_BASE_URL (SEC-003). */
export function getNotifier(): Notifier {
  return createNotifier({
    db: getDb(),
    sender: override ?? createEmailSender(getConfig()),
    url: absoluteUrl,
    productName: getConfig().PRODUCT_NAME,
  });
}
