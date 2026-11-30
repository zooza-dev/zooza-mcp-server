import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import { buildChartRequest, fetchNetworkChart, type ChartData, type ChartFetcher } from "../chart-client.js";
import { companyName } from "../companies.js";
import {
  CHART_TYPES,
  chartRuleProblem,
  DIMENSIONS,
  filterSchema,
  MAX_METRICS,
  periodSchema,
  RANGE_MODES,
  TITLE_MAX,
  toStoredWidget,
  type ChartQuery,
  type ChartTypeInput,
  type StoredWidget,
} from "../dashboard/widget-schema.js";
import { METRIC_KEYS } from "../metrics.js";
import { resolvedFrom, type ResolvedPeriod } from "../period.js";
import type { NetworkHq } from "../types.js";

// Shared by network_preview_chart and network_add_chart_to_dashboard — the ONE path both
// take: chart inputs (chat-facing query + chart_type/title), the app's chart rules
// (chartRuleProblem), the stored widget (toStoredWidget), period
// resolution and the chart call. Numbers are never computed here.
// A chart that breaks a chart rule is refused by both tools.

export const chartDefinitionShape = {
  metrics: z
    .array(z.enum(METRIC_KEYS))
    .min(1)
    .max(MAX_METRICS)
    .describe('Metric ids, 1–8, e.g. ["net_revenue"] or ["enrollments","new_enrollments"].'),
  group_by: z
    .enum(DIMENSIONS)
    .describe('X axis / rows: "month" for a trend, "company" to compare companies, "place" or "product".'),
  segment_by: z
    .enum(DIMENSIONS)
    .optional()
    .describe('Optional second split (series), must differ from group_by — e.g. group_by "month" + segment_by "company".'),
  filters: z
    .array(filterSchema)
    .optional()
    .describe('Optional filters, e.g. [{"key":"company_id","op":"in","value":[2,3]}]. company ids from network_find_units; to leave the HQ out, filter companies — never drop rows.'),
  period: periodSchema.describe('{"from":"2026-05","to":"2026-10"} (fixed, YYYY-MM) or {"last_months":6} (ends with the current month).'),
  range_mode: z
    .enum(RANGE_MODES)
    .optional()
    .describe("Multi-month range: total | average | per_month (splits by month; not with segment_by, pie or kpi). Computed by Zooza."),
  chart_type: z
    .enum(CHART_TYPES)
    .optional()
    .describe("bar | stacked_bar | line | area | pie | kpi. Default: line for group_by month, else bar. pie/kpi: one metric, no segment_by; stacked_bar: money or count metrics, not both."),
  title: z.string().max(TITLE_MAX).optional().describe("Optional chart title the user asked for."),
};

const definitionInput = z.object(chartDefinitionShape);
export type ChartDefinitionInput = z.infer<typeof definitionInput>;

export interface ChartDeps {
  fetcher?: ChartFetcher;
  now?: Date;
}

export interface PreparedChart {
  /** Chat-facing query (what chartJson shows and the chart request is built from). */
  definition: ChartQuery;
  /** Chat-facing chart type (`kpi`, not the stored `card`) — src/ui/chart/payload.ts reads it. */
  chart_type: ChartTypeInput;
  title?: string;
  period: ResolvedPeriod;
  data: ChartData;
  /** The widget a save would store (app shape). */
  draft_widget: StoredWidget;
}

export function issuesText(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"} — ${i.message}`).join("; ");
}

/** Company filters must name companies of THIS network (cached HQ list). */
function checkFilters(def: ChartQuery, hq: NetworkHq): string | null {
  for (const f of def.filters ?? []) {
    if (f.key !== "company_id") continue;
    const values = Array.isArray(f.value) ? f.value : [f.value];
    if (f.op === "eq" && Array.isArray(f.value)) return 'A filter with op "eq" takes one value; use op "in" for a list.';
    const bad = values.filter((v) => !hq.companies.some((c) => c.id === Number(v)));
    if (bad.length > 0) {
      return `company_id ${bad.join(", ")} is not in this network. Find company ids with network_find_units.`;
    }
  }
  return null;
}

/** Validate → chart rules → stored widget → POST chart. Never throws. */
export async function prepareChart(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: ChartDeps = {},
): Promise<{ ok: true; chart: PreparedChart } | { ok: false; error: string }> {
  const parsed = definitionInput.safeParse(rawArgs ?? {});
  if (!parsed.success) return { ok: false, error: `Invalid chart definition: ${issuesText(parsed.error)}.` };
  const a = parsed.data;
  const definition: ChartQuery = {
    metrics: [...new Set(a.metrics)],
    group_by: a.group_by,
    ...(a.segment_by ? { segment_by: a.segment_by } : {}),
    ...(a.filters && a.filters.length > 0 ? { filters: a.filters } : {}),
    period: a.period,
    ...(a.range_mode ? { range_mode: a.range_mode } : {}),
  };
  const filterError = checkFilters(definition, hq);
  if (filterError) return { ok: false, error: filterError };

  const chart_type: ChartTypeInput = a.chart_type ?? (definition.group_by === "month" ? "line" : "bar");
  const rule = chartRuleProblem(definition, chart_type);
  if (rule) return { ok: false, error: `Invalid chart definition: ${rule}.` };

  const now = deps.now ?? new Date();

  const outcome = await fetchNetworkChart(ctx.auth, hq, buildChartRequest(definition), deps.fetcher);
  if (!outcome.ok) return { ok: false, error: outcome.error };

  return {
    ok: true,
    chart: {
      definition,
      chart_type,
      ...(a.title ? { title: a.title } : {}),
      period: resolvedFrom(definition.period, outcome.data),
      data: outcome.data,
      draft_widget: toStoredWidget(definition, chart_type, a.title, randomUUID(), now.toISOString()),
    },
  };
}

function rowLabel(key: string, labels: Record<string, string>, dim: string | undefined, hq: NetworkHq): string {
  if (labels[key]) return labels[key];
  if (dim === "company" && /^\d+$/.test(key)) return companyName(hq, Number(key));
  return key;
}

/** The chart section every chart tool returns in its text — values verbatim. */
export function chartJson(c: PreparedChart, hq: NetworkHq): Record<string, unknown> {
  const d = c.data;
  return {
    title: c.title ?? null,
    chart_type: c.chart_type,
    definition: c.definition,
    period: {
      from: c.period.period_from,
      to: c.period.period_to,
      months: c.period.months,
      ...(c.period.relative_months !== null ? { last_months: c.period.relative_months } : {}),
    },
    currency: d.currency,
    as_of: d.as_of,
    partial: d.partial,
    metrics: d.metrics,
    rows: d.rows.map((r) => ({
      group: r.group,
      group_label: rowLabel(r.group, d.group_labels, c.definition.group_by, hq),
      ...(r.segment !== null
        ? { segment: r.segment, segment_label: rowLabel(r.segment, d.segment_labels, c.definition.segment_by, hq) }
        : {}),
      metric: r.metric,
      value: r.value,
    })),
    row_count: d.rows.length,
  };
}

export const CHART_VALUES_NOTE =
  "Values are exactly as Zooza's network chart endpoint returned them (same source as the Network-app dashboard). " +
  "Do not add, average or recompute them; a missing value is not 0. Label a partial (current) month as partial.";
