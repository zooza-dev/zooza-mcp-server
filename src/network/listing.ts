import { DEFAULT_LISTING, type ToolListing } from "../tool-listing.js";
import { NETWORK_CORE_TOOL_NAMES, NETWORK_TOOL_NAMES } from "./tool-manifest.js";

// tools/list rules for /mcp/network — the network counterpart of src/tool-listing.ts.
// Same ToolListing shape so the shared route handler stays surface-agnostic; the
// network surface has one bucket (`network_`), so `?toolsets=` only knows "all".

const CORE = new Set(NETWORK_CORE_TOOL_NAMES);

export function parseNetworkToolsetsParam(raw: unknown): ToolListing {
  if (typeof raw === "string" && raw.trim() === "all") return { all: true };
  return DEFAULT_LISTING;
}

export function isNetworkListed(toolName: string, listing: ToolListing): boolean {
  return listing.all || CORE.has(toolName);
}

/** Names a client with this listing sees — fed to the network whoami canary. */
export function networkListedToolNames(listing: ToolListing): string[] {
  return NETWORK_TOOL_NAMES.filter((n) => isNetworkListed(n, listing));
}

/** Names reachable only through call_tool on /mcp/network. */
export function networkDispatchOnlyToolNames(listing: ToolListing): string[] {
  return NETWORK_TOOL_NAMES.filter((n) => !isNetworkListed(n, listing));
}
