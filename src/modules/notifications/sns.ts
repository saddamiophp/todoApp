import { createVerify } from "node:crypto";

export type SnsMessage = {
  Type: "Notification" | "SubscriptionConfirmation" | "UnsubscribeConfirmation";
  MessageId: string;
  TopicArn: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  Subject?: string;
  Token?: string;
  SubscribeURL?: string;
};

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Only https URLs on an SNS regional host may be fetched (prevents SSRF via forged messages). */
export function isTrustedSnsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.port && SNS_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

/** Canonical string to sign, per the SNS signature documentation. */
export function stringToSign(m: SnsMessage): string {
  const keys =
    m.Type === "Notification"
      ? ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"]
      : ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
  const rec = m as unknown as Record<string, string | undefined>;
  return keys
    .filter((k) => rec[k] !== undefined)
    .map((k) => `${k}\n${rec[k]}\n`)
    .join("");
}

export type CertFetcher = (url: string) => Promise<string>;

export const fetchSigningCert: CertFetcher = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`cert fetch failed: ${res.status}`);
  return res.text();
};

export function parseSnsMessage(body: string): SnsMessage | null {
  try {
    const m = JSON.parse(body) as Partial<SnsMessage>;
    const required = [
      "Type",
      "MessageId",
      "TopicArn",
      "Message",
      "Timestamp",
      "SignatureVersion",
      "Signature",
      "SigningCertURL",
    ] as const;
    if (!m || typeof m !== "object") return null;
    if (!required.every((k) => typeof m[k] === "string")) return null;
    if (!["Notification", "SubscriptionConfirmation", "UnsubscribeConfirmation"].includes(m.Type!))
      return null;
    return m as SnsMessage;
  } catch {
    return null;
  }
}

export async function verifySnsSignature(
  m: SnsMessage,
  fetchCert: CertFetcher = fetchSigningCert,
): Promise<boolean> {
  try {
    if (!isTrustedSnsUrl(m.SigningCertURL)) return false;
    const algo =
      m.SignatureVersion === "1" ? "RSA-SHA1" : m.SignatureVersion === "2" ? "RSA-SHA256" : null;
    if (!algo) return false;
    const cert = await fetchCert(m.SigningCertURL);
    const v = createVerify(algo);
    v.update(stringToSign(m), "utf8");
    return v.verify(cert, m.Signature, "base64");
  } catch {
    return false;
  }
}
