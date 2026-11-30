import type { CompanyRef, RequestAuthContext, ZoozaAuth } from "../auth/types.js";
import type { ToolResult } from "../server/wrappers.js";
import { dashboardPlanCompany } from "./dashboard/plan-store.js";
import { checkManageNetwork, probeHeadship, type HeadshipProbe } from "./headship.js";
import { mapLimit } from "./report-client.js";
import { errorResult } from "./tools/report-common.js";
import type { NetworkHq, NetworkSessionCache, NotHqReason } from "./types.js";

// Network context for /mcp/network (spec ZMCP-20261123-001 §2): which HQ company a
// call acts on, and the `networks.id` behind it. Discovery runs inside the network
// whoami and lazily on the first network tool call; the result is cached on the
// in-memory session (per replica — no DB, no background job, no cross-node state).

/** A discovery with at least one HQ and no failed check is reused this long; network
 *  whoami always refreshes. */
export const NETWORK_CACHE_TTL_MS = 30 * 60 * 1000;
/** A discovery with no HQ, any `probe_failed`, or any 5xx probe (`uncertain`) is reused only this long — an
 *  api-v1 blip (incl. a 5xx probe read as "not a head", headship.ts) heals within a minute. */
export const NETWORK_CACHE_SHORT_TTL_MS = 60 * 1000;

/** Parallel company checks per discovery (each costs two api-v1 calls). */
const DISCOVERY_CONCURRENCY = 4;

export interface DiscoveryDeps {
  checkPermission: (auth: ZoozaAuth, companyId: number) => Promise<boolean | null>;
  probe: (auth: ZoozaAuth, companyId: number) => Promise<HeadshipProbe>;
  now: () => number;
}

const DEFAULT_DEPS: DiscoveryDeps = {
  checkPermission: checkManageNetwork,
  probe: probeHeadship,
  now: () => Date.now(),
};

/** Checks every company: owner gate first (cheap refusal), then the headship probe. */
export async function discoverNetworks(
  auth: ZoozaAuth,
  companies: CompanyRef[],
  deps: DiscoveryDeps = DEFAULT_DEPS,
): Promise<NetworkSessionCache> {
  type Checked = { hq: NetworkHq } | { rejected: NetworkSessionCache["rejected"][number] };
  const results = await mapLimit<CompanyRef, Checked>(companies, DISCOVERY_CONCURRENCY, async (c) => {
    const reject = (reason: NotHqReason, uncertain = false): Checked => ({
      rejected: { company_id: c.id, company_name: c.name, reason, ...(uncertain ? { uncertain: true as const } : {}) },
    });
    const allowed = await deps.checkPermission(auth, c.id);
    if (allowed === null) return reject("probe_failed");
    if (!allowed) return reject("no_manage_network");
    const probe = await deps.probe(auth, c.id);
    if (!probe.head) {
      // 5xx / low_permissions / member ⇒ not a head (headship.ts); only a transport-level
      // failure is reported as "could not check". A 5xx stays "not a head" on purpose: an
      // api-v1 without the headship handoff answers 500 for a company in no network
      // (`class/Network/Network.php:151`), so a 5xx alone cannot tell a blip from "no
      // network". It is marked `uncertain` so the whole result gets the short TTL — a blip
      // on one of several HQs heals within a minute instead of hiding that HQ for 30 min.
      if (probe.reason === "request_failed") return reject("probe_failed");
      return reject("not_a_head", probe.reason === "server_error");
    }
    return {
      hq: { company_id: c.id, company_name: c.name, network_id: probe.network_id, companies: probe.companies },
    };
  });
  const cache: NetworkSessionCache = { discovered_at: deps.now(), hqs: [], rejected: [] };
  for (const r of results) {
    if ("hq" in r) cache.hqs.push(r.hq);
    else cache.rejected.push(r.rejected);
  }
  return cache;
}

/** How long a discovery result may be reused. */
export function networkCacheTtl(cache: NetworkSessionCache): number {
  const shaky =
    cache.hqs.length === 0 || cache.rejected.some((r) => r.reason === "probe_failed" || r.uncertain === true);
  return shaky ? NETWORK_CACHE_SHORT_TTL_MS : NETWORK_CACHE_TTL_MS;
}

/**
 * Cached network context for this session; discovers when absent or past its TTL.
 * Concurrent callers share ONE in-flight discovery (promise on the session object —
 * per replica, in memory), so parallel tool calls do not each probe every company.
 */
export async function ensureNetworks(
  ctx: RequestAuthContext,
  opts: { refresh?: boolean; companies?: CompanyRef[] } = {},
  deps: DiscoveryDeps = DEFAULT_DEPS,
): Promise<NetworkSessionCache> {
  const session = ctx.session;
  const cached = session.networks;
  if (!opts.refresh && cached && deps.now() - cached.discovered_at < networkCacheTtl(cached)) return cached;
  if (session.networksInFlight) return session.networksInFlight;
  const run: Promise<NetworkSessionCache> = discoverNetworks(ctx.auth, opts.companies ?? session.companies, deps)
    .then((fresh) => {
      session.networks = fresh;
      return fresh;
    })
    .finally(() => {
      if (session.networksInFlight === run) session.networksInFlight = undefined;
    });
  session.networksInFlight = run;
  return run;
}

export const NO_NETWORK_ACCESS_MESSAGE =
  "no_network_access: none of this user's companies gives access to Zooza Network. Network tools need a company " +
  "that is the HQ (head) of a network AND the Manage Network permission on that company. Tell the user to ask " +
  "their HQ administrator to grant Manage Network on the HQ company — or, if they run a single company, to use " +
  "the regular Zooza connector instead.";

function hqOptions(hqs: NetworkHq[]): string {
  return hqs.map((h) => `${h.company_id} (${h.company_name})`).join(", ");
}

/**
 * Network analogue of resolveCompanyId. Picks the HQ company a network tool acts on
 * and hands the handler the cached HQ entry — so `networks.id` always comes from the
 * session, never from the model.
 *
 * - `company_id` given → must be one of the user's HQ companies, else a directive error.
 * - omitted, a dual-phase apply `token` whose stored plan names one of the user's HQs →
 *   that HQ (like /mcp's resolveCompanyId: the plan already holds the company, so a
 *   multi-HQ user need not resend it). Unknown/expired token → the normal path below; the
 *   tool then reports the token error.
 * - omitted, exactly one HQ → auto-filled.
 * - omitted, several HQs → directive error listing them.
 * - no HQ at all → the "no network access" error.
 *
 * Wraps the handler BEFORE its own zod parse; sits inside audit() + scopeGuard().
 */
export function resolveNetworkCompany<Args extends Record<string, unknown>>(
  ctx: RequestAuthContext,
  handler: (args: Args & { company_id: number }, hq: NetworkHq) => Promise<ToolResult>,
  deps: DiscoveryDeps = DEFAULT_DEPS,
): (args: Args) => Promise<ToolResult> {
  return async (args) => {
    const incoming = (args ?? ({} as Args)) as Args & { company_id?: unknown; token?: unknown };
    if (ctx.session.companies.length === 0) {
      return errorResult(
        "No companies available in this session. Call `whoami` first, then retry this tool.",
      );
    }
    const { hqs } = await ensureNetworks(ctx, {}, deps);
    if (hqs.length === 0) return errorResult(NO_NETWORK_ACCESS_MESSAGE);

    const requested = incoming.company_id;
    if (requested !== undefined && requested !== null) {
      const id = typeof requested === "number" ? requested : Number(requested);
      const hq = hqs.find((h) => h.company_id === id);
      if (!hq) {
        return errorResult(
          `company_id ${String(requested)} is not one of this user's network HQ companies. ` +
            `Network tools act on an HQ company — use one of: ${hqOptions(hqs)}.`,
        );
      }
      return handler({ ...incoming, company_id: hq.company_id } as Args & { company_id: number }, hq);
    }
    if (typeof incoming.token === "string" && incoming.token.trim() !== "") {
      const planCompany = dashboardPlanCompany(incoming.token);
      const hq = hqs.find((h) => h.company_id === planCompany);
      if (hq) return handler({ ...incoming, company_id: hq.company_id } as Args & { company_id: number }, hq);
    }
    if (hqs.length === 1) {
      return handler({ ...incoming, company_id: hqs[0].company_id } as Args & { company_id: number }, hqs[0]);
    }
    return errorResult(
      `company_id is required — this user is HQ of several networks. Ask the user which network (HQ company) ` +
        `to use, then pass that id explicitly. Options: ${hqOptions(hqs)}.`,
    );
  };
}
