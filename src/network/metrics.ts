// Network report metric catalogue + aggregation rules (spec ZMCP-20261123-001, Notes →
// "Rules from live verification"; research sdd-workflow/research/network_get_overview.md).
//
// Pure module: no I/O. Every report tool aggregates through
// here so the flow/stock rule lives in ONE place.
//
// Where the kinds come from (reports @ 4c6269a, `network_report.py`):
//  - `network_company_product_month()` (:42-69) builds each metric per company × product ×
//    month: SUM for received_payments, revenue (= all_debt × −1, :47 + :63), new_enrollments,
//    ended, net_revenue, sessions, sessions_with_attendance, royalties (:46-53); LAST
//    snapshot for cancellations, enrollments, unpaid_enrollments, unpaid_debt (:55-59);
//    instructors = distinct count per product (:60).
//  - `network_company_month()` (:73-100) SUMs every metric over products, except
//    instructors, which it recomputes as a distinct count per company (:92-96).
//  - `waitlists` is in api-v1's `Network_Report_Metrics` enum but reports never computes
//    it — the column may not exist, so it is deliberately absent from this catalogue.
// Every metric is computed for every network regardless of its report config; the
// config only decides which columns overview / drilldowns SELECT
// (api-v1 `class/Network/Report.php:191-193`).

export type MetricKind = "flow" | "stock" | "distinct";

export interface MetricDef {
  key: MetricKey;
  /** The Network app's label — use these words with the user. */
  label: string;
  kind: MetricKind;
  /** Money in the network (HQ) currency, decimal major units, may be negative. */
  money: boolean;
  /** Extra meaning the user needs to read the number right. */
  note?: string;
}

export const METRIC_KEYS = [
  "revenue",
  "net_revenue",
  "received_payments",
  "royalties",
  "enrollments",
  "new_enrollments",
  "cancellations",
  "ended",
  "sessions",
  "sessions_with_attendance",
  "unpaid_enrollments",
  "unpaid_debt",
  "instructors",
] as const;

export type MetricKey = (typeof METRIC_KEYS)[number];

export const METRICS: Record<MetricKey, MetricDef> = {
  revenue: {
    key: "revenue",
    label: "Revenue",
    kind: "flow",
    money: true,
    note: "amount charged (billed) in the month, not money received",
  },
  net_revenue: { key: "net_revenue", label: "Net Revenue", kind: "flow", money: true },
  received_payments: { key: "received_payments", label: "Received Payments", kind: "flow", money: true },
  royalties: { key: "royalties", label: "Royalties", kind: "flow", money: true },
  enrollments: {
    key: "enrollments",
    label: "Enrollments (active)",
    kind: "stock",
    money: false,
    note: "snapshot of active enrollments, not new ones",
  },
  new_enrollments: { key: "new_enrollments", label: "New Enrollments", kind: "flow", money: false },
  cancellations: {
    key: "cancellations",
    label: "Cancellations",
    kind: "stock",
    money: false,
    note: "snapshot, not a count of cancellations made in the month",
  },
  ended: { key: "ended", label: "Ended", kind: "flow", money: false },
  sessions: { key: "sessions", label: "Sessions", kind: "flow", money: false },
  sessions_with_attendance: {
    key: "sessions_with_attendance",
    label: "Sessions with attendance",
    kind: "flow",
    money: false,
  },
  unpaid_enrollments: {
    key: "unpaid_enrollments",
    label: "Unpaid enrollments",
    kind: "stock",
    money: false,
    note: "snapshot",
  },
  unpaid_debt: { key: "unpaid_debt", label: "Unpaid debt", kind: "stock", money: true, note: "outstanding amount, snapshot" },
  instructors: {
    key: "instructors",
    label: "Instructors",
    kind: "distinct",
    money: false,
    note: "distinct per company; a network sum is an upper bound (an instructor working in several companies counts more than once)",
  },
};

const KEY_SET = new Set<string>(METRIC_KEYS);

export function isMetricKey(v: unknown): v is MetricKey {
  return typeof v === "string" && KEY_SET.has(v);
}

export function metricInfo(key: MetricKey) {
  const d = METRICS[key];
  return { key: d.key, label: d.label, kind: d.kind, money: d.money, ...(d.note ? { note: d.note } : {}) };
}

/** Directive error for an unknown metric name (never sent upstream). */
export function unknownMetricMessage(value: unknown): string {
  return (
    `Unknown metric "${String(value)}". Use one of: ` +
    METRIC_KEYS.map((k) => `${k} (${METRICS[k].label})`).join(", ") +
    ". (Waitlists are not part of network reports.)"
  );
}

/** Report values arrive as decimal strings ("-141.7000") or numbers. Null when absent. */
export function parseMetricValue(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** 2 decimals: cents for money, float noise for counts. Upstream already rounds money
 *  columns to 2 and everything else (incl. unpaid_debt) to 0 (`network_report.py:166-177`). */
export function roundValue(_key: MetricKey, n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * The network's configured metrics = catalogue metrics present as columns in the
 * report rows (api-v1 SELECTs only configured columns, `Report.php:191-193`). Catalogue
 * order. Empty when there are no rows — the config is then unknown, not "nothing".
 */
export function configuredMetrics(rows: ReadonlyArray<Record<string, unknown>>): MetricKey[] {
  const present = new Set<string>();
  for (const r of rows) for (const k of Object.keys(r)) present.add(k);
  return METRIC_KEYS.filter((k) => present.has(k));
}

/** Labels of catalogue metrics the network does not track (only meaningful when
 *  `configured` came from real rows). */
export function notTracked(configured: readonly MetricKey[]): string[] {
  const set = new Set(configured);
  return METRIC_KEYS.filter((k) => !set.has(k)).map((k) => METRICS[k].label);
}

/** Per-metric values of one row, only for the given metrics. */
export function rowValues(row: Record<string, unknown>, metrics: readonly MetricKey[]): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const k of metrics) {
    const v = parseMetricValue(row[k]);
    out[k] = v === null ? null : roundValue(k, v);
  }
  return out;
}

/** Sums values exactly: money in cents, counts as floats. Null when nothing to sum. */
function sumValues(key: MetricKey, values: ReadonlyArray<number | null>): number | null {
  let any = false;
  let acc = 0;
  for (const v of values) {
    if (v === null) continue;
    any = true;
    acc += METRICS[key].money ? Math.round(v * 100) : v;
  }
  if (!any) return null;
  return METRICS[key].money ? acc / 100 : roundValue(key, acc);
}

/**
 * Network total for ONE month = SUM across companies, for every metric (stock
 * snapshots of different companies are additive). `instructors` is an upper bound —
 * callers must label it (see `totalsNotes`).
 */
export function sumAcrossCompanies(
  rows: ReadonlyArray<Record<string, unknown>>,
  metrics: readonly MetricKey[],
): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const k of metrics) out[k] = sumValues(k, rows.map((r) => parseMetricValue(r[k])));
  return out;
}

export interface MonthValue {
  month: string; // YYYY-MM
  value: number | null;
}

export interface RangeAggregate {
  value: number | null;
  /** How the value was made: "sum" over months, or "last" = one month's snapshot. */
  aggregation: "sum" | "last";
  /** For "last": the month the value is from. */
  as_of?: string;
  /** Months in the series that had no value. */
  months_without_data: string[];
}

/**
 * Across months: flow → SUM; stock → the LAST month that has a value, never summed;
 * distinct (instructors) → LAST too (a monthly distinct count cannot be added up over
 * months). `series` must be in chronological order.
 */
export function aggregateAcrossMonths(key: MetricKey, series: readonly MonthValue[]): RangeAggregate {
  const months_without_data = series.filter((s) => s.value === null).map((s) => s.month);
  if (METRICS[key].kind === "flow") {
    return { value: sumValues(key, series.map((s) => s.value)), aggregation: "sum", months_without_data };
  }
  for (let i = series.length - 1; i >= 0; i--) {
    const v = series[i].value;
    if (v !== null) return { value: v, aggregation: "last", as_of: series[i].month, months_without_data };
  }
  return { value: null, aggregation: "last", months_without_data };
}

/** Notes that must accompany network totals for these metrics. */
export function totalsNotes(metrics: readonly MetricKey[]): string[] {
  const notes: string[] = [];
  if (metrics.includes("instructors")) {
    notes.push("Instructors total is an upper bound — an instructor working in several companies is counted once per company.");
  }
  const stock = metrics.filter((k) => METRICS[k].kind === "stock").map((k) => METRICS[k].label);
  if (stock.length > 0) {
    notes.push(`${stock.join(", ")}: snapshots — the total is the sum of each company's snapshot for the month.`);
  }
  return notes;
}
