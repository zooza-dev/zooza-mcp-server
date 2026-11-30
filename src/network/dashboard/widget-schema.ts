import { z } from "zod";
import { METRICS, METRIC_KEYS, type MetricKey } from "../metrics.js";

// Two shapes live here.
//
// 1. The chart QUERY (`chartQuerySchema`): what the chat-facing chart tools take and what
//    POST /network/chart is built from (`last_months`, `kpi`, …). Unchanged for the model.
// 2. The STORED widget (`StoredWidget`): what MCP writes into `config.page.widgets`.
//    It is the Network app's own stored shape, so the app reads it without any reshaping.
//    Source of truth: franchise-app `src/dashboard/widgets.ts` parseWidget (:139-233),
//    `types.ts`, `period.ts`, `metrics.ts` (branch feature-dashboard-chart-endpoint).
//    `toStoredWidget` is the ONLY place the query → stored mapping lives.
//
// Plus the view-level rules: 40 widgets per view, whole `config` ≤ 64 KB, never write when
// the stored `page.widgets_version` is newer. Widgets already stored in the old contract
// shape are never read field by field here — MCP only counts them — and are appended to
// untouched.

/** app `types.ts:23` DASHBOARD_WIDGETS_VERSION. */
const WIDGETS_VERSION = 1;
/** app `types.ts:26` MAX_DASHBOARD_WIDGETS. */
export const MAX_WIDGETS_PER_VIEW = 40;
/** api-v1 `View::CONFIG_MAX_BYTES` (`class/View.php:43`), checked as strlen(json_encode()) at `:826`. */
export const CONFIG_MAX_BYTES = 65536;

/** app `widgets.ts:32`. */
export const DIMENSIONS = ["company", "place", "product", "month"] as const;
const FILTER_KEYS = ["company_id", "place_id", "product_code"] as const;
const FILTER_OPS = ["eq", "in"] as const;
/** Chart types the chat tools accept (`kpi` is stored as the app's `card`). */
export const CHART_TYPES = ["bar", "stacked_bar", "line", "area", "pie", "kpi"] as const;
/** app `widgets.ts:33`. */
export const RANGE_MODES = ["total", "average", "per_month"] as const;
/**
 * Metrics the Network app's dashboard knows (`metrics.ts:19-32` DASHBOARD_METRICS); any other
 * metric makes the app show the widget as unsupported (`widgets.ts:149-150`). The app now knows
 * every METRIC_KEY (incl. `sessions`); the contract test compares this with the app's table.
 */
export const APP_METRICS = METRIC_KEYS;
export const MAX_METRICS = 8;
export const TITLE_MAX = 200;
/**
 * Position MCP writes: half width, top-level x/w/h like the app stores it (`types.ts:100-104`).
 * No `y`: the app sorts a widget without y below everything and compaction pulls it up
 * (`widgets.ts:38-40`, `:61`). h 12 = the app's own batch height (`widgets.ts:354`).
 */
export const WIDGET_LAYOUT = { x: 0, w: 12, h: 12 } as const;

const YM = /^\d{4}-(0[1-9]|1[0-2])$/;
const scalar = z.union([z.string(), z.number().int()]);

export const filterSchema = z
  .object({
    key: z.enum(FILTER_KEYS),
    op: z.enum(FILTER_OPS),
    value: z.union([scalar, z.array(scalar).min(1)]),
  })
  .strict();

/** Longest chart period, relative or fixed (api-v1 `class/Network/Chart.php:19`: last_months 1–24). */
const PERIOD_MAX_MONTHS = 24;

/** "YYYY-MM" → month index (year * 12 + month - 1). Only call on a YM-valid string. */
export function ymIndex(label: string): number {
  return Number(label.slice(0, 4)) * 12 + Number(label.slice(5, 7)) - 1;
}

const fixedRange = <T extends { from: string; to: string }>(s: z.ZodType<T, z.ZodTypeDef, unknown>) =>
  s
    .refine((p) => p.from <= p.to, { message: "from must not be after to" })
    .refine((p) => ymIndex(p.to) - ymIndex(p.from) + 1 <= PERIOD_MAX_MONTHS, {
      message: `a chart covers at most ${PERIOD_MAX_MONTHS} months`,
    });

// ─── Chart query (chat-facing input) ──────────────────────────────────────────

/** Period as the chart tools take it. */
export const periodSchema = z.union([
  z.object({ last_months: z.number().int().min(1).max(PERIOD_MAX_MONTHS) }).strict(),
  fixedRange(z.object({ from: z.string().regex(YM), to: z.string().regex(YM) }).strict()),
]);

/** The chart query — chat-facing shape, also the body POST /network/chart is built from. */
export const chartQuerySchema = z
  .object({
    metrics: z.array(z.string()).min(1).max(MAX_METRICS),
    group_by: z.enum(DIMENSIONS),
    segment_by: z.enum(DIMENSIONS).optional(),
    filters: z.array(filterSchema).optional(),
    period: periodSchema,
    range_mode: z.enum(RANGE_MODES).optional(),
  })
  .strict();

export type ChartQuery = z.infer<typeof chartQuerySchema>;
export type ChartTypeInput = (typeof CHART_TYPES)[number];

// ─── Chart rules (app parseWidget) ────────────────────────────────────────────

const SINGLE_NUMBER = new Set<string>(["pie", "kpi"]);

/**
 * Why a chart query breaks one of the app's chart rules (one sentence, no final period), or null. Rules 6–10 of
 * parseWidget (`widgets.ts:173-197`), checked on the chat-facing query (`kpi` = the app's `card`).
 */
export function chartRuleProblem(def: ChartQuery, chartType: ChartTypeInput): string | null {
  const single = SINGLE_NUMBER.has(chartType);
  // :173-176 — segment_by is a second split, never the same as group_by.
  if (def.segment_by !== undefined && def.segment_by === def.group_by) {
    return "segment_by must differ from group_by";
  }
  // :179-181 — a pie slice / KPI figure is ONE number: one metric, no segment_by.
  if (single && def.metrics.length > 1) return `A ${chartType} chart shows one metric; pick one, or use bar / line`;
  if (single && def.segment_by !== undefined) return `A ${chartType} chart cannot have segment_by; drop it, or use bar / line`;
  // :183-185 — a stack adds its segments, so they must share one unit (money vs count).
  if (chartType === "stacked_bar" && new Set(def.metrics.map((m) => METRICS[m as MetricKey]?.money ?? false)).size > 1) {
    return "A stacked_bar chart cannot mix money and count metrics; use bar or split it into two charts";
  }
  // :192-197 — per_month splits the chart by month (as its segment): not with a single-number
  // chart, nor with another segment_by (api-v1 Chart.php refuses that pair as well).
  if (def.range_mode === "per_month" && single) return `range_mode per_month cannot go with a ${chartType} chart`;
  if (def.range_mode === "per_month" && def.segment_by !== undefined) {
    return "range_mode per_month already splits the chart by month; it cannot go with segment_by";
  }
  return null;
}

// ─── Stored widget (what MCP writes; = the app's shape) ───────────────────────

/**
 * One stored chart widget. App keys (`widgets.ts:42` WIDGET_KEYS) plus `source` and
 * `created_at`, which the app keeps as unknown fields and writes back (`:154-162`, `:269-275`).
 * `kpi` is stored as the app's `card` (`types.ts:36`).
 */
export interface StoredWidget {
  id: string;
  kind: "chart";
  title?: string;
  x: number;
  w: number;
  h: number;
  source: "mcp";
  created_at: string;
  definition: {
    metrics: string[];
    group_by: ChartQuery["group_by"];
    segment_by?: ChartQuery["group_by"];
    filters?: NonNullable<ChartQuery["filters"]>;
    period: { kind: "relative"; months: number } | { kind: "fixed"; from: string; to: string };
    chart_type: Exclude<ChartTypeInput, "kpi"> | "card";
    range_mode?: NonNullable<ChartQuery["range_mode"]>;
  };
}

/**
 * Chart query + chart type → the widget MCP stores (app shape). The only place this mapping
 * lives.
 */
export function toStoredWidget(
  query: ChartQuery,
  chartType: ChartTypeInput,
  title: string | undefined,
  id: string,
  nowIso: string,
): StoredWidget {
  const p = query.period;
  return {
    id,
    kind: "chart",
    // app shows a generated title when it is missing or blank (`widgets.ts:163`).
    ...(title !== undefined && title.trim() !== "" ? { title } : {}),
    // Top-level position like the app's own widgets; no y (see WIDGET_LAYOUT).
    ...WIDGET_LAYOUT,
    source: "mcp",
    created_at: nowIso,
    definition: {
      metrics: [...query.metrics],
      group_by: query.group_by,
      ...(query.segment_by !== undefined ? { segment_by: query.segment_by } : {}),
      ...(query.filters && query.filters.length > 0 ? { filters: query.filters.map((f) => ({ ...f })) } : {}),
      // app `types.ts:47-49`: relative {months, offset?} / fixed {from, to}. No offset —
      // last_months always ends with the current month.
      period: "last_months" in p ? { kind: "relative", months: p.last_months } : { kind: "fixed", from: p.from, to: p.to },
      // chart_type sits in the definition (`widgets.ts:170`); `kpi` is the app's `card` (`types.ts:36`).
      chart_type: chartType === "kpi" ? "card" : chartType,
      ...(query.range_mode !== undefined ? { range_mode: query.range_mode } : {}),
    },
  };
}

/**
 * Byte length api-v1 measures: `strlen(json_encode($config))` (`class/View.php:826`).
 * PHP's default json_encode escapes "/" as "\/" and every non-ASCII UTF-16 unit as
 * "\uXXXX" (6 bytes), so it is LONGER than JSON.stringify's UTF-8 — measure the PHP way
 * or a config that fits here can still be refused upstream.
 */
export function phpJsonLength(value: unknown): number {
  const js = JSON.stringify(value) ?? "";
  let n = 0;
  for (let i = 0; i < js.length; i++) {
    const c = js.charCodeAt(i);
    if (c === 0x2f) n += 2; // "/" → "\/"
    else if (c > 0x7f) n += 6; // each UTF-16 unit → \uXXXX
    else n += 1;
  }
  return n;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** `page` of a stored config. api-v1 round-trips an empty object as `[]` (PHP json), so [] = {}. */
function pageOf(config: Obj): Obj {
  const p = config.page;
  if (isObj(p)) return p;
  return {};
}

export interface ViewWidgetsState {
  widgets_version: number | null;
  widgets: unknown[];
}

/** A numeric string ("2") counts as that number; any other non-number is unknown (null). */
function versionOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function widgetsState(config: unknown): ViewWidgetsState {
  const page = isObj(config) ? pageOf(config) : {};
  const v = page.widgets_version;
  return {
    widgets_version: versionOf(v),
    widgets: Array.isArray(page.widgets) ? page.widgets : [],
  };
}

/** Shown when an existing view has no stored `page.widgets` array: the Network app then renders
 *  its own code-defined default widgets, which MCP cannot reproduce — writing `[widget]` would
 *  make them vanish. */
export const NO_WIDGETS_ARRAY_MESSAGE =
  "This dashboard still shows the Network app's default charts; adding here would replace them. " +
  "Save to a new dashboard, or customise this one in the Network app first.";

/** True when the stored config has a `page.widgets` array (the only valid append target). */
export function hasWidgetsArray(config: unknown): boolean {
  return isObj(config) && Array.isArray(pageOf(config).widgets);
}

/** Why a view cannot take one more widget, or null when it can. Checks the view caps
 *  on the config AS IT WILL BE WRITTEN. */
export function checkAppend(config: unknown, widget: StoredWidget): string | null {
  if (!isObj(config)) return "This dashboard's stored settings are not readable, so nothing can be added to it safely.";
  if (!hasWidgetsArray(config)) return NO_WIDGETS_ARRAY_MESSAGE;
  const state = widgetsState(config);
  const rawVersion = pageOf(config).widgets_version;
  const unreadableVersion = rawVersion !== undefined && rawVersion !== null && state.widgets_version === null;
  if (unreadableVersion || (state.widgets_version !== null && state.widgets_version > WIDGETS_VERSION)) {
    return (
      `This dashboard was saved by a newer Network app (widgets version ${state.widgets_version ?? JSON.stringify(rawVersion)}; this assistant ` +
      `knows version ${WIDGETS_VERSION}). Nothing was changed — add the chart in the Network app, or pick another dashboard.`
    );
  }
  if (state.widgets.length >= MAX_WIDGETS_PER_VIEW) {
    return `This dashboard already has ${state.widgets.length} widgets (the limit is ${MAX_WIDGETS_PER_VIEW}). Pick another dashboard or a new one.`;
  }
  return sizeProblem(appendWidget(config, widget));
}

/** Why a brand-new dashboard holding just this widget cannot be stored, or null. */
export function checkNewDashboard(widget: StoredWidget): string | null {
  return sizeProblem(newDashboardConfig(widget));
}

function sizeProblem(config: Obj): string | null {
  const size = phpJsonLength(config);
  if (size <= CONFIG_MAX_BYTES) return null;
  return `Adding this chart would make the dashboard's settings ${size} bytes, over Zooza's ${CONFIG_MAX_BYTES}-byte limit. Pick another dashboard or a new one.`;
}

/** New config with the widget appended to `page.widgets`; every other key untouched.
 *  Throws when the view has no `page.widgets` array (see NO_WIDGETS_ARRAY_MESSAGE) — callers
 *  check `checkAppend` / `hasWidgetsArray` first. */
export function appendWidget(config: Obj, widget: StoredWidget): Obj {
  const page = pageOf(config);
  const widgets = page.widgets;
  if (!Array.isArray(widgets)) throw new Error(NO_WIDGETS_ARRAY_MESSAGE);
  return {
    ...config,
    page: { ...page, widgets_version: WIDGETS_VERSION, widgets: [...widgets, widget] },
  };
}

/** Config for a brand-new dashboard view holding one widget. `kind` must be a
 *  `View_Kind` value (`class/Enums/View_Kind.php`: table | chart) — a dashboard of charts is `chart`. */
export function newDashboardConfig(widget: StoredWidget): Obj {
  return { kind: "chart", config_version: 1, page: { widgets_version: WIDGETS_VERSION, widgets: [widget] } };
}
