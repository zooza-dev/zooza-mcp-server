/**
 * Wiring for the MCP Apps confirmation card (spec ZMCP-20261116-001).
 *
 * Three pieces, all inert unless `config.features.confirmCards` is on:
 *   - `confirmCardToolMeta(name)` — spread into a tool's registerTool config to
 *     point MCP-Apps hosts at the card (both the current `_meta.ui.resourceUri`
 *     key and the legacy flat `ui/resourceUri`, as ext-apps' registerAppTool does).
 *   - `withConfirmCard(name, handler)` — attaches the card payload as
 *     `structuredContent`. It NEVER touches `content`: the model-facing text is
 *     byte-identical with the flag on or off.
 *   - `registerConfirmCardResource(server)` — serves the HTML as `ui://zooza/confirm-card`.
 *
 * Dispatch-only dual-phase tools are reached through `call_tool`, so a host
 * renders whatever UI `call_tool` declares. `call_tool` therefore carries the
 * card too; for non-card inner tools the view gets no payload and collapses to
 * zero height. The view applies through `call_tool` in that case (it knows from
 * hostContext.toolInfo which tool rendered it).
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { config } from "../../config.js";
import { buildConfirmCard, CONFIRM_CARD_TOOLS } from "./payload.js";
import { confirmCardHtml, z2CdnResourceDomains, type CardStyleMode } from "./view.js";

export const CONFIRM_CARD_URI = "ui://zooza/confirm-card";
// MCP Apps MIME type (`RESOURCE_MIME_TYPE` in @modelcontextprotocol/ext-apps
// constants.d.ts). Hardcoded so the server carries no dependency on that package.
export const CONFIRM_CARD_MIME = "text/html;profile=mcp-app";

const CARD_HOSTS = new Set<string>([...CONFIRM_CARD_TOOLS, "call_tool"]);

// Generic over the caller's result type: audit.ts and index.ts each declare their
// own ToolResult (audit's content also admits the logo image block).
type Result = {
  isError?: boolean;
  content: ReadonlyArray<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
};

export function confirmCardsEnabled(): boolean {
  return config.features.confirmCards;
}

/** `_meta` for a card-hosting tool, or `{}` when the flag is off / tool not a card host. */
export function confirmCardToolMeta(name: string): { _meta?: Record<string, unknown> } {
  if (!confirmCardsEnabled() || !CARD_HOSTS.has(name)) return {};
  return { _meta: { ui: { resourceUri: CONFIRM_CARD_URI }, "ui/resourceUri": CONFIRM_CARD_URI } };
}

/**
 * Wrap a dual-phase handler so its result carries the card payload. Sits INSIDE
 * audit() (audit stays outermost, per CLAUDE.md) and outside scopeGuard, so scope
 * denials and company_id directives become error cards too.
 */
export function withConfirmCard<Args, R extends Result>(
  name: string,
  handler: (args: Args, extra?: unknown) => Promise<R>,
): (args: Args, extra?: unknown) => Promise<R> {
  return async (args, extra) => {
    const result = await handler(args, extra);
    if (!confirmCardsEnabled() || result.structuredContent) return result;
    const text = result.content.find((c) => c.type === "text")?.text;
    const card = buildConfirmCard({ tool: name, args, isError: result.isError, text });
    return card ? { ...result, structuredContent: card as unknown as Record<string, unknown> } : result;
  };
}

function cardStyle(): CardStyleMode {
  const mode = config.features.cardCss;
  return mode === "cdn" ? { mode, cssUrl: config.features.cardCssUrl } : { mode };
}

/** `_meta.ui` for the view resource (shared by the card and table resources). */
export function confirmCardUi(): Record<string, unknown> {
  const style = cardStyle();
  // `cdn` mode must declare the stylesheet + font origins, or the sandbox's
  // default CSP (no network) blocks them and the view renders unstyled.
  return {
    prefersBorder: false,
    ...(style.mode === "cdn" ? { csp: { resourceDomains: z2CdnResourceDomains(style.cssUrl) } } : {}),
  };
}

/** The view document in the configured style mode (one App renders cards and tables). */
export function confirmCardViewHtml(): string {
  return confirmCardHtml(cardStyle());
}

export function registerConfirmCardResource(server: McpServer): void {
  if (!confirmCardsEnabled()) return;
  const ui = confirmCardUi();
  const html = confirmCardViewHtml();
  server.registerResource(
    "Zooza confirmation card",
    CONFIRM_CARD_URI,
    {
      description: "Interactive Zooza confirmation card for preview → apply write tools.",
      mimeType: CONFIRM_CARD_MIME,
      _meta: { ui },
    },
    async () => ({
      contents: [{ uri: CONFIRM_CARD_URI, mimeType: CONFIRM_CARD_MIME, text: html, _meta: { ui } }],
    }),
  );
}
