/**
 * `ui/chart` payload (spec ZMCP-20261123-001 §7, §10) — the MCP Apps chart for
 * /mcp/network. Same approach as ../table/payload.ts: read the JSON the tool already put
 * in its text and derive one view shape; the tool's own output is never modified.
 *
 * The payload carries the series EXACTLY as the chart endpoint returned it (values may be
 * decimal strings). The view parses numbers only to place marks; it never sums, averages
 * or derives a value, and it shows the returned value as the label.
 */

export const CHART_KIND = "zooza.chart";

export const CHART_TOOLS = ["network_preview_chart"] as const;

export interface ChartPayloadRow {
  group: string;
  group_label: string;
  segment: string | null;
  segment_label: string | null;
  metric: string;
  value: number | string | null;
}

export interface ChartPayloadMetric {
  metric: string;
  label: string;
  unit: string | null;
  currency: string | null;
  aggregation: string | null;
}

export interface ChartPayload {
  kind: typeof CHART_KIND;
  version: 1;
  tool: string;
  title: string;
  chart_type: string;
  /** Resolved months, "YYYY-MM". */
  period: { from: string; to: string; last_months: number | null };
  definition: Record<string, unknown>;
  metrics: ChartPayloadMetric[];
  rows: ChartPayloadRow[];
  currency: string | null;
  as_of: string | null;
  partial: boolean | string[] | null;
  /** Draft widget a save would store (preview_chart), when present. */
  draft_widget?: Record<string, unknown>;
  note?: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const val = (v: unknown): number | string | null =>
  typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" ? v : null;

/** From the `chart` object of a chart tool's text JSON (chart-common.ts chartJson). */
export function chartPayloadFromJson(tool: string, chart: unknown, extras: { draft_widget?: unknown; note?: unknown } = {}): ChartPayload | null {
  const c = obj(chart);
  const rowsIn = arr(c.rows);
  if (!Array.isArray(c.rows)) return null;
  const period = obj(c.period);
  const def = obj(c.definition);
  const metricsMeta = arr(c.metrics).map(obj);
  const metricIds = arr(def.metrics).filter((m): m is string => typeof m === "string");
  const metrics: ChartPayloadMetric[] = metricIds.map((m) => {
    const meta = metricsMeta.find((x) => x.metric === m) ?? {};
    return {
      metric: m,
      label: str(meta.label) ?? m,
      unit: str(meta.unit),
      currency: str(meta.currency) ?? str(c.currency),
      aggregation: str(meta.aggregation),
    };
  });
  const rows: ChartPayloadRow[] = rowsIn.map(obj).map((r) => ({
    group: str(r.group) ?? "",
    group_label: str(r.group_label) ?? str(r.group) ?? "",
    segment: str(r.segment),
    segment_label: str(r.segment_label) ?? str(r.segment),
    metric: str(r.metric) ?? "",
    value: val(r.value),
  }));
  const partial = c.partial;
  return {
    kind: CHART_KIND,
    version: 1,
    tool,
    title: str(c.title) ?? metrics.map((m) => m.label).join(", "),
    chart_type: str(c.chart_type) ?? "bar",
    period: {
      from: str(period.from) ?? "",
      to: str(period.to) ?? "",
      last_months: typeof period.last_months === "number" ? period.last_months : null,
    },
    definition: def,
    metrics,
    rows,
    currency: str(c.currency),
    as_of: str(c.as_of),
    partial: typeof partial === "boolean" ? partial : Array.isArray(partial) ? partial.filter((p): p is string => typeof p === "string") : null,
    ...(extras.draft_widget && typeof extras.draft_widget === "object" ? { draft_widget: extras.draft_widget as Record<string, unknown> } : {}),
    ...(typeof extras.note === "string" ? { note: extras.note } : {}),
  };
}

/** For a chart tool's whole text result. Null when the text carries no chart. */
export function buildChartPayload(tool: string, text: string | undefined): ChartPayload | null {
  if (!text) return null;
  try {
    const j = obj(JSON.parse(text));
    if (!j.chart) return null;
    return chartPayloadFromJson(tool, j.chart, { draft_widget: j.draft_widget, note: j.note });
  } catch {
    return null;
  }
}
