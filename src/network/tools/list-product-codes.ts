import { z } from "zod";
import { withCompany } from "../../auth/session-store.js";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { ZoozaApiError, zoozaFetch } from "../../zooza.js";
import { NETWORK_SCOPE_HEADERS } from "../headship.js";
import { parseProductCodes } from "../report-client.js";
import type { NetworkHq } from "../types.js";
import { errorResult, hqCompanyIdField, invalidInput, jsonResult } from "./report-common.js";

// network_list_product_codes — the network's products (SKU codes), spec
// ZMCP-20261123-001 §6. `GET /v1/network/{networks.id}/product_codes[?type=]`
// (api-v1 `class/Zooza/Responses/Network.php:105-136`). The path id must be a network
// the HQ heads, else `low_permissions` (`product_code_network_loaded()`, :302-313) —
// so it comes from the session cache, never from the model.
//
// Fields (`class/Zooza/Resource/Product_Code.php:13-16`): id, network_id, name, code,
// type, created, updated. `type` NULL = the default "normal" code; "external" = figures
// typed by hand, excluded from every computed total (`class/Enums/Product_Code_Type.php`).
// The collection is NOT paged by query vars: it always returns page 0 of 50
// (`class/Collection.php:13-14`), envelope `{total, page, page_size, settings, data}`
// (:171-176) — so a network with more than 50 codes gets an explicit truncation note.

export const networkListProductCodesTitle = "List the network's products (SKU codes)";

export const networkListProductCodesDescription =
  "Lists the products (SKU codes) defined for the user's Zooza network — name, SKU code and type " +
  "(normal = figures computed by Zooza; external = figures typed in by hand). Use it to resolve a product " +
  "name or SKU code to its product id for product reports.";

export const networkListProductCodesInputSchema = {
  company_id: hqCompanyIdField,
  type: z
    .enum(["normal", "external"])
    .optional()
    .describe("Only products of this type. Omit for both."),
};

const inputSchema = z.object(networkListProductCodesInputSchema);

export async function runNetworkListProductCodes(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
): Promise<ToolResult> {
  const parsed = inputSchema.safeParse(rawArgs);
  if (!parsed.success) return invalidInput(parsed.error);

  let body: unknown;
  try {
    body = await zoozaFetch<unknown>(
      `/network/${hq.network_id}/product_codes`,
      { query: { type: parsed.data.type }, headers: { ...NETWORK_SCOPE_HEADERS } },
      withCompany(ctx.auth, hq.company_id),
    );
  } catch (err) {
    if (err instanceof ZoozaApiError && err.responseText.includes("low_permissions")) {
      return errorResult(
        `Zooza refused the product list for HQ company ${hq.company_name}: the user no longer has network access ` +
          "there (Manage Network permission or HQ role). Ask them to call whoami again.",
      );
    }
    const detail = err instanceof ZoozaApiError ? err.humanMessage : err instanceof Error ? err.message : String(err);
    return errorResult(`Could not load the network's products from Zooza. Try again in a moment. (Detail: ${detail})`);
  }

  const { products, total } = parseProductCodes(body);

  return jsonResult({
    network_id: hq.network_id,
    ...(parsed.data.type ? { type: parsed.data.type } : {}),
    total,
    products,
    ...(total > products.length
      ? {
          truncated: true,
          note: `Showing ${products.length} of ${total} products — Zooza returns the first ${products.length} only. Say so; do not present this as the full list.`,
        }
      : {}),
  });
}
