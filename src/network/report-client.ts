import { withCompany } from "../auth/session-store.js";
import type { CompanyRef, ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError, zoozaFetch, type ZoozaRequestOptions } from "../zooza.js";
import { NETWORK_SCOPE_HEADERS } from "./headship.js";
import { isMetricKey, unknownMetricMessage, type MetricKey } from "./metrics.js";
import type { NetworkHq } from "./types.js";

// One typed client for `GET /v1/network?report=` (spec ZMCP-20261123-001 §6; contract in
// sdd-workflow/research/network_get_overview.md). Handler: api-v1
// `class/Zooza/Responses/Network.php:1110-1151` → `Network::network_report()`
// (`class/Network/Network.php:263-303`) → `class/Network/Report.php`.
//
// Rules enforced HERE, before any upstream call (live verification, api-test 2026-11-23):
//  - `year` + `month` always sent as integers: api-v1 intval()s them (Network.php:1120-1121)
//    and a missing pair yields `data: []`, NOT the current month.
//  - `metric` required for metric_unit / metric_product: Report.php reads the typed
//    `$this->metric` uninitialised otherwise (:338, :421) → 500.
//  - `product_code_id` required for product_metric_drilldown (same, Report.php:291).
//  - `metric` must be an enum value (Network.php:1124-1131 → "Invalid metric").
//  - `X-ZOOZA-NETWORK-COMPANY` only for unit_drilldown (header read at api-v1
//    `common.php:1583`; checked with has_company(), Network.php:1137-1140), and only with a
//    company from the cached HQ list.
//  - `X-ZOOZA-SCOPE: downstream` on every call, as franchise-app sends it.
//  - `places=1` only where the view groups by place correctly: overview, unit_drilldown,
//    product_metric_drilldown. metric_unit / metric_product SELECT place columns but
//    GROUP BY product|company + period only (Report.php:355, :443) — rows would
//    be mixed, so MCP never asks for them by place.

export type ReportView = "overview" | "unit_drilldown" | "metric_unit" | "metric_product" | "product_metric_drilldown";

const PLACES_VIEWS = new Set<ReportView>(["overview", "unit_drilldown", "product_metric_drilldown"]);

export interface ReportRequest {
  view: ReportView;
  year: number;
  month: number;
  metric?: MetricKey | string;
  /** Read-model product key = the course SKU code string, or "unknown" for courses
   *  without one (reports `data_preparation.py:34`, `metrics_calc.py:91`). */
  product_code_id?: string;
  /** Company to drill into (unit_drilldown only). */
  unit_company_id?: number;
  places?: boolean;
}

export interface BuiltReportRequest {
  path: "/network";
  query: Record<string, string | number>;
  headers: Record<string, string>;
}

export interface NetworkReport {
  view: string;
  currency: string | null;
  lead_metric: MetricKey | null;
  unit_name: string | null;
  data: Array<Record<string, unknown>>;
}

export type ReportOutcome = { ok: true; report: NetworkReport } | { ok: false; error: string };

export type ReportFetcher = (auth: ZoozaAuth, path: string, options: ZoozaRequestOptions) => Promise<unknown>;

const defaultFetcher: ReportFetcher = (auth, path, options) => zoozaFetch<unknown>(path, options, auth);

// ── month input ──────────────────────────────────────────────────────────────

export interface YearMonth {
  year: number;
  month: number;
  /** "YYYY-MM" */
  label: string;
}

export function ym(year: number, month: number): YearMonth {
  return { year, month, label: `${year}-${String(month).padStart(2, "0")}` };
}

export function currentMonth(now: Date = new Date()): YearMonth {
  return ym(now.getFullYear(), now.getMonth() + 1);
}

/** `YYYY-MM` → year/month; undefined → current month. Error text is directive. */
export function parseMonth(input: string | undefined, now: Date = new Date()): YearMonth | { error: string } {
  if (input === undefined || input.trim() === "") return currentMonth(now);
  const m = /^(\d{4})-(\d{2})$/.exec(input.trim());
  if (!m) return { error: `month must be YYYY-MM (e.g. "2026-11"), got "${input}".` };
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) {
    return { error: `month "${input}" is not a valid month. Use YYYY-MM, e.g. "2026-11".` };
  }
  return ym(year, month);
}

/** Months from `count - 1` months before `end` up to `end`, chronological. */
export function monthsEndingAt(end: YearMonth, count: number): YearMonth[] {
  const out: YearMonth[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(end.year, end.month - 1 - i, 1));
    out.push(ym(d.getUTCFullYear(), d.getUTCMonth() + 1));
  }
  return out;
}

/** api-v1 periods are DATE strings ("2026-11-01"); MCP speaks "YYYY-MM". */
export function periodLabel(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})/.exec(v);
  return m ? `${m[1]}-${m[2]}` : null;
}

// ── validation + query building (pure) ─────────────────────────────────────

/** Null when the request may be sent; otherwise a directive error. Never call upstream on error. */
export function validateReportRequest(req: ReportRequest, companies?: readonly CompanyRef[]): string | null {
  if (!Number.isInteger(req.year) || !Number.isInteger(req.month) || req.month < 1 || req.month > 12) {
    return "A report needs a valid month (YYYY-MM).";
  }
  if (req.metric !== undefined && !isMetricKey(req.metric)) return unknownMetricMessage(req.metric);
  if ((req.view === "metric_unit" || req.view === "metric_product") && req.metric === undefined) {
    return "metric is required for this report — pick one metric to compare, e.g. net_revenue or enrollments.";
  }
  if (req.view === "product_metric_drilldown" && (!req.product_code_id || req.product_code_id.trim() === "")) {
    return "A product (SKU code) is required for the per-company product report. Find it with network_list_product_codes.";
  }
  if (req.view === "unit_drilldown") {
    if (req.unit_company_id === undefined) return "A company is required for the company drilldown.";
    if (companies && !companies.some((c) => c.id === req.unit_company_id)) {
      return `Company ${req.unit_company_id} is not in this network. Use network_find_units to list its companies.`;
    }
  } else if (req.unit_company_id !== undefined) {
    return "A company filter only applies to the company drilldown.";
  }
  if (req.places && !PLACES_VIEWS.has(req.view)) {
    return "This report cannot be split by place — omit by_place.";
  }
  return null;
}

export function buildReportRequest(req: ReportRequest): BuiltReportRequest {
  const query: Record<string, string | number> = { report: req.view, year: Math.trunc(req.year), month: Math.trunc(req.month) };
  if (req.metric !== undefined) query.metric = req.metric;
  if (req.product_code_id !== undefined) query.product_code_id = req.product_code_id;
  if (req.places) query.places = 1;
  const headers: Record<string, string> = { ...NETWORK_SCOPE_HEADERS };
  if (req.view === "unit_drilldown" && req.unit_company_id !== undefined) {
    headers["X-ZOOZA-NETWORK-COMPANY"] = String(req.unit_company_id);
  }
  return { path: "/network", query, headers };
}

// ── response parsing ─────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** Envelope from `Report::get_data()` (Report.php:87-125). An unknown view answers a
 *  bare `[]` (Network.php:1116-1118) — treated as no data. */
export function parseReport(body: unknown): NetworkReport {
  const env = obj(body);
  const meta = obj(env.meta);
  const lead = meta.lead_metric;
  return {
    view: typeof env.view === "string" ? env.view : "",
    currency: typeof env.currency === "string" && env.currency !== "" ? env.currency : null,
    lead_metric: isMetricKey(lead) ? lead : null,
    unit_name: typeof meta.unit_name === "string" && meta.unit_name !== "" ? meta.unit_name : null,
    data: Array.isArray(env.data) ? env.data.map(obj) : [],
  };
}

function mapError(err: unknown, hq: NetworkHq): string {
  if (err instanceof ZoozaApiError) {
    const t = err.responseText;
    if (t.includes("low_permissions")) {
      return (
        `Zooza refused the network report for HQ company ${hq.company_name}: the user no longer has network access ` +
        "there (Manage Network permission or HQ role). Ask them to call whoami again."
      );
    }
    if (t.includes("Network Company not found")) {
      return "That company is not part of this network. Use network_find_units to list the network's companies.";
    }
    if (t.includes("Invalid metric")) return unknownMetricMessage("(as sent)");
    if (err.status >= 500) {
      return (
        "Zooza could not compute this network report (server error). Tell the user it is temporarily unavailable — " +
        "do NOT substitute made-up numbers. If it keeps failing, the network's report settings may be missing; " +
        `suggest submit_feedback. (Detail: HTTP ${err.status})`
      );
    }
    return `Zooza rejected the network report request. (Detail: ${err.humanMessage})`;
  }
  const detail = err instanceof Error ? err.message : String(err);
  return `Could not reach Zooza for the network report. Try again in a moment — do NOT substitute made-up numbers. (Detail: ${detail})`;
}

/** Validates, then calls api-v1 as the HQ company. Never throws. */
export async function fetchNetworkReport(
  auth: ZoozaAuth,
  hq: NetworkHq,
  req: ReportRequest,
  fetcher: ReportFetcher = defaultFetcher,
): Promise<ReportOutcome> {
  const invalid = validateReportRequest(req, hq.companies);
  if (invalid) return { ok: false, error: invalid };
  const built = buildReportRequest(req);
  try {
    const body = await fetcher(withCompany(auth, hq.company_id), built.path, {
      query: built.query,
      headers: built.headers,
    });
    return { ok: true, report: parseReport(body) };
  } catch (err) {
    return { ok: false, error: mapError(err, hq) };
  }
}

// ── product (SKU code) names ─────────────────────────────────────────────────

export interface ProductCodeRef {
  product_code_id: number | null;
  name: string | null;
  sku_code: string;
  type: string;
}

/** One row of `GET /v1/network/{networks.id}/product_codes`; `sku_code` null when the row
 *  has none. Fields: `class/Zooza/Resource/Product_Code.php:13-16`. */
export type ProductCodeRow = Omit<ProductCodeRef, "sku_code"> & { sku_code: string | null };

const intOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null;
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** Collection envelope `{total, page, page_size, settings, data}` (`class/Collection.php:171-176`)
 *  → rows + total. `type` NULL = the default "normal" code. Pure. */
export function parseProductCodes(body: unknown): { products: ProductCodeRow[]; total: number } {
  const env = obj(body);
  const list = Array.isArray(env.data) ? env.data : Array.isArray(body) ? body : [];
  const products = list.map((r) => {
    const e = obj(r);
    return {
      product_code_id: intOrNull(e.id),
      name: strOrNull(e.name),
      sku_code: strOrNull(e.code),
      type: strOrNull(e.type) ?? "normal",
    };
  });
  return { products, total: intOrNull(env.total) ?? products.length };
}

/** The network's products (SKU codes), keyed by SKU code — the key report rows carry.
 *  `GET /v1/network/{networks.id}/product_codes` (api-v1 `Network.php:105-136`), first 50
 *  only (`class/Collection.php:13-14`). Never throws: an empty map on failure, so rows
 *  just fall back to the bare SKU code. */
export async function fetchProductCodes(
  auth: ZoozaAuth,
  hq: NetworkHq,
  fetcher: ReportFetcher = defaultFetcher,
): Promise<Map<string, ProductCodeRef>> {
  const out = new Map<string, ProductCodeRef>();
  try {
    const body = await fetcher(withCompany(auth, hq.company_id), `/network/${hq.network_id}/product_codes`, {
      headers: { ...NETWORK_SCOPE_HEADERS },
    });
    for (const p of parseProductCodes(body).products) {
      if (p.sku_code !== null) out.set(p.sku_code, { ...p, sku_code: p.sku_code });
    }
  } catch {
    // fall through — names are a nicety, the numbers do not depend on them
  }
  return out;
}

/** Display name for a read-model product key. */
export function productLabel(code: string, products: Map<string, ProductCodeRef>): string {
  if (code === "unknown") return "No SKU code (courses without a product)";
  const p = products.get(code);
  return p?.name ? `${p.name} (${code})` : code;
}

/** Bounded-concurrency map, order preserving. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
