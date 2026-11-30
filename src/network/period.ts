import { ymIndex, type ChartQuery } from "./dashboard/widget-schema.js";

// Which months a chart covers (spec ZMCP-20261123-001 §10), for the chat-facing chart query.
// Validation lives in `periodSchema` (dashboard/widget-schema.ts); the stored widget's period
// ({kind: "relative" | "fixed"}) is mapped there by toStoredWidget. This file only reports
// the resolved range.
//
// MCP does NOT resolve a relative period itself. Zooza has no per-company timezone
// (`companies` has no timezone column; api-v1 `class/Priority_Registration.php:540-541`:
// "the system has no per-company timezone concept"), so "current month" can only be
// decided in one place: the chart endpoint, from the server date. MCP and the Network app
// both send `last_months` as is and show the months the endpoint reports back
// (decision with Filip 2026-11-24, posted on handoff franchise-app-to-api-v1-20261102-001).

export type ChartPeriod = ChartQuery["period"];

export interface ResolvedPeriod {
  /** "YYYY-MM", inclusive — null when the endpoint did not report the months it used. */
  period_from: string | null;
  /** "YYYY-MM", inclusive — null when the endpoint did not report the months it used. */
  period_to: string | null;
  months: number;
  /** The relative input (`last_months`), if any. */
  relative_months: number | null;
}

/**
 * The months a chart actually covers: a fixed period as given; a relative one as the
 * endpoint reported it (null when it did not — never computed here).
 */
export function resolvedFrom(
  period: ChartPeriod,
  reported: { period_from: string | null; period_to: string | null },
): ResolvedPeriod {
  if ("last_months" in period) {
    return {
      period_from: reported.period_from,
      period_to: reported.period_to,
      months: period.last_months,
      relative_months: period.last_months,
    };
  }
  return {
    period_from: period.from,
    period_to: period.to,
    months: ymIndex(period.to) - ymIndex(period.from) + 1,
    relative_months: null,
  };
}
