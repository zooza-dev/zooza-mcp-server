/**
 * Wiring for list tables (ZMCP-20261116-001, tables extension). Mirrors
 * ../confirm-card/index.ts and shares its view HTML: one App, which renders a
 * card or a table depending on the payload kind it receives.
 *
 * Gated by the same `config.features.confirmCards` flag — both are the MCP Apps
 * render spike; when off, nothing here registers or changes.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { config } from "../../config.js";
import { CONFIRM_CARD_MIME, confirmCardsEnabled, confirmCardUi, confirmCardViewHtml } from "../confirm-card/index.js";
import { buildTable, TABLE_TOOLS } from "./payload.js";

export const TABLE_URI = "ui://zooza/table";

type Result = {
  isError?: boolean;
  content: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

const TABLE_HOSTS = new Set<string>(TABLE_TOOLS);

export function tableToolMeta(name: string): { _meta?: Record<string, unknown> } {
  if (!confirmCardsEnabled() || !TABLE_HOSTS.has(name)) return {};
  return { _meta: { ui: { resourceUri: TABLE_URI }, "ui/resourceUri": TABLE_URI } };
}

/**
 * Attach the table payload. A tool that already returns structuredContent
 * (sessions_find_events, used for chaining) keeps it untouched and gets the table
 * under an extra `zooza_view` key; others get the table as structuredContent.
 * `content` is never modified.
 */
export function withTable<Args, R extends Result>(
  name: string,
  handler: (args: Args, extra?: unknown) => Promise<R>,
): (args: Args, extra?: unknown) => Promise<R> {
  return async (args, extra) => {
    const result = await handler(args, extra);
    if (!confirmCardsEnabled() || result.isError) return result;
    const text = result.content.find((c) => c.type === "text")?.text;
    const table = buildTable({
      tool: name,
      args,
      text: result.structuredContent ? undefined : text,
      structured: result.structuredContent,
      appUrl: config.features.appUrl,
    });
    if (!table) return result;
    const sc = table as unknown as Record<string, unknown>;
    return {
      ...result,
      structuredContent: result.structuredContent ? { ...result.structuredContent, zooza_view: sc } : sc,
    };
  };
}

export function registerTableResource(server: McpServer): void {
  if (!confirmCardsEnabled()) return;
  const ui = confirmCardUi();
  const html = confirmCardViewHtml();
  server.registerResource(
    "Zooza table",
    TABLE_URI,
    { description: "Interactive Zooza table for list results (bookings, classes, sessions, orders).", mimeType: CONFIRM_CARD_MIME, _meta: { ui } },
    async () => ({ contents: [{ uri: TABLE_URI, mimeType: CONFIRM_CARD_MIME, text: html, _meta: { ui } }] }),
  );
}
