import { createSign, generateKeyPairSync } from "node:crypto";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { GenericContainer, Wait, type StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, expect, it } from "vitest";
import { users } from "@/db/schema";
import type { Db } from "@/db";
import { SmtpEmailSender } from "@/modules/notifications/smtp-sender";
import { createNotifier } from "@/modules/notifications/service";
import { stringToSign, type SnsMessage } from "@/modules/notifications/sns";
import { handleSesWebhook } from "@/modules/notifications/webhook";
import type { EmailMessage, EmailSender } from "@/modules/notifications/sender";

let pg: StartedPostgreSqlContainer;
let mailhog: StartedTestContainer;
let sql: ReturnType<typeof postgres>;
let db: Db;

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
const fetchCert = async () => pem;

function sns(event: unknown, key = privateKey): string {
  const m: SnsMessage = {
    Type: "Notification",
    MessageId: "m1",
    TopicArn: "arn:aws:sns:us-east-1:1:ses",
    Message: JSON.stringify(event),
    Timestamp: "2026-01-01T00:00:00Z",
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/c.pem",
  };
  const s = createSign("RSA-SHA256");
  s.update(stringToSign(m), "utf8");
  m.Signature = s.sign(key, "base64");
  return JSON.stringify(m);
}

beforeAll(async () => {
  [pg, mailhog] = await Promise.all([
    new PostgreSqlContainer("postgres:17").start(),
    new GenericContainer("mailhog/mailhog")
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forListeningPorts())
      .start(),
  ]);
  sql = postgres(pg.getConnectionUri(), { max: 1 });
  db = drizzle(sql) as unknown as Db;
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
});

afterAll(async () => {
  await sql?.end();
  await Promise.all([pg?.stop(), mailhog?.stop()]);
});

const url = (p: string) => `https://todo.example.test${p}`;

it("delivers to MailHog over SMTP", async () => {
  await db.insert(users).values({ email: "mh@example.com", passwordHash: "x" });
  const sender = new SmtpEmailSender({
    host: mailhog.getHost(),
    port: mailhog.getMappedPort(1025),
    from: "todo@example.test",
  });
  const n = createNotifier({ db, sender, url, productName: "Todo" });
  expect(await n.sendVerification("mh@example.com", "tok123")).toBe("sent");
  const res = await fetch(
    `http://${mailhog.getHost()}:${mailhog.getMappedPort(8025)}/api/v2/messages`,
  );
  const body = (await res.json()) as { total: number; items: { Content: { Body: string } }[] };
  expect(body.total).toBe(1);
  expect(body.items[0]!.Content.Body).toContain("tok123");
});

it.each([
  [
    "bounce",
    {
      notificationType: "Bounce",
      bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "b@example.com" }] },
    },
    "b@example.com",
  ],
  [
    "complaint",
    {
      notificationType: "Complaint",
      complaint: { complainedRecipients: [{ emailAddress: "c@example.com" }] },
    },
    "c@example.com",
  ],
])("signed %s suppresses the address and later sends are skipped", async (_n, event, email) => {
  await db.insert(users).values({ email, passwordHash: "x" });
  const sent: EmailMessage[] = [];
  const sender: EmailSender = { send: async (m) => void sent.push(m) };
  const n = createNotifier({ db, sender, url });

  expect(await n.sendPasswordReset(email, "t")).toBe("sent");
  expect(await handleSesWebhook(sns(event), { db, fetchCert })).toBe(200);
  const [row] = await sql`select email_suppressed_at from users where email = ${email}`;
  expect(row?.email_suppressed_at).not.toBeNull();
  expect(await n.sendPasswordReset(email, "t2")).toBe("suppressed");
  expect(sent).toHaveLength(1);
});

it("does not suppress on a soft bounce", async () => {
  await db.insert(users).values({ email: "soft@example.com", passwordHash: "x" });
  const ev = {
    notificationType: "Bounce",
    bounce: { bounceType: "Transient", bouncedRecipients: [{ emailAddress: "soft@example.com" }] },
  };
  expect(await handleSesWebhook(sns(ev), { db, fetchCert })).toBe(200);
  const [row] = await sql`select email_suppressed_at from users where email = 'soft@example.com'`;
  expect(row?.email_suppressed_at).toBeNull();
});

it("rejects forged, unsigned and wrong-topic notifications", async () => {
  await db.insert(users).values({ email: "victim@example.com", passwordHash: "x" });
  const ev = {
    notificationType: "Complaint",
    complaint: { complainedRecipients: [{ emailAddress: "victim@example.com" }] },
  };
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  expect(await handleSesWebhook(sns(ev, other.privateKey), { db, fetchCert })).toBe(403);
  expect(
    await handleSesWebhook(JSON.stringify({ Type: "Notification", Message: JSON.stringify(ev) }), {
      db,
      fetchCert,
    }),
  ).toBe(400);
  expect(await handleSesWebhook("not json", { db, fetchCert })).toBe(400);
  expect(await handleSesWebhook(sns(ev), { db, fetchCert, allowedTopicArn: "arn:other" })).toBe(
    403,
  );
  const [row] = await sql`select email_suppressed_at from users where email = 'victim@example.com'`;
  expect(row?.email_suppressed_at).toBeNull();
});

it("confirms subscriptions only after verification", async () => {
  const confirmed: string[] = [];
  const m: SnsMessage = {
    Type: "SubscriptionConfirmation",
    MessageId: "s1",
    TopicArn: "arn:t",
    Message: "hi",
    Timestamp: "2026-01-01T00:00:00Z",
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/c.pem",
    Token: "tk",
    SubscribeURL: "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=tk",
  };
  const s = createSign("RSA-SHA256");
  s.update(stringToSign(m), "utf8");
  m.Signature = s.sign(privateKey, "base64");
  const deps = { db, fetchCert, confirmSubscription: async (u: string) => void confirmed.push(u) };
  expect(await handleSesWebhook(JSON.stringify(m), deps)).toBe(200);
  expect(confirmed).toEqual([m.SubscribeURL]);
  expect(await handleSesWebhook(JSON.stringify({ ...m, Message: "tampered" }), deps)).toBe(403);
  expect(confirmed).toHaveLength(1);
});
