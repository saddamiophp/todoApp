import { describe, expect, it } from "vitest";
import { getClientIp } from "@/lib/client-ip";

const h = (v?: string) => new Headers(v ? { "x-forwarded-for": v } : {});

describe("getClientIp", () => {
  it("takes the right-most entry (added by the ALB)", () => {
    expect(getClientIp(h("6.6.6.6, 203.0.113.9"))).toBe("203.0.113.9");
  });
  it("ignores a spoofed left-most value", () => {
    expect(getClientIp(h("1.1.1.1, 2.2.2.2, 203.0.113.9"))).toBe("203.0.113.9");
  });
  it("handles a single entry", () => {
    expect(getClientIp(h("203.0.113.9"))).toBe("203.0.113.9");
  });
  it("returns fallback without the header", () => {
    expect(getClientIp(h())).toBe("unknown");
  });
  it("supports a larger trusted proxy count", () => {
    expect(getClientIp(h("9.9.9.9, 203.0.113.9, 10.0.0.1"), 2)).toBe("203.0.113.9");
  });
  it("returns fallback if there are fewer entries than trusted proxies", () => {
    expect(getClientIp(h("203.0.113.9"), 2)).toBe("unknown");
  });
});
