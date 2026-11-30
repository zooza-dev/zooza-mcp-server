import { describe, expect, it, vi } from "vitest";
import type { ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError } from "../zooza.js";
import { buildChartRequest, CHART_PATH, CHARTS_NOT_AVAILABLE, fetchNetworkChart, parseChartResponse, type ChartFetcher } from "./chart-client.js";
import type { NetworkHq } from "./types.js";

const AUTH: ZoozaAuth = { mode: "jwt", apiKey: "net-key", company: "0", bearer: "b", baseUrl: "http://test-eu/v1" };
const HQ: NetworkHq = { company_id: 1, company_name: "HQ", network_id: 10, companies: [{ id: 1, name: "HQ" }] };

// Response shape of api-v1 class/Network/Chart.php (handoff franchise-app-to-api-v1-20261102-001).
const BODY = {
  series: [
    { group: "2026-10", metric: "net_revenue", value: "1200.5000" },
    { group: "2026-11", metric: "net_revenue", value: "-30.2500" },
    { group: "2026-11", segment: "2", metric: "enrollments", value: 14 },
  ],
  labels: { group: { "2026-10": "Oct 2026" }, segment: { "2": "Bratislava" } },
  meta: {
    metrics: { net_revenue: { aggregation: "flow", unit: "currency", currency: "EUR" }, enrollments: { aggregation: "stock", range_agg: "last", unit: "count" } },
    as_of: "2026-11-24T03:00:00Z",
    partial: ["2026-11"],
    currency: "EUR",
    period_from: "2026-10",
    period_to: "2026-11",
  },
};

describe("buildChartRequest", () => {
  it("sends a relative period as last_months — the endpoint resolves the current month", () => {
    expect(
      buildChartRequest({ metrics: ["net_revenue"], group_by: "month", segment_by: "company", period: { last_months: 2 }, range_mode: "total" }),
    ).toEqual({
      metrics: ["net_revenue"],
      group_by: "month",
      segment_by: "company",
      filters: [],
      last_months: 2,
      range_mode: "total",
    });
  });

  it("sends a fixed period as concrete months", () => {
    expect(buildChartRequest({ metrics: ["net_revenue"], group_by: "company", period: { from: "2026-05", to: "2026-10" } })).toEqual({
      metrics: ["net_revenue"],
      group_by: "company",
      filters: [],
      period_from: "2026-05",
      period_to: "2026-10",
    });
  });
});

describe("parseChartResponse — values and meta passed through", () => {
  const d = parseChartResponse(BODY)!;
  it("keeps values exactly as returned (strings stay strings, no rounding)", () => {
    expect(d.rows).toEqual([
      { group: "2026-10", segment: null, metric: "net_revenue", value: "1200.5000" },
      { group: "2026-11", segment: null, metric: "net_revenue", value: "-30.2500" },
      { group: "2026-11", segment: "2", metric: "enrollments", value: 14 },
    ]);
  });
  it("adds no rows (no client-side totals)", () => {
    expect(d.rows).toHaveLength(BODY.series.length);
  });
  it("labels and per-metric meta", () => {
    expect(d.group_labels).toEqual({ "2026-10": "Oct 2026" });
    expect(d.segment_labels).toEqual({ "2": "Bratislava" });
    expect(d.metrics).toEqual([
      { metric: "net_revenue", label: null, aggregation: "flow", range_agg: null, unit: "currency", currency: "EUR" },
      { metric: "enrollments", label: null, aggregation: "stock", range_agg: "last", unit: "count", currency: null },
    ]);
    expect(d.partial).toEqual(["2026-11"]);
    expect(d.as_of).toBe("2026-11-24T03:00:00Z");
    expect(d.currency).toBe("EUR");
    expect([d.period_from, d.period_to]).toEqual(["2026-10", "2026-11"]);
  });
  it("no series at all (route missing) → null", () => {
    expect(parseChartResponse(null)).toBeNull();
    expect(parseChartResponse([])).toBeNull();
    expect(parseChartResponse({})).toBeNull();
    expect(parseChartResponse({ rows: [] })).toBeNull(); // no alias guessing
    expect(parseChartResponse({ data: { series: [] } })).toBeNull();
  });
  it("partial is always a string list: absent or non-list → [], non-strings dropped", () => {
    const body = (partial: unknown) => ({ series: [], meta: { partial } });
    expect(parseChartResponse({ series: [] })!.partial).toEqual([]);
    expect(parseChartResponse(body(undefined))!.partial).toEqual([]);
    expect(parseChartResponse(body(true))!.partial).toEqual([]);
    expect(parseChartResponse(body([]))!.partial).toEqual([]);
    expect(parseChartResponse(body(["2026-10", 5, null, "2026-11"]))!.partial).toEqual(["2026-10", "2026-11"]);
  });
  it("an empty series is data (not 'unavailable')", () => {
    expect(parseChartResponse({ series: [] })).toMatchObject({ rows: [] });
  });
});

describe("fetchNetworkChart", () => {
  const req = buildChartRequest({ metrics: ["net_revenue"], group_by: "company", period: { from: "2026-11", to: "2026-11" } });

  it("POSTs as the HQ company with downstream scope", async () => {
    const fetcher = vi.fn<ChartFetcher>(async () => BODY);
    const r = await fetchNetworkChart(AUTH, HQ, req, fetcher);
    expect(r.ok).toBe(true);
    const [auth, path, opts] = fetcher.mock.calls[0];
    expect(path).toBe(CHART_PATH);
    expect(auth.company).toBe("1");
    expect(opts).toMatchObject({ method: "POST", body: req, headers: { "X-ZOOZA-SCOPE": "downstream" } });
  });

  it("404 → charts not available on this server", async () => {
    const fetcher = vi.fn<ChartFetcher>(async () => {
      throw new ZoozaApiError(404, CHART_PATH, "Not Found");
    });
    expect(await fetchNetworkChart(AUTH, HQ, req, fetcher)).toEqual({ ok: false, error: CHARTS_NOT_AVAILABLE });
  });

  it("200 without a series (unknown route answered empty) → not available", async () => {
    const r = await fetchNetworkChart(AUTH, HQ, req, vi.fn<ChartFetcher>(async () => []));
    expect(r).toEqual({ ok: false, error: CHARTS_NOT_AVAILABLE });
  });

  it("low_permissions / 5xx / transport → readable, never throws", async () => {
    const lp = await fetchNetworkChart(AUTH, HQ, req, async () => {
      throw new ZoozaApiError(400, CHART_PATH, '{"errors":[{"0008":"low_permissions"}]}');
    });
    expect(lp).toMatchObject({ ok: false, error: expect.stringMatching(/no longer has network access/) });
    const se = await fetchNetworkChart(AUTH, HQ, req, async () => {
      throw new ZoozaApiError(500, CHART_PATH, "boom");
    });
    expect(se).toMatchObject({ ok: false, error: expect.stringMatching(/server error, HTTP 500/) });
    const net = await fetchNetworkChart(AUTH, HQ, req, async () => {
      throw new Error("ECONNRESET");
    });
    expect(net).toMatchObject({ ok: false, error: expect.stringMatching(/Could not reach Zooza/) });
  });
});
