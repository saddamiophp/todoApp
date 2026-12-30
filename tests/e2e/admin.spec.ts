import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "./base";
import { expectNoAxeViolations, signedInUser } from "./helpers";

/** Uses the documented first-admin script (REQ-055) against the e2e database. */
function createAdmin(email: string) {
  execFileSync(
    process.execPath,
    [path.resolve("node_modules/tsx/dist/cli.mjs"), "scripts/create-admin.ts", email],
    { stdio: "inherit", env: process.env },
  );
}

test.setTimeout(120_000); // cold dev-server compiles of each admin page

test("non-admins see no admin UI; a promoted admin gets the dashboard, users and audit log", async ({
  page,
}) => {
  const email = await signedInUser(page);

  // Non-admin: no navigation, 404 for pages, 403 for APIs.
  await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
  for (const p of ["/admin", "/admin/users", "/admin/audit-log"]) {
    expect((await page.goto(p))?.status(), p).toBe(404);
  }
  expect((await page.request.get("/api/admin/users")).status()).toBe(403);
  expect((await page.request.get("/api/admin/metrics")).status()).toBe(403);

  createAdmin(email);

  await page.goto("/tasks");
  await page.getByRole("link", { name: "Admin" }).click();
  await expect(page.getByRole("heading", { name: "Usage dashboard" })).toBeVisible();
  await expectNoAxeViolations(page);

  await page.getByRole("link", { name: "Users", exact: true }).click();
  await page.getByLabel("Search by email").fill(email.slice(2, 14));
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByRole("link", { name: email })).toBeVisible();
  await expectNoAxeViolations(page);

  // Own account: destructive actions are disabled in the UI.
  await page.getByRole("link", { name: email }).click();
  await expect(page.getByRole("button", { name: "Disable account" })).toBeDisabled({
    timeout: 30_000,
  });
  await expect(page.getByRole("button", { name: "Delete permanently" })).toBeDisabled();
  await expectNoAxeViolations(page);

  await page.getByRole("link", { name: "Audit log" }).click();
  await expect(page.getByRole("heading", { name: "Audit log" })).toBeVisible();
  await expect(page.getByRole("cell", { name: email }).first()).toBeVisible();
  await expectNoAxeViolations(page);
});
