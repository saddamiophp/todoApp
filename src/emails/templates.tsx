import { Button, Heading, Link, Text } from "@react-email/components";
import { Layout } from "./layout";

type Base = { productName: string };

const button = {
  backgroundColor: "#18181b",
  color: "#ffffff",
  padding: "10px 18px",
  borderRadius: "6px",
  textDecoration: "none",
  display: "inline-block",
};

function Action({ href, label }: { href: string; label: string }) {
  return (
    <>
      <Button href={href} style={button}>
        {label}
      </Button>
      <Text>
        Or open this link: <Link href={href}>{href}</Link>
      </Text>
    </>
  );
}

export function VerifyEmail({ productName, verifyUrl }: Base & { verifyUrl: string }) {
  return (
    <Layout productName={productName} preview={`Verify your ${productName} email address`}>
      <Heading as="h2">Verify your email</Heading>
      <Text>Confirm your email address to finish setting up your account.</Text>
      <Action href={verifyUrl} label="Verify email" />
      <Text>If you did not create an account, you can ignore this email.</Text>
    </Layout>
  );
}

export function ResetPasswordEmail({ productName, resetUrl }: Base & { resetUrl: string }) {
  return (
    <Layout productName={productName} preview={`Reset your ${productName} password`}>
      <Heading as="h2">Reset your password</Heading>
      <Text>We received a request to reset your password. The link expires soon.</Text>
      <Action href={resetUrl} label="Reset password" />
      <Text>If you did not request this, you can ignore this email.</Text>
    </Layout>
  );
}

/** SEC-002: sent to an existing account when someone tries to register with its address. */
export function RegisterAttemptEmail({
  productName,
  loginUrl,
  resetUrl,
}: Base & {
  loginUrl: string;
  resetUrl: string;
}) {
  return (
    <Layout productName={productName} preview={`Someone tried to register with your email`}>
      <Heading as="h2">Someone tried to register with your email</Heading>
      <Text>
        Someone tried to create a {productName} account using this email address, but you already
        have one. If that was you, <Link href={loginUrl}>sign in</Link> or{" "}
        <Link href={resetUrl}>reset your password</Link>.
      </Text>
      <Text>If it was not you, no action is needed. Your account has not been changed.</Text>
    </Layout>
  );
}

/** SEC-005: sent to every admin when an admin is granted the role or an account is deleted. */
export function AdminAlertEmail({
  productName,
  action,
  actorEmail,
  targetEmail,
  atIso,
}: Base & {
  action: "grant_admin" | "delete";
  actorEmail: string;
  targetEmail: string;
  atIso: string;
}) {
  const what =
    action === "grant_admin"
      ? `${actorEmail} granted the admin role to ${targetEmail}`
      : `${actorEmail} permanently deleted the account ${targetEmail}`;
  return (
    <Layout productName={productName} preview={`Admin alert: ${what}`}>
      <Heading as="h2">Admin security alert</Heading>
      <Text>{what}.</Text>
      <Text>Time (UTC): {atIso}</Text>
      <Text>If this was not expected, review the audit log and remove admin access.</Text>
    </Layout>
  );
}

export type ReminderTask = { title: string; dueLabel: string };

export function ReminderEmail({
  productName,
  tasks,
  tasksUrl,
  settingsUrl,
}: Base & {
  tasks: ReminderTask[];
  tasksUrl: string;
  settingsUrl: string;
}) {
  return (
    <Layout productName={productName} preview="You have tasks coming due">
      <Heading as="h2">Tasks coming due</Heading>
      {tasks.map((t, i) => (
        <Text key={i} style={{ margin: "4px 0" }}>
          {t.title} (due {t.dueLabel})
        </Text>
      ))}
      <Text>
        <Link href={tasksUrl}>Open your tasks</Link>
      </Text>
      <Text style={{ fontSize: "12px" }}>
        <Link href={settingsUrl}>Manage reminder settings</Link>
      </Text>
    </Layout>
  );
}
