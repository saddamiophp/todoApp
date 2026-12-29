import { expect, test } from "@playwright/test";

test("anonymous visitors on / end up at the login page", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});
