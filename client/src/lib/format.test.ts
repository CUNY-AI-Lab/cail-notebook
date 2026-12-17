import { describe, expect, it } from "vitest";
import { dollars, formatQuota, nearDeletion } from "./format";

const MONTH = 30 * 86_400;

describe("quota", () => {
  it("renders microdollars as dollars", () => {
    expect(dollars(3_420_000)).toBe("$3.42");
    expect(dollars(10_000_000)).toBe("$10.00");
    expect(dollars(0)).toBe("$0.00");
    expect(dollars(1_234_567_890)).toBe("$1,234.56");
    expect(dollars(-5)).toBe("$0.00");
    expect(dollars(9_999)).toBe("$0.00");
  });

  it("says how much is left of the month's allowance", () => {
    expect(formatQuota({ limit: 10_000_000, estimated_remaining: 3_420_000, window_seconds: MONTH })).toBe("$3.42 of $10.00 left this month");
    expect(formatQuota({ limit: 20_000_000, estimated_remaining: 20_000_000, window_seconds: 31 * 86_400 })).toBe("$20.00 of $20.00 left this month");
    expect(formatQuota({ limit: 5_000_000, estimated_remaining: 1_000_000, window_seconds: 7 * 86_400 })).toBe("$1.00 of $5.00 left this week");
    expect(formatQuota({ limit: 5_000_000, estimated_remaining: -1, window_seconds: 3600 })).toBe("$0.00 of $5.00 left in this period");
  });
});

describe("retention", () => {
  it("warns within the warning window", () => {
    const now = Date.UTC(2026, 0, 1);
    const day = 86_400_000;
    expect(nearDeletion(now + 29 * day, 30, now)).toBe(true);
    expect(nearDeletion(now + 31 * day, 30, now)).toBe(false);
  });
});
