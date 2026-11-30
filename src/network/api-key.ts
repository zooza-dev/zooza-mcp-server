import { config } from "../config.js";

// Which api-v1 application key /mcp/network sends (spec ZMCP-20261123-001 §10).
//
// Agreed handoff franchise-app-to-api-v1-20261123-002: the network MCP gets its OWN
// `applications` row + key, allowlisted with the Network app (131) for the network view
// types (`reports_main`, `network_dashboard`, `custom_report_*`). Views are app-scoped
// (`application_id = $api->app->id`, api-v1 `class/Zooza/Responses/Views.php:217`,
// `class/View.php:98`), so with app 1's key MCP would neither see nor share the Network
// app's dashboards. /mcp keeps `config.zooza.apiKey` unchanged.
//
// The route passes networkApiKey() to resolveAuthContext (src/index.ts), so every api-v1
// call of the surface — bootstrap /v1/user and every tool — carries it.

/** True when ZOOZA_NETWORK_API_KEY is unset and /mcp/network falls back to the /mcp key. */
export function isNetworkKeyFallback(): boolean {
  return (config.zooza.networkApiKey ?? "").trim() === "";
}

/** The key every /mcp/network api-v1 call carries. */
export function networkApiKey(): string {
  return isNetworkKeyFallback() ? config.zooza.apiKey : config.zooza.networkApiKey!.trim();
}

/** One-line startup warning when /mcp/network runs on the fallback key, else null. */
export function networkApiKeyWarning(): string | null {
  return isNetworkKeyFallback()
    ? "[config] ZOOZA_NETWORK_API_KEY is not set — /mcp/network uses ZOOZA_API_KEY. Network reports and chart " +
        "previews work; network_list_dashboards and network_add_chart_to_dashboard refuse until the network-MCP key " +
        "is configured."
    : null;
}

/** Tool error for the dashboard tools while running on the fallback key: views written or
 *  read with app 1's key are not the Network app's (Views.php:217). */
export const DASHBOARDS_NEED_NETWORK_KEY =
  "dashboards_not_configured: dashboards need the network MCP API key; saving now would land outside the Network " +
  "app. Nothing was read or saved. Tell the user Network-app dashboards are not set up on this server yet — " +
  "network_preview_chart and the report tools still work.";
