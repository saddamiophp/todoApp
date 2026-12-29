import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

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

/** Signs up a fresh user, verifies the email through MailHog and lands on /tasks. */
export async function signedInUser(page: Page): Promise<string> {
  const email = `tasks-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
  await page.goto("/signup");
  await page.waitForLoadState("networkidle"); // hydrated: React would reset values typed earlier
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("first password 1");
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible({
    timeout: 30_000,
  });
  const link = /(http:[^\s"'<>]+\/verify-email\?token=[\w-]+)/.exec(await latestMail(email))![1]!;
  await page.goto(link);
  await page.waitForURL("**/tasks", { timeout: 30_000 });
  await page.waitForLoadState("networkidle"); // hydrated before the test starts typing
  return email;
}

/** WCAG 2.1 A/AA scan; any violation fails (a superset of "no serious/critical"). */
export async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    results.violations.map(
      (v) => `${v.impact}: ${v.id} (${v.nodes.map((n) => n.target).join(" | ")})`,
    ),
  ).toEqual([]);
}

export async function expectNoHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
}

/** Every visible control is at least 44x44 CSS px (phones). Returns the offenders. */
export async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const bad: string[] = [];
    const els = document.querySelectorAll<HTMLElement>(
      "a, button, input:not([type=checkbox]), textarea, select, label:has(input[type=checkbox])",
    );
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < 43.5 || r.height < 43.5) {
        bad.push(
          `${el.tagName} "${(el.textContent || el.id).trim().slice(0, 30)}" ${r.width}x${r.height}`,
        );
      }
    }
    return bad;
  });
}
