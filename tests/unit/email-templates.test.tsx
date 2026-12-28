import { describe, expect, it } from "vitest";
import {
  RegisterAttemptEmail,
  ReminderEmail,
  ResetPasswordEmail,
  VerifyEmail,
} from "@/emails/templates";
import { renderEmail } from "@/modules/notifications/render";

const base = "https://todo.example.test";
const p = { productName: "Todo" };
const cases = {
  verify: <VerifyEmail {...p} verifyUrl={`${base}/verify-email?token=abc`} />,
  reset: <ResetPasswordEmail {...p} resetUrl={`${base}/reset-password?token=abc`} />,
  register: (
    <RegisterAttemptEmail {...p} loginUrl={`${base}/login`} resetUrl={`${base}/forgot-password`} />
  ),
  reminder: (
    <ReminderEmail
      {...p}
      tasks={[{ title: "Pay rent", dueLabel: "tomorrow" }]}
      tasksUrl={`${base}/tasks`}
      settingsUrl={`${base}/settings/reminders`}
    />
  ),
};

describe.each(Object.entries(cases))("%s email", (_name, el) => {
  it("renders html + text with no external images or pixels", async () => {
    const { html, text } = await renderEmail(el);
    expect(html.length).toBeGreaterThan(50);
    expect(text.length).toBeGreaterThan(20);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/background(-image)?:\s*url\(/i);
    expect(html).toContain("Todo");
    for (const url of html.match(/https?:\/\/[^"'\s<)]+/g) ?? []) {
      // only app links and the DOCTYPE/xmlns boilerplate are allowed
      expect(url.startsWith(base) || url.includes("www.w3.org")).toBe(true);
    }
  });
});

it("reminder includes manage-settings link in both parts", async () => {
  const { html, text } = await renderEmail(cases.reminder);
  expect(html).toContain(`${base}/settings/reminders`);
  expect(text).toContain(`${base}/settings/reminders`);
});
