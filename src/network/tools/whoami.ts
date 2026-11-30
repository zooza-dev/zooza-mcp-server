import { extractCompanies } from "../../auth/companies.js";
import type { RequestAuthContext } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { SERVER_VERSION } from "../../tool-manifest.js";
import { extractFeedbackStatus, extractIdentity } from "../../tools/whoami.js";
import { ZoozaApiError, zoozaFetch } from "../../zooza.js";
import { ensureNetworks, NO_NETWORK_ACCESS_MESSAGE, type DiscoveryDeps } from "../context.js";
import { NETWORK_TOOL_NAMES } from "../tool-manifest.js";
import type { NetworkSessionCache, NotHqReason } from "../types.js";

// Network-surface whoami (spec ZMCP-20261123-001 §2, §3, §8; research
// sdd-workflow/research/network_whoami.md). Same staleness contract as the /mcp whoami
// (ZMCP-20260703-002) against NETWORK_TOOL_NAMES; one package version for both surfaces.

export const networkWhoamiTitle = "Who am I on Zooza Network?";

const networkWhoamiDescriptionBase = `Returns the connected user, the network HQ companies they can act on (each with its network and number of companies), and whether their tool list is stale. Call ONCE at the start of every conversation on Zooza Network.

How to interpret the response:
- 'status: "ok"' — at least one HQ company. With exactly one, network tools fill company_id themselves; with several, ask the user which network and pass that HQ's company_id.
- 'status: "no_network_access"' — signed in, but no company is a network HQ with the Manage Network permission. Surface 'status_message'; no network tool will work.
- 'status: "no_companies"' / '"invalid_user"' / '"api_error"' — surface 'status_message' verbatim.

'hq_companies[].company_count' counts every company in the network, including the HQ itself (the HQ is also a company in its own network). Say "companies", not "units".

Tool-list freshness — two signals, check BOTH:
1. Compare 'tool_surface.names' with the tools you have in THIS session; a missing name = stale client.
2. Compare 'server_version' with the [SURFACE_BUILD: …] marker at the end of THIS description; a difference = tool definitions changed since the client connected.
If either fires, tell the user once, briefly, to refresh the Zooza Network connector (toggle it off and on, or reconnect). Do not prompt otherwise.

Never surface 'sub', 'scopes' or 'checked_companies' reasons as codes — diagnostic only.`;

export const networkWhoamiDescription = `${networkWhoamiDescriptionBase}\n\n[SURFACE_BUILD: ${SERVER_VERSION}]`;

export const networkWhoamiInputSchema = {};

type Status = "ok" | "no_network_access" | "no_companies" | "invalid_user" | "api_error";

const REASON_TEXT: Record<NotHqReason, string> = {
  no_manage_network: "no Manage Network permission on this company",
  not_a_head: "not the HQ of a network",
  probe_failed: "could not be checked right now",
};

function release(visibleToolNames?: readonly string[]) {
  const names = visibleToolNames ?? NETWORK_TOOL_NAMES;
  return {
    server_version: SERVER_VERSION,
    tool_surface: {
      count: names.length,
      names,
      note: "Tools the live Zooza Network server exposes. If any of these are NOT in the tools you currently have available, the user's client is showing a stale tool list — tell them (once, briefly) to refresh their Zooza Network connector.",
    },
  };
}

function ok(payload: Record<string, unknown>, visibleToolNames?: readonly string[]): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify({ ...payload, ...release(visibleToolNames) }) }] };
}

/** Shapes the cached discovery for the model. Exported for tests. */
export function summariseNetworks(cache: NetworkSessionCache) {
  return {
    hq_companies: cache.hqs.map((h) => ({
      company_id: h.company_id,
      name: h.company_name,
      network_id: h.network_id,
      company_count: h.companies.length,
    })),
    checked_companies: cache.rejected.map((r) => ({
      company_id: r.company_id,
      name: r.company_name,
      not_hq_because: REASON_TEXT[r.reason],
    })),
  };
}

export async function runNetworkWhoami(
  ctx: RequestAuthContext,
  visibleToolNames?: readonly string[],
  deps?: DiscoveryDeps,
): Promise<ToolResult> {
  const scopes = ctx.claims ? Array.from(ctx.claims.scopes) : ["mcp:read", "mcp:write"];
  const server_region = ctx.claims?.region ?? null;

  let rawUser: unknown;
  try {
    rawUser = await zoozaFetch<unknown>("/user", { query: { widget_type: "unknown" } }, ctx.auth);
  } catch (error) {
    const message =
      error instanceof ZoozaApiError ? error.humanMessage : error instanceof Error ? error.message : String(error);
    return ok(
      {
        status: "api_error" satisfies Status,
        status_message: `Zooza is temporarily unreachable. Tell the user to try again in a moment. (Underlying: ${message})`,
        server_region,
        identity: {},
        hq_companies: [],
        scopes,
      },
      visibleToolNames,
    );
  }

  const { userValid, user_id, email, name } = extractIdentity(rawUser);
  const identity = { ...(user_id !== undefined ? { user_id } : {}), ...(email ? { email } : {}), ...(name ? { name } : {}) };
  const feedback = extractFeedbackStatus(rawUser);
  const base = { server_region, identity, scopes, ...feedback };

  if (userValid === false) {
    return ok(
      {
        ...base,
        status: "invalid_user" satisfies Status,
        status_message: "Your Zooza account is not active. Please contact your administrator to enable it.",
        hq_companies: [],
      },
      visibleToolNames,
    );
  }

  // Fresh company list from this /v1/user call; fall back to the session's.
  const fromUser = extractCompanies(rawUser);
  const companies = fromUser.length > 0 ? fromUser : ctx.session.companies;
  // A session whose bootstrap /v1/user soft-failed has no companies; heal it so the
  // lazy re-discovery in resolveNetworkCompany sees the same list.
  if (ctx.session.companies.length === 0 && fromUser.length > 0) ctx.session.companies = fromUser;
  if (companies.length === 0) {
    return ok(
      {
        ...base,
        status: "no_companies" satisfies Status,
        status_message:
          "You are signed in but no Zooza companies are linked to your account. Please contact your administrator.",
        hq_companies: [],
      },
      visibleToolNames,
    );
  }

  const cache = await ensureNetworks(ctx, { refresh: true, companies }, deps);
  const summary = summariseNetworks(cache);

  if (cache.hqs.length === 0) {
    return ok(
      {
        ...base,
        status: "no_network_access" satisfies Status,
        status_message: NO_NETWORK_ACCESS_MESSAGE.replace(/^no_network_access: /, ""),
        ...summary,
      },
      visibleToolNames,
    );
  }

  return ok(
    {
      ...base,
      status: "ok" satisfies Status,
      status_message:
        cache.hqs.length === 1
          ? `Network access via HQ company ${cache.hqs[0].company_name}. Network tools use it automatically.`
          : "Network access via several HQ companies. Ask the user which network to work on and pass that company_id.",
      ...summary,
    },
    visibleToolNames,
  );
}
