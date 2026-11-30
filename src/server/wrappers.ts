import { audit } from "../audit.js";
import { hasScope, type Scope } from "../auth/scopes.js";
import type { RequestAuthContext } from "../auth/types.js";
import { withChart } from "../ui/chart/index.js";
import { withConfirmCard } from "../ui/confirm-card/index.js";
import { withTable } from "../ui/table/index.js";

// Tool-handler wrappers shared by every MCP surface (/mcp and /mcp/network, spec
// ZMCP-20261123-001 §1). Moved out of index.ts unchanged. Wrapper order is a rule:
// audit() (or auditCard/auditTable, which start with audit) is ALWAYS outermost so
// scope denials and missing-company directives are logged too.

export type ToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  // Carried through the wrapper chain so a future wrapper that reconstructs the
  // result can't silently drop the App-card / chaining sidecar (sessions_find_events,
  // sessions_get_attendance). Wrappers must preserve it.
  structuredContent?: Record<string, unknown>;
};

// audit() + the MCP Apps confirmation card (ZMCP-20261116-001) for the 11
// dual-phase tools. audit stays outermost; the card wrapper only ADDS
// structuredContent (flag-gated) and never alters the text the model reads.
export function auditCard<Args>(
  toolName: string,
  ctx: RequestAuthContext,
  handler: (args: Args, extra?: unknown) => Promise<ToolResult>,
) {
  return audit<Args>(toolName, ctx, withConfirmCard(toolName, handler));
}

// audit() + the MCP Apps list table for find tools (same spike, same flag).
export function auditTable<Args>(
  toolName: string,
  ctx: RequestAuthContext,
  handler: (args: Args, extra?: unknown) => Promise<ToolResult>,
) {
  return audit<Args>(toolName, ctx, withTable(toolName, handler));
}

// audit() + the MCP Apps `ui/chart` (ZMCP-20261123-001 §10, same flag). Adds
// structuredContent only; the text the model reads is untouched.
export function auditChart<Args>(
  toolName: string,
  ctx: RequestAuthContext,
  handler: (args: Args, extra?: unknown) => Promise<ToolResult>,
) {
  return audit<Args>(toolName, ctx, withChart(toolName, handler));
}

export function scopeGuard<Args>(
  required: Scope,
  ctx: RequestAuthContext,
  handler: (args: Args) => Promise<ToolResult>,
): (args: Args) => Promise<ToolResult> {
  return async (args) => {
    if (!hasScope(ctx.claims, required)) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `insufficient_scope: this tool requires the "${required}" scope. Ask the user to re-authenticate with the appropriate scope.`,
          },
        ],
      };
    }
    return handler(args);
  };
}
