import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 3210);

export default defineConfig({
  testDir: "tests/e2e",
  // The dev server compiles routes on first hit, which is slow in CI (esp. WebKit).
  timeout: 90_000,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: `http://localhost:${port}` },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    {
      // REQ-065: iPhone 13 emulation (WebKit engine, touch, viewport, user agent).
      name: "iphone-13",
      testMatch: /tasks\.spec\.ts/,
      use: { ...devices["iPhone 13"] },
    },
  ],
  webServer: {
    command: `pnpm dev --port ${port}`,
    url: `http://localhost:${port}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      APP_BASE_URL: `http://localhost:${port}`,
      DATABASE_URL: process.env.DATABASE_URL ?? "postgres://todo:todo@localhost:5442/todo",
      SESSION_SECRET: "e2e-only-secret-e2e-only-secret-0000",
    },
  },
});
