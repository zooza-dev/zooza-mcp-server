import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { audit } from "../audit.js";
import { SCOPE_READ, SCOPE_WRITE } from "../auth/scopes.js";
import type { RequestAuthContext } from "../auth/types.js";
import { config } from "../config.js";
import { serverIcons } from "../server/icons.js";
import { auditCard, auditChart, auditTable, scopeGuard } from "../server/wrappers.js";
import { captureToolHandles, DEFAULT_LISTING, hideUnlisted, type ToolListing } from "../tool-listing.js";
import { SERVER_VERSION, TOOL_NAMES } from "../tool-manifest.js";
import {
  buildCallToolDescription,
  callToolTitle,
  getToolSchemaTitle,
  runCallTool,
  runGetToolSchema,
  type DispatchScope,
} from "../tools/dispatcher.js";
import {
  runSubmitFeedback,
  submitFeedbackDescription,
  submitFeedbackInputSchema,
  submitFeedbackTitle,
} from "../tools/submit-feedback.js";
import { chartToolMeta, registerChartResource } from "../ui/chart/index.js";
import { confirmCardToolMeta, registerConfirmCardResource } from "../ui/confirm-card/index.js";
import { registerTableResource, tableToolMeta } from "../ui/table/index.js";
import { resolveNetworkCompany } from "./context.js";
import { NETWORK_ROUTING_INSTRUCTIONS } from "./instructions.js";
import { isNetworkListed, networkDispatchOnlyToolNames, networkListedToolNames } from "./listing.js";
import { NETWORK_SHARED_TOOL_NAMES } from "./tool-manifest.js";
import {
  networkCompareUnitsDescription,
  networkCompareUnitsInputSchema,
  networkCompareUnitsTitle,
  runNetworkCompareUnits,
} from "./tools/compare-units.js";
import {
  networkFindUnitsDescription,
  networkFindUnitsInputSchema,
  networkFindUnitsTitle,
  runNetworkFindUnits,
} from "./tools/find-units.js";
import {
  networkGetOverviewDescription,
  networkGetOverviewInputSchema,
  networkGetOverviewTitle,
  runNetworkGetOverview,
} from "./tools/get-overview.js";
import {
  networkGetProductMetricDescription,
  networkGetProductMetricInputSchema,
  networkGetProductMetricTitle,
  runNetworkGetProductMetric,
} from "./tools/get-product-metric.js";
import {
  networkGetUnitDescription,
  networkGetUnitInputSchema,
  networkGetUnitTitle,
  runNetworkGetUnit,
} from "./tools/get-unit.js";
import {
  networkListProductCodesDescription,
  networkListProductCodesInputSchema,
  networkListProductCodesTitle,
  runNetworkListProductCodes,
} from "./tools/list-product-codes.js";
import {
  networkAddChartToDashboardDescription,
  networkAddChartToDashboardInputSchema,
  networkAddChartToDashboardTitle,
  runNetworkAddChartToDashboard,
} from "./tools/add-chart-to-dashboard.js";
import {
  networkListDashboardsDescription,
  networkListDashboardsInputSchema,
  networkListDashboardsTitle,
  runNetworkListDashboards,
} from "./tools/list-dashboards.js";
import {
  networkPreviewChartDescription,
  networkPreviewChartInputSchema,
  networkPreviewChartTitle,
  runNetworkPreviewChart,
} from "./tools/preview-chart.js";
import {
  networkWhoamiDescription,
  networkWhoamiInputSchema,
  networkWhoamiTitle,
  runNetworkWhoami,
} from "./tools/whoami.js";

// The /mcp/network surface (spec ZMCP-20261123-001): its own McpServer, manifest,
// routing tree and dispatcher, on the shared plumbing in src/server/.
//
// Adding a network tool:
//  1. handler in src/network/tools/<name>.ts taking (args, ctx, hq: NetworkHq);
//  2. register below as audit|auditTable("<name>", ctx, scopeGuard(SCOPE_READ, ctx,
//     resolveNetworkCompany(ctx, (args, hq) => run…(args, ctx, hq)))) — audit outermost;
//  3. add the name to NETWORK_TOOL_NAMES (and NETWORK_CORE_TOOL_NAMES if daily HQ work);
//  4. add its line to src/network/instructions.ts; bump package.json version.
// Register BEFORE the dispatcher block at the end so call_tool's catalogue sees it.

/** RFC 9728 path-specific protected-resource metadata for the /mcp/network resource.
 *  With MCP_REQUIRE_AUD on, /mcp/network accepts `aud` = networkResourceUrl() (what this
 *  document advertises) and /mcp keeps config.auth.resourceUrl — the route passes its
 *  audience into validateJwt (src/index.ts, src/auth/jwt.ts). */
export const NETWORK_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource/mcp/network";

export function networkResourceUrl(): string {
  return `${config.auth.resourceUrl.replace(/\/+$/, "")}/network`;
}

const READ_ONLY = { readOnlyHint: true, openWorldHint: false, destructiveHint: false } as const;

const SHARED = new Set(NETWORK_SHARED_TOOL_NAMES);

/** /mcp tools are refused by name here with a pointer to the right connector. */
export const NETWORK_DISPATCH_SCOPE: DispatchScope = {
  example: "network_find_units",
  foreign: new Set(TOOL_NAMES.filter((n) => !SHARED.has(n))),
  foreignHint:
    "It belongs to the regular Zooza connector (one company's classes, bookings, messages). Zooza Network only has the network tools listed in call_tool.",
};

const networkGetToolSchemaDescription =
  "Returns the description and exact input schema of a Zooza Network tool, including tools not in your tool list " +
  "(call_tool lists them). Call it once per tool before that tool's first call_tool.";

const networkGetToolSchemaInputSchema = {
  name: z.string().describe('Tool name, e.g. "network_list_product_codes".'),
};

const networkCallToolInputSchema = {
  name: z.string().describe('Tool name, e.g. "network_list_product_codes".'),
  arguments: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("The tool's arguments, shaped as its get_tool_schema input_schema. Omit when it takes none."),
};

export function createNetworkMcpServer(
  // Auth already carries the network-MCP application key: the route resolves it with
  // networkApiKey() (src/index.ts, spec §10).
  ctx: RequestAuthContext,
  listing: ToolListing = DEFAULT_LISTING,
  hide = false,
): McpServer {
  const server = new McpServer(
    {
      name: "zooza-network-mcp",
      version: SERVER_VERSION,
      title: "Zooza Network",
      icons: serverIcons(),
    },
    { instructions: NETWORK_ROUTING_INSTRUCTIONS },
  );
  const toolHandles = captureToolHandles(server);

  // MCP Apps list table, confirmation card and chart — flag-gated, no-op when off. One
  // view document renders all three by payload kind.
  registerTableResource(server);
  registerConfirmCardResource(server);
  registerChartResource(server);

  server.registerTool(
    "whoami",
    {
      title: networkWhoamiTitle,
      description: networkWhoamiDescription,
      inputSchema: networkWhoamiInputSchema,
      annotations: READ_ONLY,
    },
    audit("whoami", ctx, scopeGuard<Record<string, never>>(SCOPE_READ, ctx, async () =>
      runNetworkWhoami(ctx, networkListedToolNames(listing)),
    )),
  );

  server.registerTool(
    "network_find_units",
    {
      ...tableToolMeta("network_find_units"),
      title: networkFindUnitsTitle,
      description: networkFindUnitsDescription,
      inputSchema: networkFindUnitsInputSchema,
      annotations: READ_ONLY,
    },
    auditTable(
      "network_find_units",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkFindUnits(args, ctx, hq)),
      ),
    ),
  );

  server.registerTool(
    "network_list_product_codes",
    {
      ...tableToolMeta("network_list_product_codes"),
      title: networkListProductCodesTitle,
      description: networkListProductCodesDescription,
      inputSchema: networkListProductCodesInputSchema,
      annotations: READ_ONLY,
    },
    auditTable(
      "network_list_product_codes",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkListProductCodes(args, ctx, hq)),
      ),
    ),
  );

  // Network reports (GET /v1/network?report=, spec ZMCP-20261123-001 §6–§7). Read-only;
  // the text result is complete on its own, the table widget only adds structuredContent.

  server.registerTool(
    "network_get_overview",
    {
      ...tableToolMeta("network_get_overview"),
      title: networkGetOverviewTitle,
      description: networkGetOverviewDescription,
      inputSchema: networkGetOverviewInputSchema,
      annotations: READ_ONLY,
    },
    auditTable(
      "network_get_overview",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkGetOverview(args, ctx, hq)),
      ),
    ),
  );

  server.registerTool(
    "network_compare_units",
    {
      ...tableToolMeta("network_compare_units"),
      title: networkCompareUnitsTitle,
      description: networkCompareUnitsDescription,
      inputSchema: networkCompareUnitsInputSchema,
      annotations: READ_ONLY,
    },
    auditTable(
      "network_compare_units",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkCompareUnits(args, ctx, hq)),
      ),
    ),
  );

  server.registerTool(
    "network_get_unit",
    {
      ...tableToolMeta("network_get_unit"),
      title: networkGetUnitTitle,
      description: networkGetUnitDescription,
      inputSchema: networkGetUnitInputSchema,
      annotations: READ_ONLY,
    },
    auditTable(
      "network_get_unit",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkGetUnit(args, ctx, hq)),
      ),
    ),
  );

  server.registerTool(
    "network_get_product_metric",
    {
      ...tableToolMeta("network_get_product_metric"),
      title: networkGetProductMetricTitle,
      description: networkGetProductMetricDescription,
      inputSchema: networkGetProductMetricInputSchema,
      annotations: READ_ONLY,
    },
    auditTable(
      "network_get_product_metric",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkGetProductMetric(args, ctx, hq)),
      ),
    ),
  );

  // Dashboards slice (spec ZMCP-20261123-001 §10). Charts come ONLY from
  // POST /v1/network/chart (provisional shape, ./chart-client.ts) — never from report tools.

  server.registerTool(
    "network_list_dashboards",
    {
      title: networkListDashboardsTitle,
      description: networkListDashboardsDescription,
      inputSchema: networkListDashboardsInputSchema,
      annotations: READ_ONLY,
    },
    audit(
      "network_list_dashboards",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkListDashboards(args, ctx, hq)),
      ),
    ),
  );

  server.registerTool(
    "network_preview_chart",
    {
      ...chartToolMeta("network_preview_chart"),
      title: networkPreviewChartTitle,
      description: networkPreviewChartDescription,
      inputSchema: networkPreviewChartInputSchema,
      annotations: READ_ONLY,
    },
    auditChart(
      "network_preview_chart",
      ctx,
      scopeGuard(
        SCOPE_READ,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkPreviewChart(args, ctx, hq)),
      ),
    ),
  );

  server.registerTool(
    "network_add_chart_to_dashboard",
    {
      ...confirmCardToolMeta("network_add_chart_to_dashboard"),
      title: networkAddChartToDashboardTitle,
      description: networkAddChartToDashboardDescription,
      inputSchema: networkAddChartToDashboardInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    auditCard(
      "network_add_chart_to_dashboard",
      ctx,
      scopeGuard(
        SCOPE_WRITE,
        ctx,
        resolveNetworkCompany(ctx, async (args, hq) => runNetworkAddChartToDashboard(args, ctx, hq)),
      ),
    ),
  );

  // Shared with /mcp — same handler (ZMCP-20260527-001).
  server.registerTool(
    "submit_feedback",
    {
      title: submitFeedbackTitle,
      description: submitFeedbackDescription,
      inputSchema: submitFeedbackInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    audit("submit_feedback", ctx, scopeGuard(SCOPE_WRITE, ctx, async (args) => runSubmitFeedback(args, ctx))),
  );

  // Dispatcher — registered LAST so its catalogue sees every other tool. Its handle map
  // holds only this server's tools, so a /mcp tool can never be dispatched from here.
  // No scopeGuard/resolveNetworkCompany on purpose: call_tool runs the inner tool's own
  // wrapped handler, which applies them (and writes its own audit entry).
  server.registerTool(
    "get_tool_schema",
    {
      title: getToolSchemaTitle,
      description: networkGetToolSchemaDescription,
      inputSchema: networkGetToolSchemaInputSchema,
      annotations: READ_ONLY,
    },
    audit("get_tool_schema", ctx, async (args) => runGetToolSchema(args, toolHandles, NETWORK_DISPATCH_SCOPE)),
  );

  server.registerTool(
    "call_tool",
    {
      // Dispatch-only tools render through call_tool's UI (same view: card/table/chart).
      ...confirmCardToolMeta("call_tool"),
      title: callToolTitle,
      description: buildCallToolDescription(networkDispatchOnlyToolNames(listing), toolHandles),
      inputSchema: networkCallToolInputSchema,
      annotations: { readOnlyHint: false, openWorldHint: false, destructiveHint: false },
    },
    audit("call_tool", ctx, async (args, extra) => runCallTool(args, toolHandles, extra, NETWORK_DISPATCH_SCOPE)),
  );

  if (hide) hideUnlisted(toolHandles, listing, isNetworkListed);

  return server;
}
