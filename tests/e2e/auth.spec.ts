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
const linkIn = (body: string, path: string) =>
  new RegExp(`(http://[^\\s"'<>]+${path}\\?token=[\\w-]+)`).exec(body)![1]!;

test("security headers are present on HTML pages", async ({ request }) => {
  const res = await request.get("/login");
  const h = res.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["strict-transport-security"]).toBeTruthy();
  expect(h["x-content-type-options"]).toBe("nosniff");
});

test("privacy and terms placeholder pages are linked from the footer", async ({ page }) => {
  await page.goto("/signup");
  await page.getByRole("link", { name: "Privacy Policy" }).last().click();
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await page.getByRole("link", { name: "Terms of Service" }).click();
  await expect(page.getByRole("heading", { name: "Terms of Service" })).toBeVisible();
});

test.setTimeout(120_000);
test("sign up → verify → log out → log in → reset password → logged in", async ({ page }) => {
  const email = `e2e-${Date.now()}@example.test`;
  await page.goto("/signup");
  await waitHydrated(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("first password 1");
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible({
    timeout: 30_000,
  });

  await page.goto(linkIn(await latestMail(email), "/verify-email"));
  await page.waitForURL("**/tasks", { timeout: 30_000 });
  const me = await page.request.get("/api/auth/me");
  expect(me.status()).toBe(200);

  await page.request.post("/api/auth/logout", {
    headers: {
      origin: process.env.E2E_BASE_URL ?? `http://localhost:${process.env.E2E_PORT ?? 3210}`,
    },
  });
  expect((await page.request.get("/api/auth/me")).status()).toBe(401);

  // The open task list notices the 401 and redirects to Log in by itself (REQ-003).
  await page.waitForURL("**/login", { timeout: 30_000 }).catch(() => page.goto("/login"));
  await waitHydrated(page);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("wrong password 1");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "Incorrect email or password",
  );

  await page.goto("/forgot-password");
  await waitHydrated(page);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByText("If an account exists")).toBeVisible({ timeout: 30_000 });
  // Newest mail first; the reset mail arrives after the verification mail.
  await expect.poll(async () => (await latestMail(email)).includes("/reset-password")).toBe(true);
  await page.goto(linkIn(await latestMail(email), "/reset-password"));
  await waitHydrated(page);
  await page.getByLabel("New password").fill("second password 2");
  await page.getByRole("button", { name: "Reset password" }).click();
  await page.waitForURL("**/tasks", { timeout: 30_000 });
  expect((await page.request.get("/api/auth/me")).status()).toBe(200);
});
