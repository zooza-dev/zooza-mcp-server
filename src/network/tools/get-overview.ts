import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { companyName, toCompanyId } from "../companies.js";
import {
  configuredMetrics,
  metricInfo,
  notTracked,
  rowValues,
  sumAcrossCompanies,
  totalsNotes,
  type MetricKey,
} from "../metrics.js";
import {
  currentMonth,
  fetchNetworkReport,
  monthsEndingAt,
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
  monthField,
  NO_INVENTED_NUMBERS,
  roleFor,
} from "./report-common.js";

// network_get_overview — the month's figures across the network's companies (spec
// ZMCP-20261123-001 §6; research network_get_overview.md). `report=overview` reads
// `network_company_month` (api-v1 `class/Network/Report.php:178-220`): one row per
// company that has report data, with the network's configured metric columns only.

export const networkGetOverviewTitle = "Network overview for a month";

export const networkGetOverviewDescription =
  "The network's figures for one month: one row per company (the HQ's own row labelled), network totals, " +
  "how many of the network's companies have data, currency and lead metric. Only the metrics this network " +
  "tracks are returned — list the others as \"not tracked for this network\", never as 0. Use for \"how is " +
  "the network doing\", \"this month's numbers\", \"totals\". by_place adds per-place rows.";

export const networkGetOverviewInputSchema = {
  company_id: hqCompanyIdField,
  month: monthField,
  by_place: z
    .boolean()
    .optional()
    .describe("Also return rows per place (venue). Totals stay per company."),
};

const inputSchema = z.object(networkGetOverviewInputSchema);

export interface OverviewDeps {
  fetcher?: ReportFetcher;
  now?: Date;
}

type Obj = Record<string, unknown>;

/** Shapes one month's overview. Pure. Exported for tests. */
export function summariseOverview(report: NetworkReport, hq: NetworkHq) {
  const rows = report.data;
  const metrics = configuredMetrics(rows);
  const lead = report.lead_metric && metrics.includes(report.lead_metric) ? report.lead_metric : null;
  const companies = rows
    .map((r) => {
      const id = toCompanyId(r.company_id);
      return {
        company_id: id,
        name: id !== null ? companyName(hq, id, r.company_name) : String(r.company_name ?? "unknown company"),
        ...(id !== null ? roleFor(hq, id) : {}),
        values: rowValues(r, metrics),
      };
    })
    .sort((a, b) => {
      if (lead) {
        const av = a.values[lead];
        const bv = b.values[lead];
        if (av !== bv) return bv === null ? -1 : av === null ? 1 : bv - av;
      }
      return a.name.localeCompare(b.name);
    });
  const withData = new Set(companies.map((c) => c.company_id).filter((id): id is number => id !== null));
  const without = hq.companies.filter((c) => !withData.has(c.id)).map((c) => ({ company_id: c.id, name: c.name }));
  return {
    metrics,
    lead,
    companies,
    totals: sumAcrossCompanies(rows, metrics),
    companies_with_data: withData.size,
    companies_in_network: hq.companies.length,
    companies_without_data: without,
  };
}

function placeRows(report: NetworkReport, hq: NetworkHq, metrics: readonly MetricKey[]) {
  return report.data.map((r: Obj) => {
    const id = toCompanyId(r.company_id);
    return {
      company_id: id,
      company_name: id !== null ? companyName(hq, id, r.company_name) : String(r.company_name ?? ""),
      place_id: toCompanyId(r.place_id),
      place_name: typeof r.place_name === "string" ? r.place_name : null,
      place_city: typeof r.place_city === "string" && r.place_city !== "" ? r.place_city : null,
      values: rowValues(r, metrics),
    };
  });
}

export async function runNetworkGetOverview(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: OverviewDeps = {},
): Promise<ToolResult> {
  const parsed = inputSchema.safeParse(rawArgs);
  if (!parsed.success) return invalidInput(parsed.error);
  const now = deps.now ?? new Date();
  const month = parseMonth(parsed.data.month, now);
  if ("error" in month) return errorResult(month.error);
  const byPlace = parsed.data.by_place === true;

  const [companyLens, placeLens] = await Promise.all([
    fetchNetworkReport(ctx.auth, hq, { view: "overview", year: month.year, month: month.month }, deps.fetcher),
    byPlace
      ? fetchNetworkReport(ctx.auth, hq, { view: "overview", year: month.year, month: month.month, places: true }, deps.fetcher)
      : Promise.resolve(null),
  ]);
  if (!companyLens.ok) return errorResult(companyLens.error);
  if (placeLens && !placeLens.ok) return errorResult(placeLens.error);

  return jsonResult(buildOverviewPayload(companyLens.report, placeLens?.ok ? placeLens.report : null, hq, month, currentMonth(now)));
}

/** Exported for tests. */
export function buildOverviewPayload(
  report: NetworkReport,
  places: NetworkReport | null,
  hq: NetworkHq,
  month: YearMonth,
  current: YearMonth,
): Record<string, unknown> {
  const s = summariseOverview(report, hq);
  const head = {
    view: "overview",
    month: month.label,
    hq: { company_id: hq.company_id, name: hq.company_name },
    currency: report.currency,
    companies_in_network: s.companies_in_network,
    freshness: freshnessNote(month, current),
  };
  if (s.companies.length === 0) {
    const prev = monthsEndingAt(month, 2)[0];
    return {
      ...head,
      companies_with_data: 0,
      coverage: `No company has report data for ${month.label}.`,
      companies: [],
      note:
        month.label === current.label
          ? `Nothing computed for ${month.label} yet. Offer the previous month (${prev.label}) instead; do not show zeros.`
          : `No report data for ${month.label}. Say so plainly; do not show zeros.`,
    };
  }
  return {
    ...head,
    lead_metric: s.lead ? metricInfo(s.lead) : null,
    metrics: s.metrics.map(metricInfo),
    not_tracked_for_this_network: notTracked(s.metrics),
    companies_with_data: s.companies_with_data,
    coverage: `${s.companies_with_data} of ${s.companies_in_network} companies have data for ${month.label}.`,
    companies: s.companies,
    totals: s.totals,
    totals_notes: totalsNotes(s.metrics),
    ...(s.companies_without_data.length > 0 ? { companies_without_data: s.companies_without_data } : {}),
    ...(places
      ? {
          places: placeRows(places, hq, s.metrics),
          places_note:
            "Per-place rows leave out registrations without a place, so they do not add up to the company totals. " +
            "Network totals above are per company.",
        }
      : {}),
    guidance: NO_INVENTED_NUMBERS,
  };
}
