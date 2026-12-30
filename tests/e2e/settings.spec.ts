import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, test } from "./base";
import { waitHydrated } from "./helpers";

const MAILHOG = "http://localhost:8025";

async function latestMail(to: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const res = await fetch(`${MAILHOG}/api/v2/search?kind=to&query=${encodeURIComponent(to)}`);
    const data = (await res.json()) as { items: { Content: { Body: string } }[] };
    if (data.items[0])
      return data.items[0].Content.Body.replace(/=\r?\n/g, "").replace(/=3D/g, "=");
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no mail for ${to}`);
}

async function signedInUser(page: Page): Promise<string> {
  const email = `settings-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.goto("/signup");
  await waitHydrated(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("first password 1");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible({
    timeout: 30_000,
  });
  const link = /(http:[^\s"'<>]+\/verify-email\?token=[\w-]+)/.exec(await latestMail(email))![1]!;
  await page.goto(link);
  await page.waitForURL("**/tasks", { timeout: 30_000 });
  return email;
}

test.setTimeout(120_000);
test.use({ timezoneId: "Europe/Paris" });

test("settings: profile, time zone banner, reminders, change password, axe", async ({
  page,
  browser,
}) => {
  const email = await signedInUser(page);

  // Anonymous visitors are sent to log in.
  const anon = await browser.newPage();
  await anon.goto("/settings");
  await expect(anon).toHaveURL(/\/login/);
  await anon.close();

  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Settings", level: 1 })).toBeVisible();
  await expect(page.getByTestId("settings-email")).toHaveText(email);

  // Sign-up captured the browser zone, so there is no banner yet.
  await expect(page.locator("#tz-select")).toHaveValue("Europe/Paris");
  await expect(page.getByRole("region", { name: "Time zone suggestion" })).toHaveCount(0);

  // Searchable list.
  // Retry: in WebKit the first fill can land before React hydrates the search box (dev server).
  await expect(async () => {
    await page.getByLabel("Search time zones").fill("tokyo");
    await expect(page.locator("#tz-select").locator("option")).toHaveCount(2, { timeout: 2000 }); // Tokyo + selected
  }).toPass({ timeout: 20_000 });
  await page.locator("#tz-select").selectOption("Asia/Tokyo");
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  expect((await (await page.request.get("/api/me")).json()).timeZone).toBe("Asia/Tokyo");

  // Browser zone now differs → dismissible banner with an update action.
  await page.reload();
  const banner = page.getByRole("region", { name: "Time zone suggestion" });
  await expect(banner).toContainText("Europe/Paris");
  await banner.getByRole("button", { name: "Dismiss" }).click();
  await expect(banner).toHaveCount(0);
  await page.reload();
  await expect(banner).toHaveCount(0); // stays dismissed

  // Reminder emails toggle.
  const reminders = page.getByLabel("Send me reminder emails when tasks are due");
  await expect(reminders).toBeChecked();
  await reminders.click(); // flips once the save returns
  await expect(reminders).not.toBeChecked();
  await expect(page.getByRole("status").first()).toHaveText("Saved");
  expect((await (await page.request.get("/api/me")).json()).remindersEnabled).toBe(false);

  // Accessibility (desktop).
  const desktop = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(desktop.violations).toEqual([]);

  // Change password: wrong current password, then success.
  await page.getByLabel("Current password").fill("not my password");
  await page.getByLabel("New password").fill("second password 2");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Current password is incorrect")).toBeVisible();
  await page.getByLabel("Current password").fill("first password 1");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed.")).toBeVisible();
  expect((await page.request.get("/api/me")).status()).toBe(200); // this session survives

  // Phone viewport accessibility.
  await page.setViewportSize({ width: 375, height: 700 });
  const phone = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(phone.violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  // Banner "Update" action: clear the dismissal and apply the browser zone.
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.getByRole("button", { name: "Update to Europe/Paris" }).click();
  await expect(page.locator("#tz-select")).toHaveValue("Europe/Paris");
  await expect(page.getByRole("region", { name: "Time zone suggestion" })).toHaveCount(0);
  expect((await (await page.request.get("/api/me")).json()).timeZone).toBe("Europe/Paris");
});
