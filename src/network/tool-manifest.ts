// Tool surface of /mcp/network (spec ZMCP-20261123-001; taxonomy Amendment 5 to
// ZMCP-20260611-007). Same role as src/tool-manifest.ts for /mcp: the network whoami
// staleness canary reads it, and network-manifest.test.ts parses src/network/server.ts
// and fails when this list drifts from the registered set.
//
// Maintenance rule: every tool registered in src/network/server.ts MUST appear here in
// the same PR. Names are `network_{verb}_{object}`, except the shared tools below.
// The package.json version is shared with /mcp (one SERVER_VERSION for both surfaces).

/** Tools registered on BOTH surfaces — the only names on /mcp/network without the
 *  `network_` prefix (taxonomy Amendment 5). */
export const NETWORK_SHARED_TOOL_NAMES: readonly string[] = [
  "call_tool",
  "get_tool_schema",
  "submit_feedback",
  "whoami",
];

/** Every tool /mcp/network registers, sorted. */
export const NETWORK_TOOL_NAMES: readonly string[] = [
  "call_tool",
  "get_tool_schema",
  "network_add_chart_to_dashboard",
  "network_compare_units",
  "network_find_units",
  "network_get_overview",
  "network_get_product_metric",
  "network_get_unit",
  "network_list_dashboards",
  "network_list_product_codes",
  "network_preview_chart",
  "submit_feedback",
  "whoami",
];

/**
 * Tools LISTED in /mcp/network tools/list by default; the rest are reached through
 * get_tool_schema → call_tool (Amendment 4 model). Core per spec §5; its input schemas
 * must fit NETWORK_CORE_SCHEMA_MAX in src/network/tool-descriptions.test.ts.
 */
export const NETWORK_CORE_TOOL_NAMES: readonly string[] = [
  "call_tool",
  "get_tool_schema",
  "network_compare_units",
  "network_find_units",
  "network_get_overview",
  "network_get_unit",
  "whoami",
];
