import { withCompany } from "../auth/session-store.js";
import type { ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError, zoozaFetch, type ZoozaRequestOptions } from "../zooza.js";
import type { ChartQuery } from "./dashboard/widget-schema.js";
import { NETWORK_SCOPE_HEADERS } from "./headship.js";
import type { NetworkHq } from "./types.js";

// `POST /v1/network/chart` (handoff franchise-app-to-api-v1-20261102-001), built in api-v1
// `class/Network/Chart.php` (request/response shape in its header, :18-24) and routed by
// `class/Zooza/Responses/Network.php` post_chart (HQ-only). This module is the ONLY place
// that knows that request/response shape: tools work with ChartRequest / ChartData below.
//
// Hard rule (widget contract + spec §10): MCP never aggregates, sums, derives or averages
// numbers. Values, labels and per-metric meta are passed through exactly as returned —
// the same numbers the Network-app dashboard renders from the same request body.

export interface ChartRequest {
  metrics: string[];
  group_by: ChartQuery["group_by"];
  segment_by?: ChartQuery["segment_by"];
  filters: NonNullable<ChartQuery["filters"]>;
  /** Fixed period: concrete months. */
  period_from?: string;
  period_to?: string;
  /** Relative period: the endpoint resolves "current month" (no company timezone in Zooza). */
  last_months?: number;
  range_mode?: ChartQuery["range_mode"];
}

export interface ChartRow {
  group: string;
  segment: string | null;
  metric: string;
  /** Exactly as returned (money arrives as decimal strings). */
  value: number | string | null;
}

export interface ChartMetricMeta {
  metric: string;
  label: string | null;
  /** flow = summed over months, stock = last snapshot — as the endpoint states it. */
  aggregation: string | null;
  /** Range rule for stock metrics, if stated (handoff 2026-11-23 franchise-app (2) §3). */
  range_agg: string | null;
  unit: string | null;
  currency: string | null;
}

export interface ChartData {
  rows: ChartRow[];
  group_labels: Record<string, string>;
  segment_labels: Record<string, string>;
  metrics: ChartMetricMeta[];
  currency: string | null;
  as_of: string | null;
  /** Months of the range that are not complete yet ("YYYY-MM"); [] when none
   *  (api-v1 `Chart.php:867` always sends a list). */
  partial: string[];
  /** Months the endpoint actually used, as reported (null if not reported). */
  period_from: string | null;
  period_to: string | null;
}

export type ChartOutcome = { ok: true; data: ChartData } | { ok: false; error: string };

export type ChartFetcher = (auth: ZoozaAuth, path: string, options: ZoozaRequestOptions) => Promise<unknown>;

const defaultFetcher: ChartFetcher = (auth, path, options) => zoozaFetch<unknown>(path, options, auth);

export const CHART_PATH = "/network/chart";

/** Chart query → request body. A relative period is sent as `last_months`, never resolved here. */
export function buildChartRequest(def: ChartQuery): ChartRequest {
  const period = def.period;
  return {
    metrics: [...def.metrics],
    group_by: def.group_by,
    ...(def.segment_by ? { segment_by: def.segment_by } : {}),
    filters: def.filters ? def.filters.map((f) => ({ ...f })) : [],
    ...("last_months" in period
      ? { last_months: period.last_months }
      : { period_from: period.from, period_to: period.to }),
    ...(def.range_mode ? { range_mode: def.range_mode } : {}),
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null =>
  typeof v === "string" && v !== "" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : null;

function passValue(v: unknown): number | string | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") return v;
  return null;
}

function labelMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isObj(v)) for (const [k, l] of Object.entries(v)) if (typeof l === "string") out[k] = l;
  return out;
}

function metaList(v: unknown): ChartMetricMeta[] {
  if (!isObj(v)) return [];
  return Object.entries(v)
    .filter((e): e is [string, Obj] => isObj(e[1]))
    .map(([metric, e]) => ({
      metric,
      label: str(e.label),
      aggregation: str(e.aggregation),
      range_agg: str(e.range_agg),
      unit: str(e.unit),
      currency: str(e.currency),
    }));
}

/**
 * Response adapter for the shape api-v1 returns (`class/Network/Chart.php:20-24`):
 *
 *   { series: [{group, segment?, metric, value}],
 *     labels: { group: {key: label}, segment: {key: label} },
 *     meta:   { metrics: {metric: {label?, aggregation, range_agg?, unit, currency?}},
 *               currency, as_of, partial, period_from, period_to } }
 *
 * No alias guessing: when api-v1 changes the shape, this function changes. Returns null
 * when the body carries no `series` at all — what an api-v1 without the route answers (an
 * unmatched POST under `network` leaves the response empty, `Network.php:351-427`), so it
 * reads as "not available", never as "no data".
 */
export function parseChartResponse(body: unknown): ChartData | null {
  if (!isObj(body) || !Array.isArray(body.series)) return null;
  const meta = isObj(body.meta) ? body.meta : {};
  const labels = isObj(body.labels) ? body.labels : {};
  const rows: ChartRow[] = [];
  for (const r of body.series) {
    if (!isObj(r)) continue;
    const group = str(r.group);
    const metric = str(r.metric);
    if (group === null || metric === null) continue;
    rows.push({ group, segment: str(r.segment), metric, value: passValue(r.value) });
  }
  const partial = Array.isArray(meta.partial) ? meta.partial.filter((p): p is string => typeof p === "string") : [];
  return {
    rows,
    group_labels: labelMap(labels.group),
    segment_labels: labelMap(labels.segment),
    metrics: metaList(meta.metrics),
    currency: str(meta.currency),
    as_of: str(meta.as_of),
    partial,
    period_from: str(meta.period_from),
    period_to: str(meta.period_to),
  };
}

export const CHARTS_NOT_AVAILABLE =
  "charts_not_available: this Zooza server does not offer network charts yet (the chart endpoint is still being " +
  "built). Tell the user charts are coming with the Network-app dashboards; meanwhile offer the matching report " +
  "tool's table. Do NOT build a chart from report results.";

function mapError(err: unknown, hq: NetworkHq): ChartOutcome {
  if (err instanceof ZoozaApiError) {
    if (err.status === 404) return { ok: false, error: CHARTS_NOT_AVAILABLE };
    if (err.responseText.includes("low_permissions")) {
      return {
        ok: false,
        error:
          `Zooza refused the network chart for HQ company ${hq.company_name}: the user no longer has network access there ` +
          "(Manage Network permission or HQ role). Ask them to call whoami again.",
      };
    }
    if (err.status >= 500) {
      return {
        ok: false,
        error: `Zooza could not compute this chart (server error, HTTP ${err.status}). Do NOT substitute numbers from other tools.`,
      };
    }
    return { ok: false, error: `Zooza rejected the chart request. (Detail: ${err.humanMessage})` };
  }
  const detail = err instanceof Error ? err.message : String(err);
  return { ok: false, error: `Could not reach Zooza for the chart. Try again in a moment. (Detail: ${detail})` };
}

/** Calls the chart endpoint as the HQ company. Never throws. */
export async function fetchNetworkChart(
  auth: ZoozaAuth,
  hq: NetworkHq,
  req: ChartRequest,
  fetcher: ChartFetcher = defaultFetcher,
): Promise<ChartOutcome> {
  let body: unknown;
  try {
    body = await fetcher(withCompany(auth, hq.company_id), CHART_PATH, {
      method: "POST",
      body: req,
      headers: { ...NETWORK_SCOPE_HEADERS },
    });
  } catch (err) {
    return mapError(err, hq);
  }
  const data = parseChartResponse(body);
  if (!data) return { ok: false, error: CHARTS_NOT_AVAILABLE };
  return { ok: true, data };
}
