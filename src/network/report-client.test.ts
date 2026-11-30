import { describe, expect, it, vi } from "vitest";
import type { ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError } from "../zooza.js";
import {
  buildReportRequest,
  fetchNetworkReport,
  monthsEndingAt,
  parseMonth,
  parseReport,
  validateReportRequest,
  ym,
  type ReportFetcher,
} from "./report-client.js";
import type { NetworkHq } from "./types.js";

const AUTH = { mode: "jwt", apiKey: "k", company: "0", bearer: "b", baseUrl: "http://test-eu/v1" } as ZoozaAuth;
const HQ: NetworkHq = {
  company_id: 1,
  company_name: "HQ",
  network_id: 10,
  companies: [
    { id: 1, name: "HQ" },
    { id: 2, name: "Bratislava" },
  ],
};

describe("parseMonth", () => {
  const now = new Date(2026, 10, 23); // 2026-11-23 local
  it("defaults to the current month", () => {
    expect(parseMonth(undefined, now)).toEqual({ year: 2026, month: 11, label: "2026-11" });
  });
  it("parses YYYY-MM into integers", () => {
    expect(parseMonth("2026-03", now)).toEqual({ year: 2026, month: 3, label: "2026-03" });
  });
  it("rejects other shapes with a directive error (trap T9: never send 11-2/26)", () => {
    expect(parseMonth("11-2026", now)).toHaveProperty("error");
    expect(parseMonth("2026-13", now)).toHaveProperty("error");
    expect(parseMonth("2026-11-01", now)).toHaveProperty("error");
  });
});

describe("month windows", () => {
  it("7-month window ends at the month, crossing the year", () => {
    expect(monthsEndingAt(ym(2026, 2), 7).map((m) => m.label)).toEqual([
      "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02",
    ]);
  });
});

describe("validateReportRequest", () => {
  it("requires metric for metric_unit and metric_product", () => {
    expect(validateReportRequest({ view: "metric_unit", year: 2026, month: 11 })).toMatch(/metric is required/);
    expect(validateReportRequest({ view: "metric_product", year: 2026, month: 11 })).toMatch(/metric is required/);
    expect(validateReportRequest({ view: "metric_unit", year: 2026, month: 11, metric: "net_revenue" })).toBeNull();
  });
  it("rejects unknown metrics, waitlists included", () => {
    expect(validateReportRequest({ view: "metric_unit", year: 2026, month: 11, metric: "waitlists" })).toMatch(/Unknown metric/);
  });
  it("requires product_code_id for product_metric_drilldown", () => {
    expect(validateReportRequest({ view: "product_metric_drilldown", year: 2026, month: 11 })).toMatch(/product/);
  });
  it("unit drilldown needs a company of this network", () => {
    expect(validateReportRequest({ view: "unit_drilldown", year: 2026, month: 11 }, HQ.companies)).toMatch(/company is required/);
    expect(validateReportRequest({ view: "unit_drilldown", year: 2026, month: 11, unit_company_id: 99 }, HQ.companies)).toMatch(/not in this network/);
    expect(validateReportRequest({ view: "unit_drilldown", year: 2026, month: 11, unit_company_id: 2 }, HQ.companies)).toBeNull();
  });
  it("places only on views that group by place", () => {
    expect(validateReportRequest({ view: "metric_unit", year: 2026, month: 11, metric: "revenue", places: true })).toMatch(/place/);
    expect(validateReportRequest({ view: "overview", year: 2026, month: 11, places: true })).toBeNull();
  });
});

describe("buildReportRequest", () => {
  it("always sends integer year + month and X-ZOOZA-SCOPE: downstream", () => {
    const b = buildReportRequest({ view: "overview", year: 2026, month: 3 });
    expect(b.path).toBe("/network");
    expect(b.query).toEqual({ report: "overview", year: 2026, month: 3 });
    expect(typeof b.query.year).toBe("number");
    expect(typeof b.query.month).toBe("number");
    expect(b.headers).toEqual({ "X-ZOOZA-SCOPE": "downstream" });
  });
  it("sends X-ZOOZA-NETWORK-COMPANY only for unit_drilldown", () => {
    expect(buildReportRequest({ view: "unit_drilldown", year: 2026, month: 3, unit_company_id: 2 }).headers).toEqual({
      "X-ZOOZA-SCOPE": "downstream",
      "X-ZOOZA-NETWORK-COMPANY": "2",
    });
    expect(buildReportRequest({ view: "overview", year: 2026, month: 3 }).headers).not.toHaveProperty("X-ZOOZA-NETWORK-COMPANY");
  });
  it("adds metric, product_code_id and places=1 when set", () => {
    expect(buildReportRequest({ view: "metric_unit", year: 2026, month: 3, metric: "royalties" }).query).toMatchObject({ metric: "royalties" });
    expect(
      buildReportRequest({ view: "product_metric_drilldown", year: 2026, month: 3, product_code_id: "BB-MINI1", places: true }).query,
    ).toMatchObject({ product_code_id: "BB-MINI1", places: 1 });
  });
});

describe("parseReport", () => {
  it("reads the envelope", () => {
    const r = parseReport({ view: "overview", currency: "EUR", meta: { lead_metric: "net_revenue" }, data: [{ company_id: 1 }] });
    expect(r).toEqual({ view: "overview", currency: "EUR", lead_metric: "net_revenue", unit_name: null, data: [{ company_id: 1 }] });
  });
  it("an unknown view's bare [] is no data", () => {
    expect(parseReport([]).data).toEqual([]);
  });
});

describe("fetchNetworkReport", () => {
  it("does not call upstream when validation fails", async () => {
    const fetcher = vi.fn<ReportFetcher>();
    const r = await fetchNetworkReport(AUTH, HQ, { view: "metric_unit", year: 2026, month: 11 }, fetcher);
    expect(r.ok).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("calls as the HQ company with the built query + headers", async () => {
    const fetcher = vi.fn<ReportFetcher>(async () => ({ view: "overview", currency: "EUR", meta: {}, data: [] }));
    const r = await fetchNetworkReport(AUTH, HQ, { view: "overview", year: 2026, month: 11 }, fetcher);
    expect(r.ok).toBe(true);
    const [auth, path, opts] = fetcher.mock.calls[0];
    expect(auth.company).toBe("1");
    expect(path).toBe("/network");
    expect(opts.query).toEqual({ report: "overview", year: 2026, month: 11 });
    expect(opts.headers).toEqual({ "X-ZOOZA-SCOPE": "downstream" });
  });

  it("maps a 500 to a no-fabrication error and low_permissions to whoami", async () => {
    const boom = vi.fn<ReportFetcher>(async () => {
      throw new ZoozaApiError(500, "/network", "Fatal");
    });
    const r1 = await fetchNetworkReport(AUTH, HQ, { view: "overview", year: 2026, month: 11 }, boom);
    expect(r1).toMatchObject({ ok: false });
    expect((r1 as { error: string }).error).toMatch(/do NOT substitute made-up numbers/);

    const denied = vi.fn<ReportFetcher>(async () => {
      throw new ZoozaApiError(403, "/network", '{"errors":["low_permissions"]}');
    });
    const r2 = await fetchNetworkReport(AUTH, HQ, { view: "overview", year: 2026, month: 11 }, denied);
    expect((r2 as { error: string }).error).toMatch(/whoami/);
  });
});
