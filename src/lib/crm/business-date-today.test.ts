import { describe, expect, it } from "vitest";
import { businessDate, businessDateOf, businessToday } from "./business-date";

describe("Pacific business dates", () => {
  it("keeps the Pacific day in the evening, when UTC is already tomorrow", () => {
    const evening = new Date("2026-12-06T17:30:00-08:00");
    expect(evening.toISOString().slice(0, 10)).toBe("2026-12-07");
    expect(businessToday(evening)).toBe("2026-12-06");
    expect(businessDateOf(evening)).toBe("2026-12-06");
  });

  it("does not move a month-end signature into the next month", () => {
    expect(businessToday(new Date("2026-12-31T23:59:00-08:00"))).toBe("2026-12-31");
    expect(businessToday(new Date("2026-07-31T18:00:00-07:00"))).toBe("2026-07-31");
  });

  it("books a card payment timestamp on its Pacific day and leaves date-only values alone", () => {
    expect(businessDate("2026-12-07T02:15:00Z")).toBe("2026-12-06");
    expect(businessDate("2026-12-06")).toBe("2026-12-06");
  });
});
