import { describe, expect, it } from "vitest";
import {
  aggregateAcrossMonths,
  configuredMetrics,
  isMetricKey,
  METRIC_KEYS,
  METRICS,
  notTracked,
  parseMetricValue,
  sumAcrossCompanies,
  totalsNotes,
} from "./metrics.js";

describe("metric catalogue", () => {
  it("has every report metric except waitlists (never computed by reports)", () => {
    expect(METRIC_KEYS).toHaveLength(13);
    expect(isMetricKey("waitlists")).toBe(false);
    expect(isMetricKey("net_revenue")).toBe(true);
  });

  it("classifies flow vs stock per network_report.py", () => {
    const kinds = Object.fromEntries(METRIC_KEYS.map((k) => [k, METRICS[k].kind]));
    expect(kinds).toMatchObject({
      revenue: "flow",
      net_revenue: "flow",
      received_payments: "flow",
      royalties: "flow",
      new_enrollments: "flow",
      ended: "flow",
      sessions: "flow",
      sessions_with_attendance: "flow",
      enrollments: "stock",
      cancellations: "stock",
      unpaid_enrollments: "stock",
      unpaid_debt: "stock",
      instructors: "distinct",
    });
    expect(METRIC_KEYS.filter((k) => METRICS[k].money).sort()).toEqual(
      ["net_revenue", "received_payments", "revenue", "royalties", "unpaid_debt"],
    );
  });

  it("uses the Network app labels", () => {
    expect(METRICS.enrollments.label).toBe("Enrollments (active)");
    expect(METRICS.net_revenue.label).toBe("Net Revenue");
  });
});

describe("parseMetricValue", () => {
  it("parses decimal strings, including negative ones (live: \"-141.7000\")", () => {
    expect(parseMetricValue("-141.7000")).toBe(-141.7);
    expect(parseMetricValue("12")).toBe(12);
    expect(parseMetricValue(3.5)).toBe(3.5);
  });
  it("returns null for absent / non-numeric values — never 0", () => {
    expect(parseMetricValue(null)).toBeNull();
    expect(parseMetricValue(undefined)).toBeNull();
    expect(parseMetricValue("")).toBeNull();
    expect(parseMetricValue("abc")).toBeNull();
  });
});

describe("configured metrics", () => {
  const rows = [
    { company_id: 1, company_name: "HQ", period: "2026-11-01", net_revenue: "-141.7000", enrollments: "120" },
    { company_id: 2, company_name: "B", period: "2026-11-01", net_revenue: "300.2500", enrollments: "100" },
  ];

  it("are the catalogue metrics present as columns", () => {
    expect(configuredMetrics(rows)).toEqual(["net_revenue", "enrollments"]);
  });

  it("unconfigured metrics are reported as not tracked, never zero-filled", () => {
    const totals = sumAcrossCompanies(rows, configuredMetrics(rows));
    expect(Object.keys(totals)).toEqual(["net_revenue", "enrollments"]);
    expect(totals).not.toHaveProperty("revenue");
    expect(totals).not.toHaveProperty("royalties");
    expect(notTracked(configuredMetrics(rows))).toContain("Revenue");
    expect(notTracked(configuredMetrics(rows))).toContain("Royalties");
  });

  it("no rows → config unknown (empty), not 'nothing tracked'", () => {
    expect(configuredMetrics([])).toEqual([]);
  });
});

describe("network total for one month (across companies)", () => {
  it("SUMs every metric, stock included, money exactly in cents", () => {
    const totals = sumAcrossCompanies(
      [
        { net_revenue: "0.1000", enrollments: "120", unpaid_debt: "10.0000" },
        { net_revenue: "0.2000", enrollments: "100", unpaid_debt: "-2.5000" },
      ],
      ["net_revenue", "enrollments", "unpaid_debt"],
    );
    expect(totals).toEqual({ net_revenue: 0.3, enrollments: 220, unpaid_debt: 7.5 });
  });

  it("skips missing values; all missing → null", () => {
    expect(sumAcrossCompanies([{ enrollments: null }, { enrollments: "5" }], ["enrollments"])).toEqual({ enrollments: 5 });
    expect(sumAcrossCompanies([{ enrollments: null }], ["enrollments"])).toEqual({ enrollments: null });
  });

  it("labels instructors as an upper bound", () => {
    expect(totalsNotes(["instructors"]).join(" ")).toMatch(/upper bound/);
  });
});

describe("across months", () => {
  const series = (vals: Array<number | null>) =>
    vals.map((value, i) => ({ month: `2026-0${i + 1}`, value }));

  it("flow metrics are summed", () => {
    expect(aggregateAcrossMonths("new_enrollments", series([10, 20, 30]))).toMatchObject({ value: 60, aggregation: "sum" });
    expect(aggregateAcrossMonths("net_revenue", series([0.1, 0.2]))).toMatchObject({ value: 0.3 });
  });

  it("stock metrics take the LAST month, never the sum", () => {
    const r = aggregateAcrossMonths("enrollments", series([200, 210, 220]));
    expect(r).toMatchObject({ value: 220, aggregation: "last", as_of: "2026-03" });
    expect(r.value).not.toBe(630);
  });

  it("stock: an empty last month falls back to the last month with data, and says so", () => {
    const r = aggregateAcrossMonths("unpaid_debt", series([5, 7, null]));
    expect(r).toMatchObject({ value: 7, as_of: "2026-02", months_without_data: ["2026-03"] });
  });

  it("instructors are not summed over months", () => {
    expect(aggregateAcrossMonths("instructors", series([4, 5, 6])).value).toBe(6);
  });

  it("no data at all → null", () => {
    expect(aggregateAcrossMonths("revenue", series([null, null])).value).toBeNull();
    expect(aggregateAcrossMonths("enrollments", series([null])).value).toBeNull();
  });
});
