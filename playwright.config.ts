import { defineConfig, devices } from "@playwright/test";

const port = 3210;

export default defineConfig({
  testDir: "tests/e2e",
  use: { baseURL: `http://localhost:${port}` },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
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
