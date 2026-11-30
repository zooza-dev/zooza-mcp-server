import { describe, expect, it } from "vitest";
import { METRICS, type MetricKey } from "../metrics.js";
import {
  APP_METRICS,
  CHART_TYPES,
  chartRuleProblem,
  toStoredWidget,
  type ChartQuery,
  type ChartTypeInput,
} from "./widget-schema.js";

// Contract test against the Network app (franchise-app, branch feature-dashboard-sessions-metric).
// `appAccepts` is a hand transcription of the app's own `parseWidget` for a chart widget:
//   src/dashboard/widgets.ts :143-197 (rules), metrics.ts :19-32 (metric table),
//   period.ts :57-66 (isValidPeriod), types.ts :36 (CHART_TYPES) and :44-49 (WidgetPeriod).
// If the app's rules change, this file must change with them — it is what proves MCP only
// writes widgets the app renders instead of showing "unsupported".

// metrics.ts:19-32 — only the unit matters to the rules (mixed_units_stack, :183-185).
const APP_UNITS: Record<string, "count" | "currency"> = {
  net_revenue: "currency",
  revenue: "currency",
  received_payments: "currency",
  royalties: "currency",
  unpaid_debt: "currency",
  enrollments: "count",
  new_enrollments: "count",
  ended: "count",
  cancellations: "count",
  unpaid_enrollments: "count",
  instructors: "count",
  sessions: "count",
  sessions_with_attendance: "count",
};
const APP_DIMENSIONS = ["company", "place", "product", "month"]; // widgets.ts:32
const APP_RANGE_MODES = ["total", "average", "per_month"]; // widgets.ts:33
const APP_CHART_TYPES = ["bar", "horizontal_bar", "stacked_bar", "line", "area", "pie", "card"]; // types.ts:36

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isMonthKey = (v: unknown) => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v); // period.ts:9-13

/** period.ts:57-66 */
function isValidPeriod(value: unknown): boolean {
  if (!isObj(value)) return false;
  if (value.kind === "relative") {
    return typeof value.months === "number" && value.months >= 1 && (value.offset === undefined || (typeof value.offset === "number" && value.offset >= 0));
  }
  if (value.kind === "fixed") return isMonthKey(value.from) && isMonthKey(value.to);
  return false;
}

/** widgets.ts parseWidget :143-197 for kind "chart": true when the app renders it (not "unsupported"). */
function appAccepts(input: unknown): boolean {
  if (!isObj(input)) return false; // :141
  const raw = input; // fromContract is a no-op for top-level x/w/h with no `layout`
  if (typeof raw.id !== "string" || !raw.id) return false; // :143
  const def = raw.definition;
  if (!isObj(def)) return false; // :144-145
  const metrics = Array.isArray(def.metrics) ? def.metrics : [];
  if (metrics.length === 0) return false; // :147-148
  if (metrics.some((m) => typeof m !== "string" || !Object.hasOwn(APP_UNITS, m))) return false; // :149-150
  if (!isValidPeriod(def.period)) return false; // :151
  if (!APP_DIMENSIONS.includes(def.group_by as string)) return false; // :152
  if (raw.kind !== "chart") return false; // :169 (table/unknown kinds are not ours)
  if (!APP_CHART_TYPES.includes(def.chart_type as string)) return false; // :170-172
  const segment = def.segment_by;
  if (segment !== undefined && (!APP_DIMENSIONS.includes(segment as string) || segment === def.group_by)) return false; // :173-176
  if ((def.chart_type === "pie" || def.chart_type === "card") && (metrics.length > 1 || segment !== undefined)) return false; // :179-181
  if (def.chart_type === "stacked_bar" && new Set(metrics.map((m) => APP_UNITS[m as string])).size > 1) return false; // :183-185
  const rangeMode = def.range_mode;
  if (rangeMode !== undefined && !APP_RANGE_MODES.includes(rangeMode as string)) return false; // :186-189
  if (rangeMode === "per_month" && (def.chart_type === "pie" || def.chart_type === "card")) return false; // :192-194
  if (rangeMode === "per_month" && segment !== undefined) return false; // :195-197
  return true;
}

const REPRESENTATIVE: Array<[string, ChartQuery]> = [
  ["one metric by month, relative", { metrics: ["net_revenue"], group_by: "month", period: { last_months: 12 } }],
  ["one metric by company, fixed", { metrics: ["enrollments"], group_by: "company", period: { from: "2026-05", to: "2026-10" } }],
  ["two money metrics", { metrics: ["net_revenue", "received_payments"], group_by: "company", period: { last_months: 6 } }],
  ["two count metrics", { metrics: ["enrollments", "ended"], group_by: "place", period: { last_months: 6 } }],
  ["segmented", { metrics: ["net_revenue"], group_by: "month", segment_by: "company", period: { last_months: 6 } }],
  ["filtered", { metrics: ["revenue"], group_by: "product", filters: [{ key: "company_id", op: "in", value: [1, 2] }], period: { last_months: 3 } }],
  ["total", { metrics: ["royalties"], group_by: "company", period: { last_months: 3 }, range_mode: "total" }],
  ["average", { metrics: ["unpaid_debt"], group_by: "company", period: { last_months: 3 }, range_mode: "average" }],
  ["sessions", { metrics: ["sessions"], group_by: "month", period: { last_months: 3 } }],
  ["per_month", { metrics: ["net_revenue"], group_by: "company", period: { last_months: 3 }, range_mode: "per_month" }],
];

describe("what MCP writes is what the app accepts", () => {
  for (const type of CHART_TYPES) {
    for (const [name, query] of REPRESENTATIVE) {
      const refused = chartRuleProblem(query, type);
      if (refused) continue; // MCP never writes these; covered by the next block
      it(`${type} / ${name}`, () => {
        const w = toStoredWidget(query, type as ChartTypeInput, "T", "11111111-1111-4111-8111-111111111111", "2026-11-24T10:00:00.000Z");
        expect(appAccepts(JSON.parse(JSON.stringify(w)))).toBe(true);
      });
    }
  }

  it("at least one definition per chart type reaches the app check", () => {
    for (const type of CHART_TYPES) {
      expect(REPRESENTATIVE.some(([, q]) => !chartRuleProblem(q, type))).toBe(true);
    }
  });
});

describe("everything chartRuleProblem refuses, the app refuses too", () => {
  const BAD: Array<[string, ChartQuery, ChartTypeInput]> = [
    ["pie, two metrics", { metrics: ["net_revenue", "revenue"], group_by: "company", period: { last_months: 3 } }, "pie"],
    ["kpi, two metrics", { metrics: ["net_revenue", "revenue"], group_by: "company", period: { last_months: 3 } }, "kpi"],
    ["pie with segment_by", { metrics: ["net_revenue"], group_by: "company", segment_by: "month", period: { last_months: 3 } }, "pie"],
    ["kpi with segment_by", { metrics: ["net_revenue"], group_by: "company", segment_by: "month", period: { last_months: 3 } }, "kpi"],
    ["segment_by = group_by", { metrics: ["net_revenue"], group_by: "month", segment_by: "month", period: { last_months: 3 } }, "bar"],
    ["stacked money + count", { metrics: ["net_revenue", "enrollments"], group_by: "company", period: { last_months: 3 } }, "stacked_bar"],
    ["pie per_month", { metrics: ["net_revenue"], group_by: "company", period: { last_months: 3 }, range_mode: "per_month" }, "pie"],
    ["kpi per_month", { metrics: ["net_revenue"], group_by: "company", period: { last_months: 3 }, range_mode: "per_month" }, "kpi"],
    ["per_month with segment_by", { metrics: ["net_revenue"], group_by: "company", segment_by: "place", period: { last_months: 3 }, range_mode: "per_month" }, "bar"],
  ];

  for (const [name, query, type] of BAD) {
    it(name, () => {
      expect(chartRuleProblem(query, type)).not.toBeNull();
      const w = toStoredWidget(query, type, undefined, "11111111-1111-4111-8111-111111111111", "2026-11-24T10:00:00.000Z");
      expect(appAccepts(JSON.parse(JSON.stringify(w)))).toBe(false);
    });
  }

});

describe("metric vocabulary", () => {
  it("APP_METRICS equals the app's metric table", () => {
    expect([...APP_METRICS].sort()).toEqual(Object.keys(APP_UNITS).sort());
  });

  it("every metric's money flag matches the app's currency unit", () => {
    for (const k of Object.keys(APP_UNITS)) {
      expect(METRICS[k as MetricKey].money, k).toBe(APP_UNITS[k] === "currency");
    }
  });

  it("stacked_bar: chartRuleProblem and the app agree on every metric pair", () => {
    const keys = Object.keys(APP_UNITS);
    for (const a of keys) {
      for (const b of keys) {
        const query: ChartQuery = { metrics: a === b ? [a] : [a, b], group_by: "company", period: { last_months: 3 } } as ChartQuery;
        const w = toStoredWidget(query, "stacked_bar", undefined, "11111111-1111-4111-8111-111111111111", "2026-11-24T10:00:00.000Z");
        const mcpAccepts = chartRuleProblem(query, "stacked_bar") === null;
        expect(mcpAccepts, `${a}+${b}`).toBe(appAccepts(JSON.parse(JSON.stringify(w))));
      }
    }
  });
});
