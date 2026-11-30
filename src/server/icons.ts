import { config } from "../config.js";
import { ZOOZA_ICON_PNG_BASE64 } from "../icon.js";

// Connector icon — Zooza "Z" mark (brand orange on white). PNG is the
// MUST-support icon format per the MCP spec; the SVG is a secondary entry for
// hosts that prefer vector. Shared by every MCP surface (moved out of index.ts).
export const ZOOZA_ICON_PNG = Buffer.from(ZOOZA_ICON_PNG_BASE64, "base64");
export const ZOOZA_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="120" height="120">' +
  '<rect width="120" height="120" fill="#ffffff"/>' +
  '<g transform="translate(11,4) scale(0.85)"><path fill="#FA6900" d="M66.2,83.3l23.5-2.9v17.4l-65.9,17.9l40.8-68.4L31.4,43V17l60.1,16.6L66.2,83.3z"/></g>' +
  "</svg>";
// Public origin for the same-origin icon URL — the canonical form the Claude
// Connectors Directory (and faithful hosts) fetch. Derived from the configured
// resource URL: in prod MCP_RESOURCE_URL=https://mcp.zooza.app/mcp → origin
// https://mcp.zooza.app, so the icon is https://mcp.zooza.app/icon.png. Returns
// "" only if the URL can't be parsed (then we advertise only the data URI).
export function iconOrigin(): string {
  try {
    return new URL(config.auth.resourceUrl).origin;
  } catch {
    return "";
  }
}
// Self-contained PNG data URI — a universal fallback advertised alongside the
// hosted URL so the logo still resolves when the origin isn't fetchable (local
// dev, sandboxed hosts). The /icon.png + /icon.svg HTTP routes back the URL form.
export const ZOOZA_ICON_PNG_DATA_URI = `data:image/png;base64,${ZOOZA_ICON_PNG_BASE64}`;

/** serverInfo.icons for an McpServer. Directory-submission canonical: same-origin
 *  HTTPS PNG first (256×256, the MUST-support format), then the self-contained data
 *  URI as fallback. SVG is intentionally omitted — it's SHOULD-only and several hosts
 *  reject it; the /icon.svg route stays for hosts that ask for it by URL. */
export function serverIcons(): Array<{ src: string; mimeType: string; sizes: string[] }> {
  return [
    ...(iconOrigin()
      ? [{ src: iconOrigin() + "/icon.png", mimeType: "image/png", sizes: ["256x256"] }]
      : []),
    { src: ZOOZA_ICON_PNG_DATA_URI, mimeType: "image/png", sizes: ["256x256"] },
  ];
}
