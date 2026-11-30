import { z } from "zod";
import type { ToolResult } from "../../server/wrappers.js";
import { HQ_ROW_LABEL } from "../companies.js";
import { aggregateAcrossMonths, METRIC_KEYS, parseMetricValue, roundValue, type MetricKey } from "../metrics.js";
import { monthsEndingAt, periodLabel, type YearMonth } from "../report-client.js";
import type { NetworkHq } from "../types.js";

// Shared pieces of the network report tools (spec ZMCP-20261123-001, slice 1).

export const hqCompanyIdField = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("HQ company id. Omit when the user heads one network; required when whoami lists several.");

export const monthField = z
  .string()
  .optional()
  .describe('Month as YYYY-MM, e.g. "2026-11". Default: current month.');

export const metricField = z.enum(METRIC_KEYS);

export function errorResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] };
}

export function jsonResult(payload: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(payload) }] };
}

export function invalidInput(error: z.ZodError): ToolResult {
  return errorResult(
    `Invalid input: ${error.issues.map((i) => `${i.path.join(".") || "(root)"} — ${i.message}`).join("; ")}.`,
  );
}

/** Read model is written by the nightly `reports` run (current month + early in a
 *  month the just-closed one — reports `prod_run.py` periods_to_enqueue; research
 *  network_get_overview.md "Read model"). */
export function freshnessNote(month: YearMonth, current: YearMonth): string {
  const base =
    "Figures come from the network report data Zooza refreshes in the nightly reports run.";
  if (month.label === current.label) {
    return `${base} The current month is as of last night; right after a month starts it can still be empty.`;
  }
  return base;
}

/** Role label for the HQ's own row (trap T5: the HQ is a company in its own network). */
export function roleFor(hq: NetworkHq, companyId: number): { role?: string } {
  return companyId === hq.company_id ? { role: HQ_ROW_LABEL } : {};
}

export const NO_INVENTED_NUMBERS =
  "Show only the numbers in this result; never invent, estimate or zero-fill a missing value.";

/** The 7 "YYYY-MM" labels metric_unit / metric_product cover: month−6 … month
 *  (api-v1 `class/Network/Report.php:318-487`). */
export function sevenMonthWindow(end: YearMonth): string[] {
  return monthsEndingAt(end, 7).map((m) => m.label);
}

export interface WindowSeries {
  latest: number | null;
  window_value: number | null;
  series: Record<string, number | null>;
}

/** One report row's `metrics[]` (`{period, metric_value}`) laid onto the window: missing
 *  months stay null (never 0); window value per the metric's flow/stock rule. */
export function windowSeries(row: Record<string, unknown>, metric: MetricKey, months: readonly string[]): WindowSeries {
  const byMonth = new Map<string, number>();
  for (const m of Array.isArray(row.metrics) ? row.metrics : []) {
    const e = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
    const label = periodLabel(e.period);
    const v = parseMetricValue(e.metric_value);
    if (label && v !== null) byMonth.set(label, roundValue(metric, v));
  }
  const series = months.map((month) => ({ month, value: byMonth.get(month) ?? null }));
  return {
    latest: series[series.length - 1].value,
    window_value: aggregateAcrossMonths(metric, series).value,
    series: Object.fromEntries(series.map((s) => [s.month, s.value])),
  };
}
