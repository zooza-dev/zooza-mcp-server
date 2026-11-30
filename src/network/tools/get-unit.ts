import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import type { CompanyRef } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { resolveUnitCompany, toCompanyId } from "../companies.js";
import { configuredMetrics, metricInfo, notTracked, rowValues, sumAcrossCompanies, type MetricKey } from "../metrics.js";
import {
  currentMonth,
  fetchNetworkReport,
  fetchProductCodes,
  parseMonth,
  productLabel,
  type NetworkReport,
  type ProductCodeRef,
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

// network_get_unit — one company's month, per product (SKU code) (spec ZMCP-20261123-001
// §6). `report=unit_drilldown` + `X-ZOOZA-NETWORK-COMPANY` (api-v1
// `class/Network/Report.php:228-270`), reading `network_company_product_month`. Rows are
// keyed by the course SKU code ("unknown" = courses without one; reports
// `metrics_calc.py:91`); names come from the network's product list.

export const networkGetUnitTitle = "One company's figures, by product";

export const networkGetUnitDescription =
  "One company of the network for one month, broken down by product (SKU code), with the company's totals. " +
  "Give the company by unit_company_id or by name (unit_name; ambiguous names return the matches to ask about). " +
  "Use for \"how is <company> doing\", \"drill into <company>\".";

export const networkGetUnitInputSchema = {
  company_id: hqCompanyIdField,
  unit_company_id: z.number().int().positive().optional().describe("Id of the company to look at (from network_find_units)."),
  unit_name: z.string().optional().describe("Or the company's name / part of it, e.g. \"Bratislava\"."),
  month: monthField,
  by_place: z.boolean().optional().describe("Split the product rows per place (venue)."),
};

const inputSchema = z.object(networkGetUnitInputSchema);

export interface UnitDeps {
  fetcher?: ReportFetcher;
  now?: Date;
}

type Obj = Record<string, unknown>;

/** Pure shaping of a unit_drilldown response. Exported for tests. */
export function buildUnitPayload(
  report: NetworkReport,
  products: Map<string, ProductCodeRef>,
  hq: NetworkHq,
  company: CompanyRef,
  month: YearMonth,
  current: YearMonth,
  byPlace: boolean,
): Record<string, unknown> {
  const rows = report.data;
  const head = {
    view: "unit_drilldown",
    month: month.label,
    company: { company_id: company.id, name: company.name, ...roleFor(hq, company.id) },
    currency: report.currency,
    freshness: freshnessNote(month, current),
  };
  if (rows.length === 0) {
    return {
      ...head,
      products: [],
      note: `${company.name} has no report data for ${month.label}. Say so plainly; do not show zeros.`,
    };
  }
  const metrics: MetricKey[] = configuredMetrics(rows);
  const lead = report.lead_metric && metrics.includes(report.lead_metric) ? report.lead_metric : null;
  const productRows = rows
    .map((r: Obj) => {
      const code = typeof r.product_code_id === "string" && r.product_code_id !== "" ? r.product_code_id : "unknown";
      return {
        sku_code: code,
        product: productLabel(code, products),
        ...(byPlace
          ? {
              place_id: toCompanyId(r.place_id),
              place_name: typeof r.place_name === "string" ? r.place_name : null,
            }
          : {}),
        values: rowValues(r, metrics),
      };
    })
    .sort((a, b) => {
      if (lead) {
        const av = a.values[lead];
        const bv = b.values[lead];
        if (av !== bv) return bv === null ? -1 : av === null ? 1 : bv - av;
      }
      return a.product.localeCompare(b.product);
    });
  const notes: string[] = [];
  if (metrics.includes("instructors")) {
    notes.push("Instructors total adds up the per-product counts, so it over-counts instructors teaching several products.");
  }
  if (byPlace) notes.push("Per-place rows leave out registrations without a place; the total is the sum of these rows only.");
  return {
    ...head,
    lead_metric: lead ? metricInfo(lead) : null,
    metrics: metrics.map(metricInfo),
    not_tracked_for_this_network: notTracked(metrics),
    products: productRows,
    company_total: sumAcrossCompanies(rows, metrics),
    ...(notes.length > 0 ? { notes } : {}),
    guidance: NO_INVENTED_NUMBERS,
  };
}

export async function runNetworkGetUnit(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: UnitDeps = {},
): Promise<ToolResult> {
  const parsed = inputSchema.safeParse(rawArgs);
  if (!parsed.success) return invalidInput(parsed.error);
  const now = deps.now ?? new Date();
  const month = parseMonth(parsed.data.month, now);
  if ("error" in month) return errorResult(month.error);
  const resolved = resolveUnitCompany(hq, parsed.data);
  if (!resolved.ok) return errorResult(resolved.error);
  const byPlace = parsed.data.by_place === true;

  const [res, products] = await Promise.all([
    fetchNetworkReport(
      ctx.auth,
      hq,
      { view: "unit_drilldown", year: month.year, month: month.month, unit_company_id: resolved.company.id, places: byPlace },
      deps.fetcher,
    ),
    fetchProductCodes(ctx.auth, hq, deps.fetcher),
  ]);
  if (!res.ok) return errorResult(res.error);
  return jsonResult(buildUnitPayload(res.report, products, hq, resolved.company, month, currentMonth(now), byPlace));
}
