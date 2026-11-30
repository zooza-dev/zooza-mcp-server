import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestAuthContext, ZoozaAuth } from "../auth/types.js";
import { config } from "../config.js";
import type { ZoozaRequestOptions } from "../zooza.js";
import { ZoozaApiError } from "../zooza.js";
import { resolveNetworkCompany, type DiscoveryDeps } from "./context.js";
import { clearDashboardPlans } from "./dashboard/plan-store.js";
import type { HeadshipProbe } from "./headship.js";
import { runNetworkAddChartToDashboard } from "./tools/add-chart-to-dashboard.js";
import { runNetworkListDashboards } from "./tools/list-dashboards.js";
import { runNetworkPreviewChart } from "./tools/preview-chart.js";
import type { NetworkHq } from "./types.js";

const HQ: NetworkHq = {
  company_id: 1,
  company_name: "Zooza HQ",
  network_id: 10,
  companies: [
    { id: 1, name: "Zooza HQ" },
    { id: 2, name: "Bratislava" },
  ],
};

const CTX = {
  mode: "jwt",
  auth: { mode: "jwt", apiKey: "net-key", company: "0", bearer: "b", baseUrl: "http://test-eu/v1" },
  session: { sub: "42", companies: [{ id: 1, name: "Zooza HQ" }] },
  claims: null,
} as unknown as RequestAuthContext;

const NOW = new Date(Date.UTC(2026, 10, 24, 10));
const text = (r: { content: Array<{ text: string }> }) => r.content[0].text;
const json = (r: { content: Array<{ text: string }> }) => JSON.parse(text(r));

const CHART_BODY = {
  series: [
    { group: "1", metric: "net_revenue", value: "100.5000" },
    { group: "2", metric: "net_revenue", value: "-20.0000" },
  ],
  meta: { metrics: { net_revenue: { aggregation: "flow", unit: "currency", currency: "EUR" } }, currency: "EUR" },
};

function view(over: Record<string, unknown>) {
  return {
    id: 5,
    company_id: 1,
    user_id: 42,
    view_type: "network_dashboard",
    name: "Board",
    visibility: "private",
    status: "active",
    is_owner: true,
    updated: "2026-11-24 09:00:00",
    config: { kind: "chart", config_version: 1, page: { widgets_version: 1, widgets: [{ id: "w1" }] } },
    ...over,
  };
}

type Call = [ZoozaAuth, string, ZoozaRequestOptions];

/** One fake api-v1: routes by method + path. */
function api(routes: {
  views?: Record<string, unknown[]>;
  defaults?: Record<string, number>;
  view?: Record<number, unknown>;
  put?: (body: unknown) => unknown;
  post?: (body: unknown) => unknown;
  chart?: () => unknown;
}) {
  return vi.fn(async (_auth: ZoozaAuth, path: string, opts: ZoozaRequestOptions) => {
    const method = opts.method ?? "GET";
    if (path === "/network/chart") return routes.chart ? routes.chart() : CHART_BODY;
    if (method === "GET" && path === "/views/") {
      const list = routes.views?.[String(opts.query?.view_type)] ?? [];
      return { data: list, total: list.length };
    }
    if (method === "GET" && path === "/views/default/") return routes.defaults ?? {};
    const m = /^\/views\/(\d+)\/$/.exec(path);
    if (m && method === "GET") {
      const v = routes.view?.[Number(m[1])];
      if (!v) throw new ZoozaApiError(400, path, '{"errors":[{"0065":["resource_not_found",""]}]}');
      return v;
    }
    if (m && method === "PUT") return routes.put!(opts.body);
    if (method === "POST" && path === "/views/") return routes.post!(opts.body);
    throw new Error(`unexpected ${method} ${path}`);
  });
}

const DEF = { metrics: ["net_revenue"], group_by: "company", period: { from: "2026-11", to: "2026-11" } };
const allow = async () => true;

const zooza = config.zooza as { networkApiKey: string | null };

beforeEach(() => {
  clearDashboardPlans();
  // Dashboards refuse on the fallback key (api-key.ts); these tests run with the network key.
  zooza.networkApiKey = "net-key";
});
afterEach(() => {
  zooza.networkApiKey = null;
});

describe("network_list_dashboards", () => {
  it("lists both view types (reports_main read-only) with editable flag, widget count, updated, default + save targets in offer order", async () => {
    const fetcher = api({
      views: {
        network_dashboard: [
          view({ id: 5, name: "Board" }),
          view({ id: 6, name: "Team (shared)", visibility: "shared", is_owner: false, user_id: 7 }),
          view({ id: 7, name: "Child company's", visibility: "shared", is_owner: false, company_id: 2 }),
        ],
        reports_main: [view({ id: 9, view_type: "reports_main", name: "Monthly", config: { kind: "table", page: [] } })],
      },
      defaults: { network_dashboard: 6, custom_report_3: 99 },
    });
    const r = await runNetworkListDashboards({}, CTX, HQ, { fetcher });
    const j = json(r);
    expect(j.dashboards.map((d: any) => [d.view_id, d.editable, d.widget_count, d.is_default])).toEqual([
      [5, true, 1, false],
      [6, true, 1, true],
      [7, false, 1, false], // another company's network-shared view (View.php:460-481)
      [9, false, null, false], // reports_main: listed, never a save target; no widgets array
    ]);
    expect(j.dashboards[0].updated).toBe("2026-11-24 09:00:00");
    expect(j.defaults).toEqual({ network_dashboard: 6, reports_main: null });
    expect(j.save_targets.map((t: any) => t.target)).toEqual([6, 5, "new_private", "new_shared"]);
    const paths = fetcher.mock.calls.map((c) => [c[1], (c as unknown as Call)[2].query?.view_type ?? null]);
    expect(paths).toEqual(
      expect.arrayContaining([
        ["/views/", "network_dashboard"],
        ["/views/", "reports_main"],
        ["/views/default/", null],
      ]),
    );
    for (const c of fetcher.mock.calls as unknown as Call[]) {
      expect(c[0].company).toBe("1");
      expect(c[2].headers).toMatchObject({ "X-ZOOZA-SCOPE": "downstream" });
    }
  });
});

describe("append targets: network_dashboard with a stored widgets array only", () => {
  const noWidgets = { kind: "chart", config_version: 1, page: [] };
  const deps = (fetcher: ReturnType<typeof api>) => ({ fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow });

  it("a view without page.widgets is listed (widget_count null, not editable) but not offered", async () => {
    const fetcher = api({ views: { network_dashboard: [view({ id: 5 }), view({ id: 6, name: "Defaults", config: noWidgets })] }, defaults: { network_dashboard: 6 } });
    const j = json(await runNetworkListDashboards({}, CTX, HQ, { fetcher }));
    expect(j.dashboards.map((d: any) => [d.view_id, d.editable, d.widget_count])).toEqual([
      [5, true, 1],
      [6, false, null],
    ]);
    expect(j.save_targets.map((t: any) => t.target)).toEqual([5, "new_private", "new_shared"]);
  });

  it("an explicit view without page.widgets is refused at preview with the new-dashboard hint", async () => {
    const fetcher = api({ view: { 6: view({ id: 6, config: noWidgets }) } });
    const r = await runNetworkAddChartToDashboard({ ...DEF, target: 6 }, CTX, HQ, deps(fetcher));
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/default charts.*new dashboard/);
  });

  it("a stale plan for such a view is refused at apply and nothing is written", async () => {
    const put = vi.fn();
    const withWidgets = api({ view: { 6: view({ id: 6 }) }, put });
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 6 }, CTX, HQ, deps(withWidgets))).token;
    // The plan holds the config loaded at preview; simulate a plan whose config has no array.
    const { getDashboardPlan } = await import("./dashboard/plan-store.js");
    const lookup = getDashboardPlan(token, NOW.getTime());
    if (!lookup.ok || lookup.plan.target.kind !== "existing") throw new Error("plan missing");
    lookup.plan.target.config = noWidgets as Record<string, unknown>;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps(withWidgets));
    expect(a.isError).toBe(true);
    expect(text(a)).toMatch(/default charts/);
    expect(put).not.toHaveBeenCalled();
  });

  it("reports_main is not offered and an explicit reports_main target is refused", async () => {
    const put = vi.fn();
    const rm = view({ id: 9, view_type: "reports_main", name: "Monthly" });
    const fetcher = api({ views: { network_dashboard: [], reports_main: [rm] }, view: { 9: rm }, put });
    const listed = json(await runNetworkListDashboards({}, CTX, HQ, { fetcher }));
    expect(listed.dashboards.map((d: any) => [d.view_id, d.editable])).toEqual([[9, false]]);
    expect(listed.save_targets.map((t: any) => t.target)).toEqual(["new_private", "new_shared"]);
    const r = await runNetworkAddChartToDashboard({ ...DEF, target: 9 }, CTX, HQ, deps(fetcher));
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/not a network dashboard/);
    expect(put).not.toHaveBeenCalled();
  });
});

describe("network_preview_chart", () => {
  it("returns the series as returned + the draft widget (app shape: source mcp, top-level x/w/h, no y)", async () => {
    const fetcher = api({});
    const r = await runNetworkPreviewChart(DEF, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBeUndefined();
    const j = json(r);
    expect(j.chart.rows).toEqual([
      { group: "1", group_label: "Zooza HQ", metric: "net_revenue", value: "100.5000" },
      { group: "2", group_label: "Bratislava", metric: "net_revenue", value: "-20.0000" },
    ]);
    expect(j.chart.period).toEqual({ from: "2026-11", to: "2026-11", months: 1 });
    expect(j.draft_widget).toMatchObject({
      kind: "chart",
      x: 0,
      w: 12,
      h: 12,
      source: "mcp",
      definition: { metrics: ["net_revenue"], group_by: "company", period: { kind: "fixed", from: "2026-11", to: "2026-11" }, chart_type: "bar" },
    });
    expect(j.draft_widget).not.toHaveProperty("y");
    expect(j.draft_widget).not.toHaveProperty("layout");
    expect(j.draft_widget).not.toHaveProperty("chart_type");
    expect(j.chart.chart_type).toBe("bar");
    const call = fetcher.mock.calls[0] as unknown as Call;
    expect(call[2]).toMatchObject({ method: "POST", body: { metrics: ["net_revenue"], group_by: "company", period_from: "2026-11", period_to: "2026-11", filters: [] } });
  });

  it("relative period is sent as last_months; MCP never resolves the current month", async () => {
    const fetcher = api({});
    const r = await runNetworkPreviewChart({ ...DEF, group_by: "month", period: { last_months: 3 } }, CTX, HQ, { fetcher, now: NOW });
    const body = (fetcher.mock.calls[0] as unknown as Call)[2].body as Record<string, unknown>;
    expect(body).toMatchObject({ last_months: 3 });
    expect(body.period_from).toBeUndefined();
    expect(body.period_to).toBeUndefined();
    expect(json(r).draft_widget.definition.period).toEqual({ kind: "relative", months: 3 });
  });

  it("sessions: preview returns a draft widget for the sessions metric", async () => {
    const fetcher = api({});
    const r = await runNetworkPreviewChart({ ...DEF, metrics: ["sessions"] }, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBeUndefined();
    const j = json(r);
    expect(j.draft_widget.definition.metrics).toEqual(["sessions"]);
    expect(j.chart.rows).toHaveLength(2);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("kpi is shown as kpi in the chart section and drafted as card", async () => {
    const r = await runNetworkPreviewChart({ ...DEF, chart_type: "kpi" }, CTX, HQ, { fetcher: api({}), now: NOW });
    const j = json(r);
    expect(j.chart.chart_type).toBe("kpi");
    expect(j.draft_widget.definition.chart_type).toBe("card");
  });

  it("pie with two metrics → refused, no upstream call", async () => {
    const fetcher = api({});
    const r = await runNetworkPreviewChart({ ...DEF, metrics: ["net_revenue", "revenue"], chart_type: "pie" }, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/one metric/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("relative period out of range → refused, no upstream call", async () => {
    const fetcher = api({});
    const r = await runNetworkPreviewChart({ ...DEF, period: { last_months: 25 } }, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("company filter outside the network is refused", async () => {
    const r = await runNetworkPreviewChart({ ...DEF, filters: [{ key: "company_id", op: "in", value: [2, 99] }] }, CTX, HQ, {
      fetcher: api({}),
      now: NOW,
    });
    expect(text(r)).toMatch(/99 is not in this network/);
  });

  it("endpoint missing → readable 'not available'", async () => {
    const fetcher = api({
      chart: () => {
        throw new ZoozaApiError(404, "/network/chart", "");
      },
    });
    const r = await runNetworkPreviewChart(DEF, CTX, HQ, { fetcher, now: NOW });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/charts_not_available/);
  });
});

describe("network_add_chart_to_dashboard", () => {
  it("without target lists the options in the agreed order and issues no token", async () => {
    const fetcher = api({ views: { network_dashboard: [view({ id: 5 }), view({ id: 6, name: "Default one" })] }, defaults: { network_dashboard: 6 } });
    const r = await runNetworkAddChartToDashboard(DEF, CTX, HQ, { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow });
    expect(r.isError).toBe(true);
    const t = text(r);
    expect(t.indexOf("Default one (your default")).toBeLessThan(t.indexOf("Board (private)"));
    expect(t.indexOf("Board (private)")).toBeLessThan(t.indexOf("new private"));
    expect(t.indexOf("new private")).toBeLessThan(t.indexOf("new shared"));
    expect(t).not.toMatch(/ndb_p_/);
  });

  it("sessions with a target: returns a preview token, no write", async () => {
    const put = vi.fn();
    const post = vi.fn();
    const fetcher = api({ view: { 5: view({}) }, put, post });
    const r = await runNetworkAddChartToDashboard({ ...DEF, metrics: ["sessions"], target: 5 }, CTX, HQ, {
      fetcher,
      viewsFetcher: fetcher,
      now: NOW,
      checkPermission: allow,
    });
    expect(r.isError).toBeUndefined();
    expect(text(r)).toMatch(/ndb_p_/);
    expect(put).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });

  it("pie with two metrics: refused before any upstream call", async () => {
    const fetcher = api({ view: { 5: view({}) }, put: vi.fn() });
    const r = await runNetworkAddChartToDashboard({ ...DEF, metrics: ["net_revenue", "revenue"], chart_type: "pie", target: 5 }, CTX, HQ, {
      fetcher,
      viewsFetcher: fetcher,
      now: NOW,
      checkPermission: allow,
    });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/one metric/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("refuses without the manage_network permission row", async () => {
    const fetcher = api({});
    const r = await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, {
      fetcher,
      viewsFetcher: fetcher,
      now: NOW,
      checkPermission: async () => false,
    });
    expect(text(r)).toMatch(/Manage Network/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("preview → apply: appends the widget and PUTs with expected_updated = the loaded updated", async () => {
    const put = vi.fn((body: unknown) => view({ updated: "2026-11-24 10:00:01", config: (body as any).config }));
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const p = await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps);
    expect(p.isError).toBeUndefined();
    const pj = json(p);
    expect(pj).toMatchObject({ status: "preview", target: { view_id: 5, name: "Board", new: false }, visibility: "private" });
    expect(pj.token).toMatch(/^ndb_p_/);

    const later = new Date(NOW.getTime() + 60_000);
    const a = await runNetworkAddChartToDashboard({ token: pj.token, confirmed: true }, CTX, HQ, { ...deps, now: later });
    expect(a.isError).toBeUndefined();
    expect(json(a)).toMatchObject({ status: "applied", dashboard: { view_id: 5 } });
    const body = put.mock.calls[0][0] as any;
    expect(body.expected_updated).toBe("2026-11-24 09:00:00");
    expect(body.config.page.widgets).toHaveLength(2);
    expect(body.config.page.widgets[0]).toEqual({ id: "w1" });
    expect(body.config.page.widgets[1]).toMatchObject({ source: "mcp", kind: "chart", x: 0, w: 12, h: 12, created_at: later.toISOString() });
    expect(body.config.page.widgets[1]).not.toHaveProperty("y");
    expect(body.config.page.widgets[1]).not.toHaveProperty("layout");
    expect(body.config.page.widgets[1]).not.toHaveProperty("chart_type");
    expect(body.config.page.widgets[1].definition.chart_type).toBe("bar");

    const again = await runNetworkAddChartToDashboard({ token: pj.token, confirmed: true }, CTX, HQ, deps);
    expect(text(again)).toMatch(/used/);
  });

  it("view_conflict (matched by key, HTTP 400): writes nothing, invalidates the plan, asks for a fresh preview", async () => {
    // Real api-v1 shape: the error body IS `$api->request` (common.php:2687) — `errors[]`
    // carries TRANSLATED text (format_error, common.php:2800-2817), the key is only in
    // `error_log_raw[].key` (common.php:3605), and `current_view` is top level (Views.php:155).
    const conflict = JSON.stringify({
      errors: [{ "0371": "This view was changed by someone else in the meantime." }],
      error_log_raw: [{ key: "view_conflict", val: "", call_site: { file: "View.php", line: 560, caller: "View->update_from_input" }, stack: [] }],
      current_view: view({ updated: "2026-11-24 09:30:00" }),
    });
    const put = vi.fn(() => {
      throw new ZoozaApiError(400, "/views/5/", conflict);
    });
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(a.isError).toBe(true);
    expect(text(a)).toMatch(/view_conflict: Dashboard "Board" changed since the preview \(last changed 2026-11-24 09:30:00\)/);
    expect(text(a)).toMatch(/Nothing was overwritten/);
    expect(put).toHaveBeenCalledTimes(1); // no automatic retry
    const retry = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(retry)).toMatch(/unknown/); // plan dropped
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("a 400 without the view_conflict key is NOT a conflict and does not offer a blind retry", async () => {
    const put = vi.fn(() => {
      throw new ZoozaApiError(400, "/views/5/", '{"errors":[{"0033":["wrong_parameters_sent",""]}]}');
    });
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(a)).not.toMatch(/view_conflict/);
    expect(text(a)).toMatch(/fresh preview/);
    expect(text(a)).not.toMatch(/stays valid/);
    const b = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(b)).toMatch(/token is used/);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("a transient api-v1 key (update_failed) allows exactly one retry", async () => {
    const put = vi.fn(() => {
      throw new ZoozaApiError(400, "/views/5/", '{"errors":[{"0044":["update_failed",""]}]}');
    });
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(a)).toMatch(/stays valid for one retry/);
    const b = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(b)).toMatch(/fresh preview/);
    const c = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(c)).toMatch(/token is used/);
    expect(put).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 413, 429])("a keyless %i is a definite refusal, not 'may have saved'", async (status) => {
    const put = vi.fn(() => {
      throw new ZoozaApiError(status, "/views/5/", "<html>gateway</html>");
    });
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(a)).toMatch(/Nothing was saved/);
    expect(text(a)).not.toMatch(/may or may not/);
    expect(text(a)).not.toMatch(/gateway/); // body never reaches the model
  });

  it("two concurrent applies of one preview → exactly one write", async () => {
    let finish!: () => void;
    const put = vi.fn(
      (body: unknown) =>
        new Promise((resolve) => {
          finish = () => resolve(view({ updated: "2026-11-24 10:00:01", config: (body as any).config }));
        }),
    );
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const first = runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    const second = runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    await vi.waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const refused = await second;
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/already being saved/);
    finish();
    expect(json(await first)).toMatchObject({ status: "applied" });
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("transport error / 5xx: outcome unknown → token spent, operator told to check the dashboard, no retry invite", async () => {
    for (const failure of [new Error("ECONNRESET"), new ZoozaApiError(502, "/views/5/", "Bad Gateway")]) {
      clearDashboardPlans();
      const put = vi.fn(() => {
        throw failure;
      });
      const fetcher = api({ view: { 5: view({}) }, put });
      const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
      const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
      const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
      expect(a.isError).toBe(true);
      expect(text(a)).toMatch(/may or may not have been added to "Board"/);
      expect(text(a)).toMatch(/check that dashboard/);
      expect(text(a)).not.toMatch(/retry/);
      const again = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
      expect(text(again)).toMatch(/token is used/);
      expect(put).toHaveBeenCalledTimes(1);
    }
  });

  it("apply by another user than the one who previewed → refused, nothing written", async () => {
    const put = vi.fn();
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const other = { ...CTX, session: { ...CTX.session, sub: "99" } } as RequestAuthContext;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, other, HQ, deps);
    expect(text(a)).toMatch(/made by another user/);
    expect(put).not.toHaveBeenCalled();
    // The rightful user can still apply.
    put.mockImplementation((body: unknown) => view({ config: (body as any).config }));
    expect(json(await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps))).toMatchObject({ status: "applied" });
  });

  it("user heading 2 HQs: preview with company_id, apply with only token + confirmed → saved to that HQ", async () => {
    const post = vi.fn((body: unknown) => ({ ...view({ id: 77, company_id: 2 }), ...(body as object) }));
    const fetcher = api({ post });
    // Real clock: resolveNetworkCompany peeks the plan store at Date.now().
    const deps = { fetcher, viewsFetcher: fetcher, now: new Date(), checkPermission: allow };
    const ctx = {
      ...CTX,
      session: { sub: "42", companies: [{ id: 1, name: "North" }, { id: 2, name: "South" }] },
    } as RequestAuthContext;
    const discovery: DiscoveryDeps = {
      checkPermission: async () => true,
      probe: async (_a, id): Promise<HeadshipProbe> => ({
        head: true,
        network_id: id * 10,
        downstream: [id],
        companies: [{ id, name: id === 1 ? "North" : "South" }],
      }),
      now: () => 1_000,
    };
    const tool = resolveNetworkCompany(ctx, (args, hq) => runNetworkAddChartToDashboard(args, ctx, hq, deps), discovery);
    const p = await tool({ ...DEF, company_id: 2, target: "new_private" });
    expect(p.isError).toBeUndefined();
    const a = await tool({ token: json(p).token, confirmed: true });
    expect(a.isError).toBeUndefined();
    expect(json(a)).toMatchObject({ status: "applied", dashboard: { view_id: 77, new: true } });
    const call = fetcher.mock.calls.find((c) => (c as unknown as Call)[2].method === "POST" && c[1] === "/views/") as unknown as Call;
    expect(call[0].company).toBe("2");
    // An unknown token still needs company_id from a multi-HQ user (normal path).
    expect(text(await tool({ token: "ndb_p_unknown", confirmed: true }))).toMatch(/company_id is required/);
  });

  it("low_permissions (foreign-company view) → readable error", async () => {
    const put = vi.fn(() => {
      throw new ZoozaApiError(400, "/views/5/", '{"errors":[{"0008":"low_permissions"}]}');
    });
    const fetcher = api({ view: { 5: view({}) }, put });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const token = json(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps)).token;
    const a = await runNetworkAddChartToDashboard({ token, confirmed: true }, CTX, HQ, deps);
    expect(text(a)).toMatch(/belongs to another company[^]*low_permissions/);
  });

  it("preview refuses another company's shared view before any write", async () => {
    const fetcher = api({ view: { 7: view({ id: 7, company_id: 2, visibility: "shared", is_owner: false }) } });
    const r = await runNetworkAddChartToDashboard({ ...DEF, target: 7 }, CTX, HQ, { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow });
    expect(text(r)).toMatch(/may not add/);
  });

  it("preview refuses a full dashboard and a newer widgets_version", async () => {
    const full = view({ config: { kind: "chart", page: { widgets_version: 1, widgets: Array.from({ length: 40 }, (_, i) => ({ id: String(i) })) } } });
    const newer = view({ id: 8, config: { kind: "chart", page: { widgets_version: 2, widgets: [] } } });
    const fetcher = api({ view: { 5: full, 8: newer } });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    expect(text(await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps))).toMatch(/40 widgets/);
    expect(text(await runNetworkAddChartToDashboard({ ...DEF, target: 8 }, CTX, HQ, deps))).toMatch(/newer/);
  });

  it("new shared dashboard: preview warns every network manager sees it; apply POSTs /views/", async () => {
    const post = vi.fn((body: unknown) => ({ ...view({ id: 77 }), ...(body as object) }));
    const fetcher = api({ post });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const p = json(await runNetworkAddChartToDashboard({ ...DEF, target: "new_shared", name: "HQ trends" }, CTX, HQ, deps));
    expect(p.visible_to).toBe("every network manager");
    expect(p.warnings).toEqual(["Shared dashboard: visible to every network manager."]);
    const a = await runNetworkAddChartToDashboard({ token: p.token, confirmed: true }, CTX, HQ, deps);
    expect(json(a)).toMatchObject({ status: "applied", dashboard: { view_id: 77, new: true, visibility: "shared" } });
    const body = post.mock.calls[0][0] as any;
    expect(body).toMatchObject({ view_type: "network_dashboard", name: "HQ trends", visibility: "shared" });
    expect(body.config).toMatchObject({ kind: "chart", config_version: 1, page: { widgets_version: 1 } });
    expect(body.config.page.widgets).toHaveLength(1);
  });

  it("apply refuses stray inputs alongside the token (dual-phase guard)", async () => {
    const r = await runNetworkAddChartToDashboard({ token: "ndb_p_x", confirmed: true, target: 5 }, CTX, HQ, { checkPermission: allow });
    expect(text(r)).toMatch(/cannot be sent together with a token/);
  });
});

describe("fallback api key (ZOOZA_NETWORK_API_KEY unset)", () => {
  it("dashboard tools refuse on both phases; chart preview still works", async () => {
    zooza.networkApiKey = null;
    const fetcher = api({ view: { 5: view({}) }, put: vi.fn(), post: vi.fn() });
    const deps = { fetcher, viewsFetcher: fetcher, now: NOW, checkPermission: allow };
    const list = await runNetworkListDashboards({}, CTX, HQ, { fetcher });
    expect(list.isError).toBe(true);
    expect(text(list)).toMatch(/dashboards need the network MCP API key; saving now would land outside the Network app/);
    const pre = await runNetworkAddChartToDashboard({ ...DEF, target: 5 }, CTX, HQ, deps);
    expect(text(pre)).toMatch(/network MCP API key/);
    const app = await runNetworkAddChartToDashboard({ token: "ndb_p_x", confirmed: true }, CTX, HQ, deps);
    expect(text(app)).toMatch(/network MCP API key/);
    expect(fetcher).not.toHaveBeenCalled();
    const chart = await runNetworkPreviewChart(DEF, CTX, HQ, { fetcher, now: NOW });
    expect(chart.isError).toBeUndefined();
  });
});
