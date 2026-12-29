import { describe, expect, it } from "vitest";
import { sanitizeProperties } from "@/lib/analytics";
import { addDays, resolveRange } from "@/modules/stats/service";

describe("resolveRange (REQ-017)", () => {
  const now = new Date("2026-03-30T15:00:00Z");

  it("defaults to the last 30 days including today (UTC)", () => {
    expect(resolveRange(undefined, undefined, now)).toEqual({
      from: "2026-03-01",
      to: "2026-03-30",
    });
  });

  it("accepts explicit dates", () => {
    expect(resolveRange("2026-01-01", "2026-01-31", now)).toEqual({
      from: "2026-01-01",
      to: "2026-01-31",
    });
  });

  it("rejects malformed, reversed and oversized ranges", () => {
    expect(() => resolveRange("2026-1-1", "2026-01-31", now)).toThrow(RangeError);
    expect(() => resolveRange("2026-02-30", "2026-03-01", now)).toThrow(RangeError);
    expect(() => resolveRange("2026-02-02", "2026-02-01", now)).toThrow(/after/);
    expect(() => resolveRange("2024-01-01", "2026-01-01", now)).toThrow(/exceed/);
  });

  it("adds days across month ends", () => {
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("sanitizeProperties (REQ-016)", () => {
  it("drops task content and credentials and keeps simple values", () => {
    expect(
      sanitizeProperties({
        title: "Buy milk",
        notes: "n",
        Password: "p",
        resetToken: "t",
        cookie: "c",
        hasDueDate: true,
        count: 3,
        nested: { a: 1 },
      }),
    ).toEqual({ hasDueDate: true, count: 3 });
  });
});
