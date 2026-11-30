import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { DASHBOARDS_NEED_NETWORK_KEY, isNetworkKeyFallback } from "../api-key.js";
import { loadDashboards, targetOptions } from "../dashboard/targets.js";
import type { NetworkHq } from "../types.js";
import type { ViewsFetcher } from "../views-client.js";
import { errorResult, hqCompanyIdField, invalidInput, jsonResult } from "./report-common.js";

// network_list_dashboards (spec ZMCP-20261123-001 §10): the user's Network-app dashboards —
// `GET /views?view_type=network_dashboard` and `…=reports_main` (listed for reading; only network_dashboard views are save targets) (own + company-shared +
// network-shared, api-v1 `class/Zooza/Collection/Views.php:64-93`), plus
// `GET /views/default/` for which one is the user's default (`Responses/Views.php:36-53`).
// Read-only.

export const networkListDashboardsTitle = "List network dashboards";

export const networkListDashboardsDescription =
  "Lists the user's Network-app dashboards (own and shared): name, whether a chart can be added to it, widget count (null = it still shows the Network app's default charts), " +
  "last change, and which one is their default. Also returns where a new chart can be saved, in the order to " +
  "offer it. Read-only.";

export const networkListDashboardsInputSchema = {
  company_id: hqCompanyIdField,
};

const inputSchema = z.object(networkListDashboardsInputSchema);

export async function runNetworkListDashboards(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: { fetcher?: ViewsFetcher } = {},
): Promise<ToolResult> {
  // Without the network-MCP key api-v1 lists app 1's views, not the Network app's
  // (src/network/api-key.ts) — refuse rather than show the wrong dashboards.
  if (isNetworkKeyFallback()) return errorResult(DASHBOARDS_NEED_NETWORK_KEY);
  const parsed = inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) return invalidInput(parsed.error);
  const loaded = await loadDashboards(ctx.auth, hq, deps.fetcher);
  if (!loaded.ok) return errorResult(loaded.error);
  const s = loaded.snapshot;
  const notes: string[] = [];
  for (const [t, n] of Object.entries(s.not_listed)) notes.push(`${n} more ${t} views exist and are not listed here.`);
  if (s.dashboards.length === 0) notes.push("The user has no saved network dashboards yet — a chart can go into a new one.");
  return jsonResult({
    hq: { company_id: hq.company_id, name: hq.company_name },
    dashboards: s.dashboards,
    defaults: s.defaults,
    save_targets: targetOptions(s),
    ...(notes.length ? { notes } : {}),
  });
}
