import { describe, expect, it, vi } from "vitest";
import type { RequestAuthContext } from "../auth/types.js";
import { HQ_ROW_LABEL, resolveUnitCompany } from "./companies.js";
import type { NetworkReport, ProductCodeRef, ReportFetcher } from "./report-client.js";
import { ym } from "./report-client.js";
import { buildComparePayload, runNetworkCompareUnits } from "./tools/compare-units.js";
import { buildOverviewPayload } from "./tools/get-overview.js";
import { resolveProduct, runNetworkGetProductMetric } from "./tools/get-product-metric.js";
import { runNetworkGetUnit } from "./tools/get-unit.js";
import type { NetworkHq } from "./types.js";

const HQ: NetworkHq = {
  company_id: 1,
  company_name: "Zooza HQ",
  network_id: 10,
  companies: [
    { id: 1, name: "Zooza HQ" },
    { id: 2, name: "Bratislava Staré Mesto" },
    { id: 3, name: "Bratislava Petržalka" },
    { id: 4, name: "Košice" },
  ],
};

const CTX = {
  mode: "jwt",
  auth: { mode: "jwt", apiKey: "k", company: "0", bearer: "b", baseUrl: "http://test-eu/v1" },
  session: { sub: "42", companies: [{ id: 1, name: "Zooza HQ" }] },
  claims: null,
} as unknown as RequestAuthContext;

const NOW = new Date(2026, 10, 23);

function overview(rows: Array<Record<string, unknown>>, lead = "net_revenue"): NetworkReport {
  return { view: "overview", currency: "EUR", lead_metric: lead as NetworkReport["lead_metric"], unit_name: null, data: rows };
}

const text = (r: { content: Array<{ text: string }> }) => r.content[0].text;

describe("resolveUnitCompany (against the cached HQ company list)", () => {
  it("by id", () => {
    expect(resolveUnitCompany(HQ, { unit_company_id: 4 })).toMatchObject({ ok: true, company: { id: 4 } });
  });
  it("an id outside the network is a directive error", () => {
    const r = resolveUnitCompany(HQ, { unit_company_id: 99 });
    expect(r.ok).toBe(false);
  });
  it("by name, accent- and case-insensitive", () => {
    expect(resolveUnitCompany(HQ, { unit_name: "kosice" })).toMatchObject({ ok: true, company: { id: 4 } });
    expect(resolveUnitCompany(HQ, { unit_name: "petrzalka" })).toMatchObject({ ok: true, company: { id: 3 } });
  });
  it("ambiguous names list the matches", () => {
    const r = resolveUnitCompany(HQ, { unit_name: "Bratislava" });
    expect(r.ok).toBe(false);
    const err = (r as { error: string }).error;
    expect(err).toContain("2 (Bratislava Staré Mesto)");
    expect(err).toContain("3 (Bratislava Petržalka)");
  });
  it("neither id nor name → asks which company", () => {
    expect(resolveUnitCompany(HQ, {}).ok).toBe(false);
  });
});

describe("network_get_overview payload", () => {
  const report = overview([
    { company_id: 2, company_name: "Bratislava Staré Mesto", period: "2026-11-01", net_revenue: "300.2500", enrollments: "100" },
    { company_id: 1, company_name: "Zooza HQ", period: "2026-11-01", net_revenue: "-141.7000", enrollments: "120" },
  ]);
  const p = buildOverviewPayload(report, null, HQ, ym(2026, 11), ym(2026, 11)) as Record<string, any>;

  it("counts companies from the HQ list, not from report rows (trap T2)", () => {
    expect(p.companies_in_network).toBe(4);
    expect(p.companies_with_data).toBe(2);
    expect(p.coverage).toBe("2 of 4 companies have data for 2026-11.");
    expect(p.companies_without_data.map((c: { company_id: number }) => c.company_id)).toEqual([3, 4]);
  });

  it("labels the HQ row (trap T5) and sorts by the lead metric", () => {
    expect(p.companies[0]).toMatchObject({ company_id: 2 });
    expect(p.companies[1]).toMatchObject({ company_id: 1, role: HQ_ROW_LABEL });
  });

  it("totals only configured metrics; the rest are 'not tracked', never 0 (trap T1)", () => {
    expect(p.totals).toEqual({ net_revenue: 158.55, enrollments: 220 });
    expect(p.not_tracked_for_this_network).toContain("Royalties");
    expect(JSON.stringify(p.totals)).not.toContain("royalties");
  });

  it("an empty current month says so and offers the previous month", () => {
    const e = buildOverviewPayload(overview([]), null, HQ, ym(2026, 11), ym(2026, 11)) as Record<string, any>;
    expect(e.companies).toEqual([]);
    expect(e.note).toContain("2026-10");
    expect(e).not.toHaveProperty("totals");
  });
});

describe("network_compare_units", () => {
  it("missing metric → directive error, no upstream call", async () => {
    const fetcher = vi.fn<ReportFetcher>();
    const r = await runNetworkCompareUnits({ sort: "bottom" }, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/metric is required/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("unknown metric → directive error, no upstream call", async () => {
    const fetcher = vi.fn<ReportFetcher>();
    const r = await runNetworkCompareUnits({ metric: "waitlists" }, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Unknown metric/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("ranks bottom-first on the last month, excludes HQ, and never ranks companies without data as 0", () => {
    const report: NetworkReport = {
      view: "metric_unit",
      currency: "EUR",
      lead_metric: "net_revenue",
      unit_name: null,
      data: [
        { company_id: 1, company_name: "Zooza HQ", metrics: [{ period: "2026-11-01", metric_value: "5.0000" }] },
        { company_id: 2, company_name: "BA SM", metrics: [{ period: "2026-10-01", metric_value: "50" }, { period: "2026-11-01", metric_value: "40" }] },
        { company_id: 3, company_name: "BA P", metrics: [{ period: "2026-11-01", metric_value: "10" }] },
        { company_id: 4, company_name: "KE", metrics: [{ period: "2026-10-01", metric_value: "7" }] },
      ],
    };
    const p = buildComparePayload(report, HQ, ym(2026, 11), ym(2026, 11), {
      metric: "net_revenue",
      sort: "bottom",
      limit: 10,
      rank_by: "month",
      exclude_hq: true,
    }) as Record<string, any>;
    expect(p.months).toHaveLength(7);
    expect(p.companies.map((c: { company_id: number }) => c.company_id)).toEqual([3, 2]);
    expect(p.companies[1].series["2026-10"]).toBe(50);
    expect(p.companies[1].series["2026-05"]).toBeNull();
    expect(p.companies[1].window_value).toBe(90);
    expect(p.companies_without_value_for_ranking).toEqual(["Košice"]);
    expect(p.network_total_by_month["2026-11"]).toBe(55);
  });

  it("stock metric window value is the last month, not a sum", () => {
    const report: NetworkReport = {
      view: "metric_unit",
      currency: "EUR",
      lead_metric: null,
      unit_name: null,
      data: [{ company_id: 2, metrics: [{ period: "2026-10-01", metric_value: "100" }, { period: "2026-11-01", metric_value: "110" }] }],
    };
    const p = buildComparePayload(report, HQ, ym(2026, 11), ym(2026, 11), {
      metric: "enrollments", sort: "top", limit: 5, rank_by: "window", exclude_hq: false,
    }) as Record<string, any>;
    expect(p.companies[0].window_value).toBe(110);
  });
});

describe("network_get_unit", () => {
  it("ambiguous company name → error listing matches, no report call", async () => {
    const fetcher = vi.fn<ReportFetcher>();
    const r = await runNetworkGetUnit({ unit_name: "bratislava" }, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("matches several companies");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("sends the drilldown header for the resolved company and names products by SKU code", async () => {
    const fetcher = vi.fn<ReportFetcher>(async (_a, path) =>
      path === "/network"
        ? { view: "unit_drilldown", currency: "EUR", meta: { lead_metric: "net_revenue" }, data: [
            { period: "2026-11-01", product_code_id: "BB-MINI1", net_revenue: "10.0000" },
            { period: "2026-11-01", product_code_id: "unknown", net_revenue: "2.0000" },
          ] }
        : { total: 1, data: [{ id: 7, code: "BB-MINI1", name: "Baby Mini", type: null }] },
    );
    const r = await runNetworkGetUnit({ unit_name: "Košice", month: "2026-11" }, CTX, HQ, { fetcher, now: NOW });
    const reportCall = fetcher.mock.calls.find(([, path]) => path === "/network");
    expect(reportCall?.[2].headers).toMatchObject({ "X-ZOOZA-NETWORK-COMPANY": "4" });
    expect(reportCall?.[2].query).toMatchObject({ report: "unit_drilldown", year: 2026, month: 11 });
    const p = JSON.parse(text(r));
    expect(p.products[0]).toMatchObject({ sku_code: "BB-MINI1", product: "Baby Mini (BB-MINI1)" });
    expect(p.company_total).toEqual({ net_revenue: 12 });
  });
});

describe("network_get_product_metric", () => {
  const products = new Map<string, ProductCodeRef>([
    ["BB-MINI1", { product_code_id: 7, name: "Baby Mini", sku_code: "BB-MINI1", type: "normal" }],
    ["BB-MAXI", { product_code_id: 8, name: "Baby Maxi", sku_code: "BB-MAXI", type: "normal" }],
  ]);

  it("resolves SKU code or name; ambiguous names are an error", () => {
    expect(resolveProduct("bb-mini1", products)).toEqual({ ok: true, code: "BB-MINI1" });
    expect(resolveProduct("baby maxi", products)).toEqual({ ok: true, code: "BB-MAXI" });
    expect(resolveProduct("baby", products).ok).toBe(false);
  });

  it("without product and without metric → error, no report call", async () => {
    const fetcher = vi.fn<ReportFetcher>();
    const r = await runNetworkGetProductMetric({}, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/metric is required/);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
