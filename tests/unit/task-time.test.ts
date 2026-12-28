import { describe, expect, it } from "vitest";
import {
  computeRemindAt,
  dueInstant,
  isOverdue,
  normalizeTime,
  todayIn,
} from "@/modules/tasks/time";

const iso = (d: Date | null) => d?.toISOString();

describe("normalizeTime", () => {
  it("pads HH:MM to HH:MM:SS", () => {
    expect(normalizeTime("09:05")).toBe("09:05:00");
    expect(normalizeTime("09:05:30")).toBe("09:05:30");
  });
});

// Zones from UTC−10 to UTC+14 (SRD R4). 2026-06-15T10:30Z is a boundary-rich instant.
describe("todayIn across UTC−10 … UTC+14", () => {
  const instant = new Date("2026-06-15T10:30:00Z");
  it.each([
    ["Pacific/Honolulu", "2026-06-15"], // UTC−10 → 00:30
    ["America/Anchorage", "2026-06-15"], // UTC−8
    ["America/Los_Angeles", "2026-06-15"], // UTC−7
    ["America/New_York", "2026-06-15"], // UTC−4
    ["UTC", "2026-06-15"],
    ["Europe/Paris", "2026-06-15"], // UTC+2
    ["Asia/Kolkata", "2026-06-15"], // UTC+5:30 → 16:00
    ["Asia/Kathmandu", "2026-06-15"], // UTC+5:45
    ["Asia/Tokyo", "2026-06-15"], // UTC+9
    ["Pacific/Auckland", "2026-06-15"], // UTC+12 → 22:30
    ["Pacific/Apia", "2026-06-15"], // UTC+13 → 23:30
    ["Pacific/Kiritimati", "2026-06-16"], // UTC+14 → 00:30 next day
  ])("%s → %s", (tz, expected) => {
    expect(todayIn(tz, instant)).toBe(expected);
  });

  it("changes day exactly at local midnight, also on DST change days", () => {
    // New York spring-forward 2026-03-08 (02:00 EST → 03:00 EDT); the day is only 23 h long.
    expect(todayIn("America/New_York", new Date("2026-03-08T04:59:59Z"))).toBe("2026-03-07");
    expect(todayIn("America/New_York", new Date("2026-03-08T05:00:00Z"))).toBe("2026-03-08");
    expect(todayIn("America/New_York", new Date("2026-03-09T03:59:59Z"))).toBe("2026-03-08");
    expect(todayIn("America/New_York", new Date("2026-03-09T04:00:00Z"))).toBe("2026-03-09");
    // Fall-back 2026-11-01 (25 h day).
    expect(todayIn("America/New_York", new Date("2026-11-01T03:59:59Z"))).toBe("2026-10-31");
    expect(todayIn("America/New_York", new Date("2026-11-01T04:00:00Z"))).toBe("2026-11-01");
    expect(todayIn("America/New_York", new Date("2026-11-02T04:59:59Z"))).toBe("2026-11-01");
    expect(todayIn("America/New_York", new Date("2026-11-02T05:00:00Z"))).toBe("2026-11-02");
    // Sydney DST ends 2026-04-05 (03:00 AEDT → 02:00 AEST).
    expect(todayIn("Australia/Sydney", new Date("2026-04-04T12:59:59Z"))).toBe("2026-04-04");
    expect(todayIn("Australia/Sydney", new Date("2026-04-04T13:00:00Z"))).toBe("2026-04-05");
  });
});

describe("computeRemindAt (date-only → 09:00 local; timed → the due time)", () => {
  it.each([
    ["Pacific/Honolulu", "2026-06-15", "2026-06-15T19:00:00.000Z"], // −10
    ["America/Los_Angeles", "2026-06-15", "2026-06-15T16:00:00.000Z"], // −7
    ["UTC", "2026-06-15", "2026-06-15T09:00:00.000Z"],
    ["Asia/Kolkata", "2026-06-15", "2026-06-15T03:30:00.000Z"], // +5:30
    ["Asia/Kathmandu", "2026-06-15", "2026-06-15T03:15:00.000Z"], // +5:45
    ["Asia/Tokyo", "2026-06-15", "2026-06-15T00:00:00.000Z"], // +9
    ["Pacific/Auckland", "2026-06-15", "2026-06-14T21:00:00.000Z"], // +12
    ["Pacific/Apia", "2026-06-15", "2026-06-14T20:00:00.000Z"], // +13
    ["Pacific/Kiritimati", "2026-06-15", "2026-06-14T19:00:00.000Z"], // +14
  ])("date-only in %s on %s → %s", (tz, date, expected) => {
    expect(iso(computeRemindAt({ dueDate: date, dueTime: null }, tz))).toBe(expected);
  });

  it("uses the due time for timed tasks", () => {
    expect(
      iso(computeRemindAt({ dueDate: "2026-06-15", dueTime: "15:00:00" }, "Asia/Kolkata")),
    ).toBe("2026-06-15T09:30:00.000Z");
    expect(
      iso(computeRemindAt({ dueDate: "2026-06-15", dueTime: "00:30:00" }, "Pacific/Kiritimati")),
    ).toBe("2026-06-14T10:30:00.000Z");
  });

  it("is null without a due date", () => {
    expect(computeRemindAt({ dueDate: null, dueTime: null }, "UTC")).toBeNull();
  });

  it("follows the offset on each side of a DST change", () => {
    const ny = (date: string, time: string | null = null) =>
      iso(computeRemindAt({ dueDate: date, dueTime: time }, "America/New_York"));
    // Spring forward 2026-03-08: 09:00 is EST (−5) the day before, EDT (−4) on and after the day.
    expect(ny("2026-03-07")).toBe("2026-03-07T14:00:00.000Z");
    expect(ny("2026-03-08")).toBe("2026-03-08T13:00:00.000Z");
    expect(ny("2026-03-09")).toBe("2026-03-09T13:00:00.000Z");
    // Fall back 2026-11-01.
    expect(ny("2026-10-31")).toBe("2026-10-31T13:00:00.000Z");
    expect(ny("2026-11-01")).toBe("2026-11-01T14:00:00.000Z");
    // A timed task keeps its wall-clock time across the change.
    expect(ny("2026-03-08", "03:00:00")).toBe("2026-03-08T07:00:00.000Z");
    expect(ny("2026-03-08", "01:30:00")).toBe("2026-03-08T06:30:00.000Z");

    const lon = (date: string) =>
      iso(computeRemindAt({ dueDate: date, dueTime: null }, "Europe/London"));
    expect(lon("2026-03-28")).toBe("2026-03-28T09:00:00.000Z"); // GMT
    expect(lon("2026-03-29")).toBe("2026-03-29T08:00:00.000Z"); // BST begins
    expect(lon("2026-10-25")).toBe("2026-10-25T09:00:00.000Z"); // BST ends

    const syd = (date: string) =>
      iso(computeRemindAt({ dueDate: date, dueTime: null }, "Australia/Sydney"));
    expect(syd("2026-04-04")).toBe("2026-04-03T22:00:00.000Z"); // AEDT +11
    expect(syd("2026-04-05")).toBe("2026-04-04T23:00:00.000Z"); // AEST +10
    expect(syd("2026-10-04")).toBe("2026-10-03T22:00:00.000Z"); // AEDT begins
  });

  it("moves a wall-clock time inside the spring-forward gap forward, never earlier", () => {
    // 02:30 does not exist on 2026-03-08 in New York; the reminder is at 03:30 EDT, not 01:30 EST.
    expect(
      iso(computeRemindAt({ dueDate: "2026-03-08", dueTime: "02:30:00" }, "America/New_York")),
    ).toBe("2026-03-08T07:30:00.000Z");
  });

  it("resolves an ambiguous time (fall-back overlap) to one of the two real instants", () => {
    const at = computeRemindAt({ dueDate: "2026-11-01", dueTime: "01:30:00" }, "America/New_York")!;
    expect([Date.parse("2026-11-01T05:30:00Z"), Date.parse("2026-11-01T06:30:00Z")]).toContain(
      at.getTime(),
    );
  });
});

describe("dueInstant / isOverdue", () => {
  it("a date-only task is due at the end of that local day", () => {
    expect(iso(dueInstant({ dueDate: "2026-06-15", dueTime: null }, "Asia/Tokyo"))).toBe(
      "2026-06-15T14:59:59.999Z",
    );
    expect(iso(dueInstant({ dueDate: "2026-06-15", dueTime: null }, "Pacific/Honolulu"))).toBe(
      "2026-06-16T09:59:59.999Z",
    );
  });

  it("date-only tasks are overdue only after the local day ends", () => {
    const due = { dueDate: "2026-06-15", dueTime: null };
    expect(isOverdue(due, "Asia/Tokyo", new Date("2026-06-15T14:59:59Z"))).toBe(false);
    expect(isOverdue(due, "Asia/Tokyo", new Date("2026-06-15T15:00:00Z"))).toBe(true);
    // The same instant is still "today" in Honolulu.
    expect(isOverdue(due, "Pacific/Honolulu", new Date("2026-06-15T15:00:00Z"))).toBe(false);
  });

  it("timed tasks are overdue once the time has passed, in the owner's zone", () => {
    const due = { dueDate: "2026-06-15", dueTime: "15:00:00" };
    expect(isOverdue(due, "Asia/Kolkata", new Date("2026-06-15T09:29:59Z"))).toBe(false);
    expect(isOverdue(due, "Asia/Kolkata", new Date("2026-06-15T09:30:01Z"))).toBe(true);
  });

  it("changing the zone changes overdue without changing the stored values", () => {
    const due = { dueDate: "2026-06-15", dueTime: "15:00:00" };
    const now = new Date("2026-06-15T12:00:00Z");
    expect(isOverdue(due, "Asia/Kolkata", now)).toBe(true); // 17:30 local
    expect(isOverdue(due, "America/New_York", now)).toBe(false); // 08:00 local
    expect(due).toEqual({ dueDate: "2026-06-15", dueTime: "15:00:00" });
  });

  it("no due date is never overdue", () => {
    expect(isOverdue({ dueDate: null, dueTime: null }, "UTC")).toBe(false);
  });
});
