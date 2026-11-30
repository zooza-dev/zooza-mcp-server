import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import type { NetworkHq } from "../types.js";
import { CHART_VALUES_NOTE, chartDefinitionShape, chartJson, prepareChart, type ChartDeps } from "./chart-common.js";
import { errorResult, hqCompanyIdField, jsonResult } from "./report-common.js";

// network_preview_chart — read-only (spec ZMCP-20261123-001 §10). Builds the widget
// definition, resolves the period, calls POST /v1/network/chart (see ../chart-client.ts) and returns the series as returned + the draft widget a save would
// store (Network-app shape, ../dashboard/widget-schema.ts toStoredWidget; always set). The text is complete on its own; the `ui/chart`
// widget only adds structuredContent.

export const networkPreviewChartTitle = "Preview a network chart";

export const networkPreviewChartDescription =
  "Draws a chart of network figures — trend over months, companies side by side, by place or product — from " +
  "Zooza's network chart endpoint (the same numbers the Network-app dashboard shows). Read-only. Returns the " +
  "values as a table, the resolved period, and the draft widget that network_add_chart_to_dashboard would save. " +
  "Use it for \"chart / trend / graph\" requests; never assemble a chart from report tools.";

export const networkPreviewChartInputSchema = {
  company_id: hqCompanyIdField,
  ...chartDefinitionShape,
};

export async function runNetworkPreviewChart(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: ChartDeps = {},
): Promise<ToolResult> {
  const { company_id: _ignored, ...rest } = (rawArgs ?? {}) as Record<string, unknown>;
  const prepared = await prepareChart(rest, ctx, hq, deps);
  if (!prepared.ok) return errorResult(prepared.error);
  const c = prepared.chart;
  return jsonResult({
    hq: { company_id: hq.company_id, name: hq.company_name },
    chart: chartJson(c, hq),
    draft_widget: c.draft_widget,
    note: CHART_VALUES_NOTE,
    next:
      "To keep this chart, call network_add_chart_to_dashboard with the same definition (it previews where it " +
      "will be saved first).",
  });
}
