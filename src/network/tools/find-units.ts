import { z } from "zod";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { foldName } from "../companies.js";
import type { NetworkHq } from "../types.js";
import { hqCompanyIdField, invalidInput, jsonResult, roleFor } from "./report-common.js";

// network_find_units — the companies of the HQ's network (spec ZMCP-20261123-001 §6).
//
// Reads the session's network cache: the company list `GET /v1/network` returned at
// discovery (headship.ts), at most 30 minutes old (context.ts) and refreshed by whoami.
// Not `network/{id}/companies`: that route ignores the path id and serves a per-company
// Redis entry cached for a DAY (api-v1 `class/Zooza/Responses/Network.php:1078-1103`,
// `Redis_TTL::DAY` at :1099; research network_whoami.md).

export const networkFindUnitsTitle = "List the companies in your network";

export const networkFindUnitsDescription =
  "Lists the companies in the user's Zooza network (the HQ's own company included, labelled). " +
  "Use it for \"which companies do we have\", to resolve a company name to its company id for later network " +
  "tools, or to get the network's company count. Optional name filter.";

export const networkFindUnitsInputSchema = {
  company_id: hqCompanyIdField,
  query: z
    .string()
    .optional()
    .describe("Case-insensitive part of a company name, e.g. \"bratislava\". Omit to list all."),
};

const inputSchema = z.object(networkFindUnitsInputSchema);

export async function runNetworkFindUnits(
  rawArgs: unknown,
  _ctx: RequestAuthContext,
  hq: NetworkHq,
): Promise<ToolResult> {
  const parsed = inputSchema.safeParse(rawArgs);
  if (!parsed.success) return invalidInput(parsed.error);

  const all = hq.companies.map((c) => ({ company_id: c.id, name: c.name, ...roleFor(hq, c.id) }));
  const q = parsed.data.query?.trim();
  const matches = q ? all.filter((c) => foldName(c.name).includes(foldName(q))) : all;

  return jsonResult({
    hq: { company_id: hq.company_id, name: hq.company_name },
    network_id: hq.network_id,
    total_companies: all.length,
    ...(q ? { query: q, matched: matches.length } : {}),
    companies: matches,
  });
}
