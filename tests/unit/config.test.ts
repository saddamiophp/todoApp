import { describe, expect, it } from "vitest";
import { parseConfig } from "@/lib/config";
import { requestSchema } from "@/lib/validation";
import { z } from "zod";

describe("parseConfig", () => {
  it("fails fast listing missing settings", () => {
    expect(() => parseConfig({})).toThrow(/APP_BASE_URL.*DATABASE_URL.*SESSION_SECRET/);
  });
  it("parses valid env and trims trailing slash", () => {
    const c = parseConfig({
      APP_BASE_URL: "https://todo.example.com/",
      DATABASE_URL: "postgres://x",
      SESSION_SECRET: "x".repeat(32),
    });
    expect(c.APP_BASE_URL).toBe("https://todo.example.com");
    expect(c.TRUSTED_PROXY_COUNT).toBe(1);
  });
});

describe("requestSchema", () => {
  it("rejects unknown keys (mass assignment)", () => {
    const s = requestSchema({ title: z.string() });
    expect(s.safeParse({ title: "a", userId: "evil" }).success).toBe(false);
    expect(s.safeParse({ title: "a" }).success).toBe(true);
  });
});
