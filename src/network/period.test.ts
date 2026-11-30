import { describe, expect, it } from "vitest";
import { periodSchema } from "./dashboard/widget-schema.js";
import { resolvedFrom } from "./period.js";

const valid = (p: unknown) => periodSchema.safeParse(p).success;

describe("periodSchema (the one period validation)", () => {
  it("relative: whole months 1–24", () => {
    expect(valid({ last_months: 6 })).toBe(true);
    expect(valid({ last_months: 1 })).toBe(true);
    expect(valid({ last_months: 24 })).toBe(true);
    expect(valid({ last_months: 0 })).toBe(false);
    expect(valid({ last_months: 25 })).toBe(false);
    expect(valid({ last_months: 2.5 })).toBe(false);
  });

  it("fixed: YYYY-MM, from ≤ to, at most 24 months", () => {
    expect(valid({ from: "2026-05", to: "2026-10" })).toBe(true);
    expect(valid({ from: "2026-10", to: "2026-10" })).toBe(true);
    expect(valid({ from: "2024-02", to: "2026-01" })).toBe(true); // 24 months
    expect(valid({ from: "2026-10", to: "2026-05" })).toBe(false);
    expect(valid({ from: "2026-13", to: "2027-01" })).toBe(false);
    expect(valid({ from: "2024-01", to: "2026-01" })).toBe(false); // 25 months
  });
});

describe("resolvedFrom", () => {
  it("fixed period: months as given, independent of what the endpoint reports", () => {
    expect(resolvedFrom({ from: "2026-05", to: "2026-10" }, { period_from: null, period_to: null })).toEqual({
      period_from: "2026-05",
      period_to: "2026-10",
      months: 6,
      relative_months: null,
    });
  });

  it("relative period: months come only from the endpoint", () => {
    expect(resolvedFrom({ last_months: 3 }, { period_from: "2026-09", period_to: "2026-11" })).toEqual({
      period_from: "2026-09",
      period_to: "2026-11",
      months: 3,
      relative_months: 3,
    });
    expect(resolvedFrom({ last_months: 3 }, { period_from: null, period_to: null })).toMatchObject({
      period_from: null,
      period_to: null,
    });
  });
});
