import { describe, expect, it } from "vitest";
import {
  widgetsState,
  appendWidget,
  CHART_TYPES,
  checkAppend,
  CONFIG_MAX_BYTES,
  hasWidgetsArray,
  MAX_WIDGETS_PER_VIEW,
  newDashboardConfig,
  NO_WIDGETS_ARRAY_MESSAGE,
  phpJsonLength,
  toStoredWidget,
  WIDGET_LAYOUT,
  type ChartQuery,
  type StoredWidget,
} from "./widget-schema.js";

const ID = "0b6f8c1e-3d2a-4f5b-9c7d-1e2f3a4b5c6d";
const NOW = "2026-11-24T10:00:00.000Z";

/** A widget in the Network app's own stored shape (what MCP writes). */
const W: StoredWidget = {
  id: ID,
  kind: "chart",
  x: 0,
  w: 12,
  h: 12,
  source: "mcp",
  created_at: NOW,
  definition: { metrics: ["net_revenue"], group_by: "month", period: { kind: "relative", months: 12 }, chart_type: "bar" },
};

describe("toStoredWidget — chart query → app shape", () => {
  const q: ChartQuery = { metrics: ["net_revenue"], group_by: "month", period: { last_months: 6 } };

  it("last_months → relative {months}, no offset", () => {
    const w = toStoredWidget(q, "bar", undefined, ID, NOW);
    expect(w.definition.period).toEqual({ kind: "relative", months: 6 });
    expect(w.definition.period).not.toHaveProperty("offset");
  });

  it("from/to → fixed {from, to}", () => {
    const w = toStoredWidget({ ...q, period: { from: "2026-05", to: "2026-10" } }, "bar", undefined, ID, NOW);
    expect(w.definition.period).toEqual({ kind: "fixed", from: "2026-05", to: "2026-10" });
  });

  it("kpi → card; every other type is kept", () => {
    expect(toStoredWidget(q, "kpi", undefined, ID, NOW).definition.chart_type).toBe("card");
    for (const t of CHART_TYPES.filter((c) => c !== "kpi")) {
      expect(toStoredWidget(q, t, undefined, ID, NOW).definition.chart_type).toBe(t);
    }
  });

  it("chart_type sits in the definition, position is top-level x/w/h with no y, no layout object", () => {
    const w = toStoredWidget(q, "line", undefined, ID, NOW) as Record<string, unknown>;
    expect(w).toMatchObject({ id: ID, kind: "chart", ...WIDGET_LAYOUT, source: "mcp", created_at: NOW });
    expect(w).not.toHaveProperty("y");
    expect(w).not.toHaveProperty("layout");
    expect(w).not.toHaveProperty("chart_type");
    expect(w).not.toHaveProperty("appearance");
    expect((w.definition as Record<string, unknown>).chart_type).toBe("line");
  });

  it("title kept when given, omitted when blank", () => {
    expect(toStoredWidget(q, "bar", "Revenue", ID, NOW).title).toBe("Revenue");
    expect(toStoredWidget(q, "bar", "   ", ID, NOW)).not.toHaveProperty("title");
    expect(toStoredWidget(q, "bar", undefined, ID, NOW)).not.toHaveProperty("title");
  });

  it("segment_by, filters and range_mode pass through; empty filters are dropped", () => {
    const full = toStoredWidget(
      {
        metrics: ["net_revenue", "received_payments"],
        group_by: "company",
        segment_by: "month",
        filters: [{ key: "company_id", op: "in", value: [1, 2] }],
        period: { last_months: 3 },
        range_mode: "total",
      },
      "stacked_bar",
      undefined,
      ID,
      NOW,
    );
    expect(full.definition).toEqual({
      metrics: ["net_revenue", "received_payments"],
      group_by: "company",
      segment_by: "month",
      filters: [{ key: "company_id", op: "in", value: [1, 2] }],
      period: { kind: "relative", months: 3 },
      chart_type: "stacked_bar",
      range_mode: "total",
    });
    expect(toStoredWidget({ ...q, filters: [] }, "bar", undefined, ID, NOW).definition).not.toHaveProperty("filters");
  });
});

describe("caps before write", () => {
  it("appends to page.widgets and keeps every other key", () => {
    const cfg = { kind: "table", config_version: 1, sort: [{ key: "x", dir: "asc" }], page: { view: "overview", widgets: [{ id: "a" }] } };
    const out = appendWidget(cfg, W) as any;
    expect(out.sort).toEqual(cfg.sort);
    expect(out.page.view).toBe("overview");
    expect(out.page.widgets_version).toBe(1);
    expect(out.page.widgets).toHaveLength(2);
    expect(out.page.widgets[1]).toBe(W);
  });

  it("an old-contract-shape widget already in the config stays identical", () => {
    const old = {
      id: "old-1",
      kind: "chart",
      chart_type: "line",
      layout: { x: 0, y: 3, w: 12, h: 8 },
      source: "mcp",
      created_at: "2026-11-01T00:00:00.000Z",
      definition: { metrics: ["sessions"], group_by: "month", period: { last_months: 6 } },
    };
    const snapshot = structuredClone(old);
    const cfg = { kind: "chart", config_version: 1, page: { widgets_version: 1, widgets: [old] } };
    expect(checkAppend(cfg, W)).toBeNull();
    const out = appendWidget(cfg, W) as any;
    expect(out.page.widgets[0]).toBe(old);
    expect(out.page.widgets[0]).toEqual(snapshot);
    expect(out.page.widgets[1]).toBe(W);
  });

  it("refuses a view without a page.widgets array (the app shows default widgets there)", () => {
    for (const cfg of [
      { kind: "chart", page: [] as unknown as Record<string, unknown> }, // PHP-empty page
      { kind: "chart", page: { view: "overview" } },
      { kind: "chart", page: { widgets: null } },
      { kind: "chart" },
    ]) {
      expect(hasWidgetsArray(cfg)).toBe(false);
      expect(checkAppend(cfg, W)).toBe(NO_WIDGETS_ARRAY_MESSAGE);
      expect(() => appendWidget(cfg, W)).toThrow(/default charts/);
    }
    expect(NO_WIDGETS_ARRAY_MESSAGE).toMatch(/new dashboard/);
  });

  it("an explicit empty widgets array is a valid append target", () => {
    const cfg = { kind: "chart", page: { widgets: [] } };
    expect(hasWidgetsArray(cfg)).toBe(true);
    expect(checkAppend(cfg, W)).toBeNull();
    expect((appendWidget(cfg, W) as any).page.widgets).toHaveLength(1);
  });

  it(`refuses the ${MAX_WIDGETS_PER_VIEW + 1}st widget`, () => {
    const full = { kind: "chart", page: { widgets_version: 1, widgets: Array.from({ length: 40 }, (_, i) => ({ id: String(i) })) } };
    expect(checkAppend(full, W)).toMatch(/40 widgets/);
    const room = { kind: "chart", page: { widgets_version: 1, widgets: Array.from({ length: 39 }, (_, i) => ({ id: String(i) })) } };
    expect(checkAppend(room, W)).toBeNull();
  });

  it("reads a numeric-string widgets_version; refuses a newer one and an unreadable one", () => {
    expect(widgetsState({ kind: "chart", page: { widgets_version: "1", widgets: [] } }).widgets_version).toBe(1);
    expect(checkAppend({ kind: "chart", page: { widgets_version: "1", widgets: [] } }, W)).toBeNull();
    expect(checkAppend({ kind: "chart", page: { widgets_version: "2", widgets: [] } }, W)).toMatch(/newer/);
    expect(checkAppend({ kind: "chart", page: { widgets_version: "abc", widgets: [] } }, W)).toMatch(/newer/);
  });

  it("refuses when the stored widgets_version is newer", () => {
    expect(checkAppend({ kind: "chart", page: { widgets_version: 2, widgets: [] } }, W)).toMatch(/newer/);
  });

  it("refuses when the config would exceed 64 KB as api-v1 measures it", () => {
    const big = { kind: "chart", page: { note: "x".repeat(CONFIG_MAX_BYTES), widgets: [] } };
    expect(checkAppend(big, W)).toMatch(/limit/);
  });

  it("phpJsonLength counts \\/ and \\uXXXX escapes like json_encode", () => {
    expect(phpJsonLength("a/b")).toBe(JSON.stringify("a/b").length + 1);
    expect(phpJsonLength("č")).toBe(2 + 6);
  });

  it("new dashboard config is a valid envelope", () => {
    expect(newDashboardConfig(W)).toEqual({ kind: "chart", config_version: 1, page: { widgets_version: 1, widgets: [W] } });
  });
});
