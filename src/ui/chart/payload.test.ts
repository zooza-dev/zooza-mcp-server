import { describe, expect, it } from "vitest";
import { buildConfirmCard } from "../confirm-card/payload.js";
import { confirmCardHtml } from "../confirm-card/view.js";
import { buildChartPayload, CHART_KIND } from "./payload.js";

const CHART = {
  title: null,
  chart_type: "bar",
  definition: { metrics: ["net_revenue"], group_by: "company", period: { from: "2026-11", to: "2026-11" } },
  period: { from: "2026-11", to: "2026-11", months: 1 },
  currency: "EUR",
  as_of: null,
  partial: null,
  metrics: [{ metric: "net_revenue", label: "Net Revenue", aggregation: "flow", range_agg: null, unit: "currency", currency: "EUR" }],
  rows: [
    { group: "1", group_label: "HQ", metric: "net_revenue", value: "100.5000" },
    { group: "2", group_label: "Bratislava", metric: "net_revenue", value: "-20.0000" },
  ],
  row_count: 2,
};

describe("ui/chart payload", () => {
  it("carries rows exactly as the tool text has them", () => {
    const p = buildChartPayload("network_preview_chart", JSON.stringify({ chart: CHART, draft_widget: { id: "x" } }))!;
    expect(p.kind).toBe(CHART_KIND);
    expect(p.rows.map((r) => r.value)).toEqual(["100.5000", "-20.0000"]);
    expect(p.rows).toHaveLength(2); // no total row added
    expect(p.metrics[0]).toMatchObject({ metric: "net_revenue", label: "Net Revenue", currency: "EUR" });
    expect(p.title).toBe("Net Revenue");
    expect(p.draft_widget).toEqual({ id: "x" });
  });

  it("no chart in the text → null (tool output unchanged)", () => {
    expect(buildChartPayload("network_preview_chart", "not json")).toBeNull();
    expect(buildChartPayload("network_preview_chart", JSON.stringify({ x: 1 }))).toBeNull();
  });

  it("add-chart preview card shows chart, target, visibility", () => {
    const card = buildConfirmCard({
      tool: "network_add_chart_to_dashboard",
      args: { target: "new_shared" },
      text: JSON.stringify({
        status: "preview",
        token: "ndb_p_1",
        expires_in_seconds: 900,
        target: { name: "HQ trends", new: true },
        visibility: "shared",
        visible_to: "every network manager",
        chart: CHART,
        warnings: ["Shared dashboard: visible to every network manager."],
      }),
    })!;
    expect(card.phase).toBe("preview");
    expect(card.token).toBe("ndb_p_1");
    expect(card.chart?.rows).toHaveLength(2);
    expect(card.facts.map((f) => f.label)).toEqual(["target", "visibility", "chart"]);
    expect(card.warnings).toContain("Shared dashboard: visible to every network manager.");
  });

  it("the shared view script still parses with the chart renderer inlined", () => {
    const html = confirmCardHtml({ mode: "inline" });
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
    expect(script).toContain("function renderChart");
    expect(script).not.toContain("${");
    expect(() => new Function(script)).not.toThrow();
  });
});
