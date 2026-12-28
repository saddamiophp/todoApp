import { eq, isNull, and } from "drizzle-orm";
import type { Db } from "@/db";
import { users } from "@/db/schema";
import { logger } from "@/lib/logger";
import {
  fetchSigningCert,
  isTrustedSnsUrl,
  parseSnsMessage,
  verifySnsSignature,
  type CertFetcher,
} from "./sns";

export type WebhookDeps = {
  db: Db;
  /** If set, messages from any other topic are rejected. */
  allowedTopicArn?: string;
  fetchCert?: CertFetcher;
  confirmSubscription?: (url: string) => Promise<void>;
};

const defaultConfirm = async (url: string) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`subscription confirm failed: ${res.status}`);
};

type SesEvent = {
  notificationType?: string;
  eventType?: string;
  bounce?: { bounceType?: string; bouncedRecipients?: { emailAddress: string }[] };
  complaint?: { complainedRecipients?: { emailAddress: string }[] };
};

/** Hard bounces and complaints suppress the address; soft bounces are ignored. */
export function suppressionTargets(ev: SesEvent): { emails: string[]; reason: string } | null {
  const type = ev.notificationType ?? ev.eventType;
  if (type === "Bounce" && ev.bounce?.bounceType === "Permanent") {
    return {
      emails: (ev.bounce.bouncedRecipients ?? []).map((r) => r.emailAddress),
      reason: "bounce",
    };
  }
  if (type === "Complaint") {
    return {
      emails: (ev.complaint?.complainedRecipients ?? []).map((r) => r.emailAddress),
      reason: "complaint",
    };
  }
  return null;
}

export async function suppressEmail(db: Db, email: string, reason: string): Promise<void> {
  await db
    .update(users)
    .set({ emailSuppressedAt: new Date(), emailSuppressedReason: reason })
    .where(and(eq(users.email, email), isNull(users.emailSuppressedAt)));
}

/** POST /api/webhooks/ses logic: returns the HTTP status to respond with. */
export async function handleSesWebhook(body: string, deps: WebhookDeps): Promise<number> {
  const msg = parseSnsMessage(body);
  if (!msg) return 400;
  if (deps.allowedTopicArn && msg.TopicArn !== deps.allowedTopicArn) return 403;
  if (!(await verifySnsSignature(msg, deps.fetchCert ?? fetchSigningCert))) {
    logger.warn("ses webhook: signature verification failed");
    return 403;
  }

  if (msg.Type === "SubscriptionConfirmation") {
    if (!msg.SubscribeURL || !isTrustedSnsUrl(msg.SubscribeURL)) return 400;
    await (deps.confirmSubscription ?? defaultConfirm)(msg.SubscribeURL);
    return 200;
  }
  if (msg.Type !== "Notification") return 200;

  let ev: SesEvent;
  try {
    ev = JSON.parse(msg.Message) as SesEvent;
  } catch {
    return 200; // verified but not an SES event we understand
  }
  const target = suppressionTargets(ev);
  if (target) {
    for (const email of target.emails) await suppressEmail(deps.db, email, target.reason);
  }
  return 200;
}
