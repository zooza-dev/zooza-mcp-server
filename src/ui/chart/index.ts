/**
 * Wiring for the `ui/chart` MCP App (spec ZMCP-20261123-001 §10). Mirrors ../table/index.ts:
 * same view document (one App renders cards, tables and charts by payload kind — the
 * chart renderer lives in ./view-js.ts and is inlined into ../confirm-card/view.ts), same
 * `ZOOZA_FEATURE_CONFIRM_CARDS` flag. Flag off → nothing registers, results unchanged.
 * Inline SVG only, no CDN (the Cowork bridge blocks CDN; see memory note).
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CONFIRM_CARD_MIME, confirmCardsEnabled, confirmCardUi, confirmCardViewHtml } from "../confirm-card/index.js";
import { buildChartPayload, CHART_TOOLS } from "./payload.js";

export const CHART_URI = "ui://zooza/chart";

type Result = {
  isError?: boolean;
  content: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

const CHART_HOSTS = new Set<string>(CHART_TOOLS);

export function chartToolMeta(name: string): { _meta?: Record<string, unknown> } {
  if (!confirmCardsEnabled() || !CHART_HOSTS.has(name)) return {};
  return { _meta: { ui: { resourceUri: CHART_URI }, "ui/resourceUri": CHART_URI } };
}

/** Attach the chart payload as structuredContent. `content` is never modified. */
export function withChart<Args, R extends Result>(
  name: string,
  handler: (args: Args, extra?: unknown) => Promise<R>,
): (args: Args, extra?: unknown) => Promise<R> {
  return async (args, extra) => {
    const result = await handler(args, extra);
    if (!confirmCardsEnabled() || result.isError || result.structuredContent) return result;
    const text = result.content.find((c) => c.type === "text")?.text;
    const chart = buildChartPayload(name, text);
    return chart ? { ...result, structuredContent: chart as unknown as Record<string, unknown> } : result;
  };
}

export function registerChartResource(server: McpServer): void {
  if (!confirmCardsEnabled()) return;
  const ui = confirmCardUi();
  const html = confirmCardViewHtml();
  server.registerResource(
    "Zooza chart",
    CHART_URI,
    { description: "Interactive Zooza network chart (values exactly as Zooza's chart endpoint returned them).", mimeType: CONFIRM_CARD_MIME, _meta: { ui } },
    async () => ({ contents: [{ uri: CHART_URI, mimeType: CONFIRM_CARD_MIME, text: html, _meta: { ui } }] }),
  );
}
