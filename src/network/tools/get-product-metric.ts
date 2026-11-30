import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { companyName, foldName, toCompanyId } from "../companies.js";
import {
  configuredMetrics,
  isMetricKey,
  metricInfo,
  METRICS,
  notTracked,
  rowValues,
  sumAcrossCompanies,
  totalsNotes,
  unknownMetricMessage,
  type MetricKey,
} from "../metrics.js";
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
  metricField,
  monthField,
  NO_INVENTED_NUMBERS,
  roleFor,
  sevenMonthWindow,
  windowSeries,
} from "./report-common.js";

// network_get_product_metric — figures by product (SKU code) (spec ZMCP-20261123-001 §6).
//  - no `product`: `report=metric_product` — one metric × every product over 7 months,
//    SUM over companies (api-v1 `class/Network/Report.php:318-399`).
//  - `product` given: `report=product_metric_drilldown` — that product's configured
//    metrics per company for one month (Report.php:272-316).
// The read-model product key is the course SKU code string (reports
// `data_preparation.py:34`, `metrics_calc.py:91`), so `product` resolves to a code.

export const networkGetProductMetricTitle = "Network figures by product (SKU code)";

export const networkGetProductMetricDescription =
  "Figures by product (SKU code). Without product: ONE metric for every product over the last 7 months " +
  "(metric required). With product (SKU code or name): that product's figures per company for one month. " +
  "Find products with network_list_product_codes.";

export const networkGetProductMetricInputSchema = {
  company_id: hqCompanyIdField,
  metric: metricField
    .optional()
    .describe("Metric to show per product; required without product. With product it only sets the sort."),
  product: z.string().optional().describe('SKU code or product name, e.g. "BB-MINI1". Omit for all products.'),
  month: monthField.describe("Month (with product) or last month of the 7-month window, YYYY-MM. Default: current month."),
  by_place: z.boolean().optional().describe("With product only: rows per company and place."),
};

const inputSchema = z.object(networkGetProductMetricInputSchema);

export interface ProductMetricDeps {
  fetcher?: ReportFetcher;
  now?: Date;
}

type Obj = Record<string, unknown>;

export type ProductResolution = { ok: true; code: string } | { ok: false; error: string };

/** SKU code first (case-insensitive), then product name (exact, then partial). Pure. */
export function resolveProduct(input: string, products: Map<string, ProductCodeRef>): ProductResolution {
  const q = input.trim();
  if (q.toLowerCase() === "unknown") return { ok: true, code: "unknown" };
  const list = [...products.values()];
  const byCode = list.filter((p) => p.sku_code.toLowerCase() === q.toLowerCase());
  if (byCode.length === 1) return { ok: true, code: byCode[0].sku_code };
  const f = foldName(q);
  const exact = list.filter((p) => p.name && foldName(p.name) === f);
  if (exact.length === 1) return { ok: true, code: exact[0].sku_code };
  const partial = exact.length > 1 ? exact : list.filter((p) => p.name && foldName(p.name).includes(f));
  if (partial.length === 1) return { ok: true, code: partial[0].sku_code };
  const fmt = (ps: ProductCodeRef[]) => ps.map((p) => `${p.sku_code}${p.name ? ` (${p.name})` : ""}`).join(", ");
  if (partial.length > 1) {
    return { ok: false, error: `"${input}" matches several products: ${fmt(partial)}. Ask the user which one, then pass its SKU code.` };
  }
  if (list.length === 0) {
    // Product list unavailable — trust a code-looking input rather than block the report.
    return /^[A-Za-z0-9_.-]+$/.test(q)
      ? { ok: true, code: q }
      : { ok: false, error: `Could not look up product "${input}". Pass its SKU code (network_list_product_codes).` };
  }
  return { ok: false, error: `No product matches "${input}". Products: ${fmt(list)}.` };
}

/** metric_product shaping. Pure; exported for tests. */
export function buildMetricProductPayload(
  report: NetworkReport,
  products: Map<string, ProductCodeRef>,
  metric: MetricKey,
  end: YearMonth,
  current: YearMonth,
): Record<string, unknown> {
  const months = sevenMonthWindow(end);
  const rows = report.data.map((r: Obj) => {
    const code = typeof r.product_code_id === "string" && r.product_code_id !== "" ? r.product_code_id : "unknown";
    return { sku_code: code, product: productLabel(code, products), ...windowSeries(r, metric, months) };
  });
  rows.sort((a, b) => {
    if (a.latest !== b.latest) return b.latest === null ? -1 : a.latest === null ? 1 : b.latest - a.latest;
    return a.product.localeCompare(b.product);
  });
  const notes: string[] = [];
  if (metric === "instructors") notes.push("Instructors are summed over companies per product — an upper bound.");
  if (METRICS[metric].kind === "stock") {
    notes.push(`${METRICS[metric].label} is a snapshot: the window value is the last month with data, not a sum.`);
  }
  return {
    view: "metric_product",
    metric: metricInfo(metric),
    currency: report.currency,
    months,
    window_aggregation: METRICS[metric].kind === "flow" ? "sum of the 7 months" : "last month with data",
    products: rows,
    ...(rows.length === 0 ? { note: `No product has ${METRICS[metric].label} data in ${months[0]} – ${months[6]}.` } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    freshness: freshnessNote(end, current),
    guidance: NO_INVENTED_NUMBERS,
  };
}

/** product_metric_drilldown shaping. Pure; exported for tests. */
export function buildProductDrilldownPayload(
  report: NetworkReport,
  products: Map<string, ProductCodeRef>,
  hq: NetworkHq,
  code: string,
  sortMetric: MetricKey | undefined,
  month: YearMonth,
  current: YearMonth,
  byPlace: boolean,
): Record<string, unknown> {
  const rows = report.data;
  const head = {
    view: "product_metric_drilldown",
    month: month.label,
    product: { sku_code: code, name: productLabel(code, products) },
    currency: report.currency,
    companies_in_network: hq.companies.length,
    freshness: freshnessNote(month, current),
  };
  if (rows.length === 0) {
    return { ...head, companies: [], note: `No company has data for this product in ${month.label}. Say so plainly; do not show zeros.` };
  }
  const metrics = configuredMetrics(rows);
  const sortKey = sortMetric && metrics.includes(sortMetric) ? sortMetric : report.lead_metric && metrics.includes(report.lead_metric) ? report.lead_metric : null;
  const companies = rows
    .map((r: Obj) => {
      const id = toCompanyId(r.company_id);
      return {
        company_id: id,
        name: id !== null ? companyName(hq, id, r.company_name) : String(r.company_name ?? "unknown company"),
        ...(id !== null ? roleFor(hq, id) : {}),
        ...(byPlace ? { place_name: typeof r.place_name === "string" ? r.place_name : null } : {}),
        values: rowValues(r, metrics),
      };
    })
    .sort((a, b) => {
      if (sortKey) {
        const av = a.values[sortKey];
        const bv = b.values[sortKey];
        if (av !== bv) return bv === null ? -1 : av === null ? 1 : bv - av;
      }
      return a.name.localeCompare(b.name);
    });
  const withData = new Set(companies.map((c) => c.company_id).filter((id): id is number => id !== null));
  return {
    ...head,
    metrics: metrics.map(metricInfo),
    not_tracked_for_this_network: notTracked(metrics),
    ...(sortMetric && !metrics.includes(sortMetric)
      ? { sort_note: `${METRICS[sortMetric].label} is not tracked for this network; sorted by the lead metric instead.` }
      : {}),
    coverage: `${withData.size} of ${hq.companies.length} companies have data for this product in ${month.label}.`,
    companies,
    totals: sumAcrossCompanies(rows, metrics),
    totals_notes: [
      ...totalsNotes(metrics),
      ...(byPlace ? ["Per-place rows leave out registrations without a place."] : []),
    ],
    guidance: NO_INVENTED_NUMBERS,
  };
}

export async function runNetworkGetProductMetric(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: ProductMetricDeps = {},
): Promise<ToolResult> {
  const raw = (rawArgs ?? {}) as Obj;
  if (raw.metric !== undefined && raw.metric !== null && !isMetricKey(raw.metric)) {
    return errorResult(unknownMetricMessage(raw.metric));
  }
  const parsed = inputSchema.safeParse(rawArgs);
  if (!parsed.success) return invalidInput(parsed.error);
  const input = parsed.data;
  const product = input.product?.trim() ? input.product.trim() : undefined;
  if (!product && !input.metric) {
    return errorResult(
      "metric is required when no product is given — e.g. metric=net_revenue for every product over 7 months, " +
        "or pass product (SKU code) for that product's figures per company.",
    );
  }
  if (!product && input.by_place) return errorResult("by_place only works together with product.");
  const now = deps.now ?? new Date();
  const month = parseMonth(input.month, now);
  if ("error" in month) return errorResult(month.error);
  const current = currentMonth(now);

  const products = await fetchProductCodes(ctx.auth, hq, deps.fetcher);

  if (!product) {
    const metric = input.metric as MetricKey;
    const res = await fetchNetworkReport(ctx.auth, hq, { view: "metric_product", year: month.year, month: month.month, metric }, deps.fetcher);
    if (!res.ok) return errorResult(res.error);
    return jsonResult(buildMetricProductPayload(res.report, products, metric, month, current));
  }

  const resolved = resolveProduct(product, products);
  if (!resolved.ok) return errorResult(resolved.error);
  const byPlace = input.by_place === true;
  const res = await fetchNetworkReport(
    ctx.auth,
    hq,
    { view: "product_metric_drilldown", year: month.year, month: month.month, product_code_id: resolved.code, places: byPlace },
    deps.fetcher,
  );
  if (!res.ok) return errorResult(res.error);
  return jsonResult(buildProductDrilldownPayload(res.report, products, hq, resolved.code, input.metric, month, current, byPlace));
}
