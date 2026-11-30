import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { companyName, toCompanyId } from "../companies.js";
import { isMetricKey, metricInfo, METRICS, sumAcrossCompanies, unknownMetricMessage, type MetricKey } from "../metrics.js";
import {
  currentMonth,
  fetchNetworkReport,
  parseMonth,
  type NetworkReport,
  type ReportFetcher,
  type YearMonth,
} from "../report-client.js";
import type { NetworkHq } from "../types.js";
import {
  errorResult,
  freshnessNote,
  hqCompanyIdField,
  invalidInput,
  jsonResult,
  metricField,
  monthField,
  NO_INVENTED_NUMBERS,
  roleFor,
  sevenMonthWindow,
  windowSeries,
} from "./report-common.js";

// network_compare_units — one metric across the network's companies over a 7-month
// window (spec ZMCP-20261123-001 §6). `report=metric_unit` (api-v1
// `class/Network/Report.php:401-487`): SUM(metric) over products per company × month,
// months month−6 … month. Any catalogue metric works here — reports computes every
// metric for every network (`network_report.py:46-60`); only overview/drilldowns are
// limited to the network's configured columns.

export const networkCompareUnitsTitle = "Compare the network's companies on one metric";

export const networkCompareUnitsDescription =
  "Ranks the network's companies on ONE metric, with each company's value for the last 7 months. " +
  "Use for \"who's doing best / worst\", \"top 5 by revenue\", \"compare companies\": sort=bottom for the weakest. " +
  "Companies with no data are listed separately, not ranked as 0.";

export const networkCompareUnitsInputSchema = {
  company_id: hqCompanyIdField,
  metric: metricField.describe(
    "Metric to compare. Money: revenue (charged), net_revenue, received_payments, royalties, unpaid_debt. " +
      "Snapshots: enrollments (active), cancellations, unpaid_enrollments.",
  ),
  month: monthField.describe('Last month of the 7-month window, YYYY-MM. Default: current month.'),
  sort: z.enum(["top", "bottom"]).optional().describe("top = highest first (default), bottom = lowest first."),
  limit: z.number().int().min(1).max(50).optional().describe("How many companies to return. Default 10."),
  rank_by: z
    .enum(["month", "window"])
    .optional()
    .describe("Rank on the last month's value (default) or the whole 7-month window."),
  exclude_hq: z.boolean().optional().describe("Leave the HQ's own company out of the ranking."),
};

const inputSchema = z.object(networkCompareUnitsInputSchema);

export interface CompareDeps {
  fetcher?: ReportFetcher;
  now?: Date;
}

type Obj = Record<string, unknown>;

export interface CompareOptions {
  metric: MetricKey;
  sort: "top" | "bottom";
  limit: number;
  rank_by: "month" | "window";
  exclude_hq: boolean;
}

/** Pure shaping of a metric_unit response. Exported for tests. */
export function buildComparePayload(
  report: NetworkReport,
  hq: NetworkHq,
  end: YearMonth,
  current: YearMonth,
  opts: CompareOptions,
): Record<string, unknown> {
  const months = sevenMonthWindow(end);
  const key = opts.metric;

  const all = report.data.map((r: Obj) => {
    const id = toCompanyId(r.company_id);
    return {
      company_id: id,
      name: id !== null ? companyName(hq, id, r.company_name) : String(r.company_name ?? "unknown company"),
      ...(id !== null ? roleFor(hq, id) : {}),
      ...windowSeries(r, key, months),
    };
  });

  const candidates = opts.exclude_hq ? all.filter((c) => c.company_id !== hq.company_id) : all;
  const basis = (c: (typeof all)[number]) => (opts.rank_by === "window" ? c.window_value : c.latest);
  const ranked = candidates.filter((c) => basis(c) !== null);
  ranked.sort((a, b) => {
    const d = (basis(a) as number) - (basis(b) as number);
    return opts.sort === "top" ? -d : d;
  });
  const shown = ranked.slice(0, opts.limit).map((c, i) => ({ rank: i + 1, ...c }));
  const noValue = candidates.filter((c) => basis(c) === null).map((c) => c.name);
  const withData = new Set(all.map((c) => c.company_id).filter((id): id is number => id !== null));
  const neverReported = hq.companies
    .filter((c) => !withData.has(c.id) && !(opts.exclude_hq && c.id === hq.company_id))
    .map((c) => c.name);

  const monthTotals = Object.fromEntries(
    months.map((m) => [m, sumAcrossCompanies(all.map((c) => ({ [key]: c.series[m] })), [key])[key]]),
  );

  const notes: string[] = [];
  if (key === "instructors") {
    notes.push(
      "Instructors here are summed over products per company, so a company's figure over-counts instructors who teach several products — treat it as an upper bound.",
    );
  }
  if (METRICS[key].kind === "stock") {
    notes.push(`${METRICS[key].label} is a snapshot: the window value is the last month with data, not a sum.`);
  }

  return {
    view: "metric_unit",
    metric: metricInfo(key),
    currency: report.currency,
    months,
    window_aggregation: METRICS[key].kind === "flow" ? "sum of the 7 months" : "last month with data",
    sort: opts.sort,
    rank_by: opts.rank_by === "window" ? "7-month window value" : `value in ${end.label}`,
    ...(opts.exclude_hq ? { excluded: "HQ's own company" } : {}),
    companies_in_network: hq.companies.length,
    coverage: `${withData.size} of ${hq.companies.length} companies have ${METRICS[key].label} data in ${months[0]} – ${months[months.length - 1]}.`,
    ranked_count: ranked.length,
    companies: shown,
    ...(ranked.length > shown.length ? { more: `Showing ${shown.length} of ${ranked.length} ranked companies.` } : {}),
    ...(noValue.length > 0 ? { companies_without_value_for_ranking: noValue } : {}),
    ...(neverReported.length > 0 ? { companies_without_data: neverReported } : {}),
    network_total_by_month: monthTotals,
    ...(notes.length > 0 ? { notes } : {}),
    freshness: freshnessNote(end, current),
    guidance: NO_INVENTED_NUMBERS,
  };
}

export async function runNetworkCompareUnits(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: CompareDeps = {},
): Promise<ToolResult> {
  const raw = (rawArgs ?? {}) as Obj;
  if (raw.metric === undefined || raw.metric === null || raw.metric === "") {
    return errorResult("metric is required — pick the one metric to compare companies on, e.g. net_revenue or enrollments.");
  }
  if (!isMetricKey(raw.metric)) return errorResult(unknownMetricMessage(raw.metric));
  const parsed = inputSchema.safeParse(rawArgs);
  if (!parsed.success) return invalidInput(parsed.error);
  const now = deps.now ?? new Date();
  const end = parseMonth(parsed.data.month, now);
  if ("error" in end) return errorResult(end.error);

  const res = await fetchNetworkReport(
    ctx.auth,
    hq,
    { view: "metric_unit", year: end.year, month: end.month, metric: parsed.data.metric },
    deps.fetcher,
  );
  if (!res.ok) return errorResult(res.error);

  return jsonResult(
    buildComparePayload(res.report, hq, end, currentMonth(now), {
      metric: parsed.data.metric,
      sort: parsed.data.sort ?? "top",
      limit: parsed.data.limit ?? 10,
      rank_by: parsed.data.rank_by ?? "month",
      exclude_hq: parsed.data.exclude_hq === true,
    }),
  );
}
