import type { Page } from "@playwright/test";
import { expect, test } from "./base";
import {
  expectNoAxeViolations,
  expectNoHorizontalScroll,
  signedInUser,
  smallTargets,
  waitHydrated,
} from "./helpers";

test.setTimeout(150_000);
test.use({ timezoneId: "Europe/Paris" });

const rows = (page: Page) => page.getByTestId("task");
const addTask = async (page: Page, title: string) => {
  await page.getByLabel("Add a task", { exact: false }).fill(title);
  await page.getByLabel("Add a task", { exact: false }).press("Enter");
};

test("add, complete, reopen, views with counts, URL state, axe, no horizontal scroll", async ({
  page,
  isMobile,
}) => {
  await signedInUser(page);
  await expect(page.getByTestId("empty")).toHaveText(/No tasks yet/);

  if (!isMobile) await expect(page.getByLabel("Add a task")).toBeFocused(); // REQ-005

  // Optimistic add: the row is in the DOM synchronously, in well under 100 ms.
  await page.route("**/api/tasks", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const timing = await page.evaluate(async () => {
    const input = document.getElementById("new-task") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, "Buy milk");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    // React flushes discrete updates in a microtask/task; let the typed value commit first.
    await new Promise((r) => setTimeout(r, 0));
    // Time from the click until the optimistic row is in the DOM.
    const rendered = new Promise<number>((resolve) => {
      const done = () => resolve(performance.now());
      if (document.querySelector("[data-testid=draft]")) return done();
      const mo = new MutationObserver(() => {
        if (document.querySelector("[data-testid=draft]")) {
          mo.disconnect();
          done();
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    });
    const t0 = performance.now();
    (input.form!.querySelector("button[type=submit]") as HTMLButtonElement).click();
    const t1 = await rendered;
    return {
      visible: document.querySelector("[data-testid=draft]")?.textContent?.includes("Buy milk"),
      ms: t1 - t0,
      cleared: input.value === "",
      focused: document.activeElement === input,
    };
  });
  expect(timing).toMatchObject({ visible: true, cleared: true, focused: true });
  expect(timing.ms).toBeLessThan(100);
  await expect(rows(page)).toHaveCount(1, { timeout: 10_000 });
  await page.unroute("**/api/tasks");

  // Enter adds, clears and keeps focus.
  await addTask(page, "Write report");
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByLabel("Add a task")).toHaveValue("");
  await expect(page.getByLabel("Add a task")).toBeFocused();

  // Inline, announced validation error.
  await page.getByLabel("Add a task").press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Enter a title" })).toBeVisible();

  // Counts and views.
  await expect(page.getByTestId("count-all")).toHaveText("2");
  await expect(page.getByTestId("count-today")).toHaveText("0");
  await expect(page.getByRole("link", { name: /^Completed/ })).not.toContainText(/\d/);

  // Adding while in Today sets today's date.
  await page.getByRole("link", { name: /^Today/ }).click();
  await expect(page).toHaveURL(/\/tasks\?view=today/);
  await expect(page.getByTestId("empty")).toHaveText(/Nothing is due today/);
  await addTask(page, "Today thing");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("Due");
  await expect(page.getByTestId("count-today")).toHaveText("1");
  await expect(page.getByTestId("count-all")).toHaveText("3");

  // Complete via checkbox: leaves Today/All, shows in Completed; reopen brings it back.
  await page.getByRole("checkbox", { name: "Complete: Today thing" }).click(); // the row leaves the list, so no check() state wait
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByTestId("count-all")).toHaveText("2");
  await page.getByRole("link", { name: /^Completed/ }).click();
  await expect(page).toHaveURL(/view=completed/);
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("checkbox", { name: "Reopen: Today thing" }).click();
  await expect(page.getByTestId("empty")).toHaveText(/No completed tasks/);
  await page.getByRole("link", { name: /^All/ }).click();
  await expect(rows(page)).toHaveCount(3);

  // Header and footer links.
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Log out" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Privacy Policy" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Terms of Service" })).toBeVisible();

  await expectNoAxeViolations(page);
  await expectNoHorizontalScroll(page);
  if (isMobile) expect(await smallTargets(page)).toEqual([]);

  // Selected view survives a reload.
  await page.goto("/tasks?view=today");
  await expect(page.getByRole("link", { name: /^Today/ })).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login/);
});

test("detail panel: autosave, empty title restore, complete, focus return, responsive, axe", async ({
  page,
  isMobile,
}) => {
  await signedInUser(page);
  await addTask(page, "Plan trip");
  await expect(rows(page)).toHaveCount(1);

  const open = page.getByRole("button", { name: /Plan trip/ });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Task details" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Title")).toBeFocused();

  const box = (await dialog.boundingBox())!;
  const viewport = page.viewportSize()!;
  if (isMobile || viewport.width < 768) {
    expect(box.width).toBeGreaterThanOrEqual(viewport.width - 1); // full-screen sheet
  } else {
    expect(box.width).toBeLessThan(viewport.width / 2); // side panel
  }

  // Autosave after a pause: "Saved" within 2 s.
  await dialog.getByLabel("Title").fill("Plan the trip");
  await expect(dialog.getByTestId("detail-status").getByRole("status")).toHaveText("Saved", {
    timeout: 2_000,
  });
  await dialog.getByLabel("Notes").fill("line one\nline two");
  await dialog.getByLabel("Due date").fill("2999-01-02");
  await dialog.getByLabel("Due time").fill("09:30");
  await dialog.getByLabel("Email me a reminder when this is due").uncheck();
  await dialog.getByLabel("Notes").click(); // blur â†’ save
  await expect(dialog.getByTestId("detail-status").getByRole("status")).toHaveText("Saved", {
    timeout: 2_000,
  });
  await expect
    .poll(
      async () =>
        ((await (await page.request.get("/api/tasks")).json()) as { tasks: unknown[] }).tasks[0],
    )
    .toMatchObject({
      title: "Plan the trip",
      notes: "line one\nline two",
      dueDate: "2999-01-02",
      dueTime: "09:30",
      reminderEnabled: false,
    });

  // Empty title is restored with a message.
  await dialog.getByLabel("Title").fill("   ");
  await dialog.getByLabel("Notes").click();
  await expect(dialog.getByLabel("Title")).toHaveValue("Plan the trip");
  await expect(dialog.getByRole("alert")).toContainText("needs a title");

  await expectNoAxeViolations(page);
  await expectNoHorizontalScroll(page);
  if (isMobile) expect(await smallTargets(page)).toEqual([]);

  // Escape closes and returns focus to the task.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Plan the trip/ })).toBeFocused();

  // Close button does the same; Complete / Reopen inside the panel.
  await page.getByRole("button", { name: /Plan the trip/ }).click();
  await dialog.getByRole("button", { name: "Complete" }).click();
  await expect(dialog.getByRole("button", { name: "Reopen" })).toBeVisible();
  await dialog.getByRole("button", { name: "Reopen" }).click();
  await expect(dialog.getByRole("button", { name: "Complete" })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: /Plan the trip/ })).toBeFocused();
});

test("delete shows an announced, keyboard-reachable Undo toast that restores the task", async ({
  page,
}) => {
  await signedInUser(page);
  await addTask(page, "Temporary");
  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("button", { name: /Temporary/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();

  await expect(rows(page)).toHaveCount(0);
  const toast = page.getByTestId("toast");
  await expect(toast).toContainText("Task deleted");
  await expect(page.getByTestId("announcer")).toContainText("Task deleted");
  // Keyboard: add field â†’ Add â†’ Undo.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(toast.getByRole("button", { name: "Undo" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rows(page)).toHaveCount(1);
  await expect(toast).toHaveCount(0);

  // The toast goes away on its own after 8 s.
  await page.getByRole("button", { name: /Temporary/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(toast).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(toast).toHaveCount(0, { timeout: 12_000 });
  await expect(page.getByTestId("empty")).toBeVisible();
});

test("failed add shows Not saved + Retry; load errors, skeleton and reduced motion", async ({
  page,
}) => {
  await signedInUser(page);

  // Failed save.
  let fail = true;
  await page.route("**/api/tasks", async (route) => {
    if (route.request().method() === "POST" && fail) return route.abort();
    await route.continue();
  });
  await addTask(page, "Flaky");
  const draft = page.getByTestId("draft");
  await expect(draft).toContainText("Not saved");
  await expectNoAxeViolations(page);
  fail = false;
  await draft.getByRole("button", { name: "Retry" }).click();
  await expect(draft).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);

  // Skeleton appears only after 300 ms (and honours reduced motion).
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.unroute("**/api/tasks");
  await page.route("**/api/tasks?view=completed", async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.getByRole("link", { name: /^Completed/ }).click();
  await expect(page.getByTestId("skeleton")).toBeVisible({ timeout: 1_400 });
  const duration = await page
    .locator(".skeleton")
    .first()
    .evaluate((el) => getComputedStyle(el).animationDuration);
  expect(parseFloat(duration)).toBeLessThan(0.01);
  await expect(page.getByTestId("empty")).toBeVisible({ timeout: 5_000 });
  await page.unroute("**/api/tasks?view=completed");

  // API unreachable: error with Retry.
  let down = true;
  await page.route("**/api/tasks?view=today", (route) => (down ? route.abort() : route.continue()));
  await page.getByRole("link", { name: /^Today/ }).click();
  const err = page.getByRole("alert").filter({ hasText: "Can't load your tasks" });
  await expect(err).toBeVisible({ timeout: 15_000 });
  await expectNoAxeViolations(page);
  down = false;
  await err.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByTestId("empty")).toBeVisible();
});

test("a second browser context sees changes within 60 s", async ({ page, browser, isMobile }) => {
  test.skip(isMobile, "sync is engine-level behaviour; covered once on desktop");
  test.setTimeout(180_000);
  await signedInUser(page);
  await expect(page.getByTestId("empty")).toBeVisible();

  const other = await browser.newContext({
    storageState: await page.context().storageState(),
    timezoneId: "Europe/Paris",
  });
  const second = await other.newPage();
  await second.goto("/tasks");
  await waitHydrated(second);
  await addTask(second, "From the other tab");
  await expect(second.getByTestId("task")).toHaveCount(1);

  await expect(rows(page)).toHaveCount(1, { timeout: 70_000 });
  await expect(rows(page).first()).toContainText("From the other tab");
  await other.close();
});

test("unsupported old browsers see a readable message", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.addInitScript(() => {
    // Simulate a browser without fetch.
    // @ts-expect-error test-only removal
    delete window.fetch;
  });
  await p.goto(`${baseURL}/login`);
  await expect(p.getByRole("alert").filter({ hasText: "browser is too old" })).toBeVisible();
  await ctx.close();
});
