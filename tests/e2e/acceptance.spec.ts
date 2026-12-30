import type { Page } from "@playwright/test";
import { expect, test } from "./base";
import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  expectNoAxeViolations,
  expectNoHorizontalScroll,
  signedInUser,
  waitHydrated,
} from "./helpers";

// Acceptance gaps closed in FAC-51: axe on every public screen, responsive widths (REQ-050),
// client-side password validation (REQ-037), keyboard-only task and admin flows (REQ-064),
// session persistence and disabled accounts (REQ-039).
test.setTimeout(150_000);

const WIDTHS = [320, 375, 768, 1280, 1920];
const PASSWORD = "first password 1";

const rows = (page: Page) => page.getByTestId("task");

test("every public screen: axe, no horizontal scroll from 320 to 1920 px", async ({ page }) => {
  const screens = [
    "/login",
    "/signup",
    "/forgot-password",
    "/reset-password?token=not-a-real-token",
    "/verify-email",
    "/check-email?email=someone%40example.test",
    "/privacy",
    "/terms",
  ];
  for (const url of screens) {
    await page.goto(url);
    await waitHydrated(page);
    await expectNoAxeViolations(page);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      await expectNoHorizontalScroll(page);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  // An invalid verification link shows an error and offers a way forward (REQ-038).
  await page.goto("/verify-email?token=tampered");
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "invalid, expired or already used",
    {
      timeout: 30_000,
    },
  );
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
  await expectNoAxeViolations(page);
});

test("sign-up validates the password length in the browser before sending a request", async ({
  page,
}) => {
  await page.goto("/signup");
  await waitHydrated(page);
  let posts = 0;
  await page.route("**/api/auth/signup", (route) => {
    posts++;
    return route.continue();
  });
  await page.getByLabel("Email").fill("short-pw@example.test");
  for (const bad of ["short", "x".repeat(129)]) {
    await page.getByLabel("Password").fill(bad);
    await page.getByRole("button", { name: "Sign up" }).click();
    await expect(page.getByText("Use between 8 and 128 characters.")).toBeVisible();
    await expect(page.getByLabel("Password")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByRole("main").getByRole("alert")).toContainText(
      "Please fix the highlighted fields",
    );
  }
  expect(posts).toBe(0);
  await expectNoAxeViolations(page);
});

test("task list works with the keyboard alone: add, complete, reopen, edit, switch view, delete, undo", async ({
  page,
}) => {
  await signedInUser(page);
  const add = page.getByLabel("Add a task");
  await add.focus();
  await page.keyboard.type("Keyboard task");
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);

  // Complete with Space on the checkbox.
  await page.getByRole("checkbox", { name: "Complete: Keyboard task" }).focus();
  await page.keyboard.press("Space");
  await expect(rows(page)).toHaveCount(0);

  // Switch view with Enter on the Completed link, then reopen with Space.
  await page.getByRole("link", { name: /^Completed/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=completed/);
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Reopen: Keyboard task" }).focus();
  await page.keyboard.press("Space");
  await expect(rows(page)).toHaveCount(0);
  await page.getByRole("link", { name: /^All/ }).focus();
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);

  // Open the panel with Enter, edit the title, close with Escape, focus returns to the task.
  await page.getByRole("button", { name: /Keyboard task/ }).focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Task details" });
  await expect(dialog.getByLabel("Title")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Keyboard task edited");
  await expect(dialog.getByTestId("detail-status").getByRole("status")).toHaveText("Saved", {
    timeout: 5_000,
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Keyboard task edited/ })).toBeFocused();

  // Delete from the panel with Enter, then Undo with Enter.
  await page.keyboard.press("Enter");
  await dialog.getByRole("button", { name: "Delete" }).focus();
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(0);
  const undo = page.getByTestId("toast").getByRole("button", { name: "Undo" });
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Keyboard task edited/ })).toBeVisible();
});

test("a session survives a browser restart and logging out invalidates the old cookie", async ({
  page,
  browser,
}) => {
  const email = await signedInUser(page);
  const cookies = await page.context().cookies();
  const session = cookies.find((c) => c.httpOnly);
  expect(session, "an HttpOnly session cookie").toBeTruthy();
  expect(session!.sameSite).toBe("Lax");
  // Persistent cookie (30 days), not a browser-session cookie, so it outlives a restart.
  expect(session!.expires).toBeGreaterThan(Date.now() / 1000 + 25 * 24 * 3600);

  const restarted = await browser.newContext({ storageState: await page.context().storageState() });
  const again = await restarted.newPage();
  await again.goto("/tasks");
  await expect(again.getByLabel("Add a task")).toBeVisible();
  expect(email).toBeTruthy();

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
  // The pre-logout cookie no longer works: 401 from the API and a redirect from the page.
  expect((await restarted.request.get("/api/auth/me")).status()).toBe(401);
  await again.goto("/tasks");
  await expect(again).toHaveURL(/\/login/);
  await restarted.close();
});

test("admin actions work with the keyboard; a disabled user can no longer log in", async ({
  page,
  browser,
}) => {
  const adminEmail = await signedInUser(page);
  const victimPage = await (await browser.newContext()).newPage();
  const victim = await signedInUser(victimPage);
  execFileSync(
    process.execPath,
    [path.resolve("node_modules/tsx/dist/cli.mjs"), "scripts/create-admin.ts", adminEmail],
    { stdio: "inherit", env: process.env },
  );

  await page.goto(`/admin/users?q=${encodeURIComponent(victim)}`);
  const link = page.getByRole("link", { name: victim });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.focus();
  await page.keyboard.press("Enter");

  await page.getByLabel(/Your password/).focus();
  await page.keyboard.type(PASSWORD);
  await page.getByRole("button", { name: "Disable account" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "Done." })).toBeVisible({
    timeout: 30_000,
  });
  await expectNoAxeViolations(page);

  // The victim's session ended and they cannot log in again.
  expect((await victimPage.request.get("/api/auth/me")).status()).toBe(401);
  await victimPage.goto("/login");
  await waitHydrated(victimPage);
  await victimPage.getByLabel("Email").fill(victim);
  await victimPage.getByLabel("Password").fill(PASSWORD);
  await victimPage.getByRole("button", { name: "Log in" }).click();
  // NOTE: the approved SEC decision answers disabled accounts with the generic message, which
  // differs from REQ-039's wording ('This account has been disabled'); see tests/ACCEPTANCE.md.
  await expect(victimPage.getByRole("main").getByRole("alert")).toContainText(
    "Incorrect email or password",
  );

  // Re-enable with the keyboard.
  await page.getByRole("button", { name: "Enable account" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Disable account" })).toBeVisible({
    timeout: 30_000,
  });
  await victimPage.getByRole("button", { name: "Log in" }).click();
  await victimPage.waitForURL("**/tasks", { timeout: 30_000 });
});
