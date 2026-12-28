import { createSign, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  isTrustedSnsUrl,
  stringToSign,
  verifySnsSignature,
  type SnsMessage,
} from "@/modules/notifications/sns";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
const CERT = "https://sns.us-east-1.amazonaws.com/cert.pem";

export function signed(overrides: Partial<SnsMessage> = {}): SnsMessage {
  const m: SnsMessage = {
    Type: "Notification",
    MessageId: "1",
    TopicArn: "arn:aws:sns:us-east-1:1:t",
    Message: "{}",
    Timestamp: "2026-01-01T00:00:00Z",
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: CERT,
    ...overrides,
  };
  const s = createSign("RSA-SHA256");
  s.update(stringToSign(m), "utf8");
  m.Signature = s.sign(privateKey, "base64");
  return m;
}

describe("sns signature", () => {
  const fetchCert = async () => pem;
  it("accepts a valid signature", async () => {
    expect(await verifySnsSignature(signed(), fetchCert)).toBe(true);
  });
  it("rejects a tampered message", async () => {
    const m = signed();
    m.Message = '{"tampered":true}';
    expect(await verifySnsSignature(m, fetchCert)).toBe(false);
  });
  it("rejects an untrusted cert URL without fetching it", async () => {
    let fetched = false;
    const m = signed({ SigningCertURL: "https://evil.example.com/cert.pem" });
    expect(
      await verifySnsSignature(m, async () => {
        fetched = true;
        return pem;
      }),
    ).toBe(false);
    expect(fetched).toBe(false);
  });
  it("only trusts https SNS hosts", () => {
    expect(isTrustedSnsUrl(CERT)).toBe(true);
    expect(isTrustedSnsUrl("http://sns.us-east-1.amazonaws.com/x")).toBe(false);
    expect(isTrustedSnsUrl("https://sns.us-east-1.amazonaws.com.evil.com/x")).toBe(false);
  });
});
