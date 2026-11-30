import { withCompany } from "../auth/session-store.js";
import type { CompanyRef, ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError, zoozaFetch } from "../zooza.js";

// HQ detection for /mcp/network (spec ZMCP-20261123-001, Notes → "Slice 1 decisions").
//
// Handoff zooza-mcp-to-api-v1-20261123-001 is AGREED: `GET /v1/network` answers
// `{ id: int|null, is_head: bool, master_id: int|null, downstream, companies }` and a
// company in no network gets 200 with `id: null` (api-v1 `class/Network/Network.php:160-207`,
// get_info()). classifyHeadship reads `is_head` / `id: null` whenever they are present, and
// falls back to the slice-1 heuristic below only for an api-v1 that has not shipped them
// yet (drop the fallback once every region runs the new get_info()).
//
// Two gates, BOTH required (decision: the franchise-app rule):
//  1. Owner gate — `/v1/user` sent with X-ZOOZA-COMPANY=<company> lists, in
//     `user.permissions`, `{ permission: "manage_network", user_can: true }`. This is
//     the exact check the Network app makes (franchise-app `src/lib/auth-service.ts:160-168`);
//     the array is built per company by api-v1 `class/Permissions.php:36-63`. An owner
//     WITHOUT the explicit row is refused here even though api-v1 would serve them
//     (owner bypass in `common.php` user_can()) — deliberately the same as the app.
//  2. Headship probe — `GET /v1/network` with X-ZOOZA-COMPANY=<company> and
//     `X-ZOOZA-SCOPE: downstream` (what franchise-app sends on every request,
//     `franchise-app/src/lib/axios.ts:7`). api-v1 resolves the network by headship first
//     (`Network::for_request` / `headed_network_id` / `load_headed`,
//     api-v1 `class/Network/Network.php:54-157`) and answers `get_info()` =
//     `{ id, downstream, companies }` (`class/Zooza/Responses/Network.php:146`).
//     A member of exactly one network ALSO gets an `id` (legacy `load_network()`), but
//     its `downstream` is empty because that query filters `parent_id = company`.
//     A company in no network 500s on the unset typed `$id` (live, api-test 2026-11-23,
//     `Network.php:151`).
//     ⇒ head ⇔ HTTP 200 AND numeric `id` > 0 AND non-empty `downstream`.
//     Any 5xx, `low_permissions`, or a missing id ⇒ not a head. Never throws.
//     Known blind spot: a head whose network has zero active companies looks like a
//     member — acceptable until `is_head` lands (a head lists itself in `downstream`,
//     live: network 1 lists company 1, network 8 lists 182).

/** Header franchise-app sends on every network call; required by some network routes. */
export const NETWORK_SCOPE_HEADERS = { "X-ZOOZA-SCOPE": "downstream" } as const;

export type HeadshipProbe =
  | { head: true; network_id: number; downstream: number[]; companies: CompanyRef[] }
  | { head: false; reason: "member_or_none" | "low_permissions" | "server_error" | "request_failed" };

/** Raw outcome of `GET /v1/network` — what classifyHeadship decides on. */
export type NetworkInfoOutcome =
  | { ok: true; body: unknown }
  | { ok: false; status: number; text: string };

function toInt(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "string" && /^\d+$/.test(v)) return Number.parseInt(v, 10);
  return null;
}

function toCompanies(v: unknown): CompanyRef[] {
  if (!Array.isArray(v)) return [];
  const out: CompanyRef[] = [];
  for (const e of v) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    const id = toInt(o.id);
    if (id === null || id <= 0) continue;
    const name = typeof o.name === "string" && o.name.trim() !== "" ? o.name.trim() : `company ${id}`;
    out.push({ id, name });
  }
  return out;
}

/** Pure classification of a `GET /v1/network` outcome. Exported for tests. */
export function classifyHeadship(outcome: NetworkInfoOutcome): HeadshipProbe {
  if (!outcome.ok) {
    if (outcome.status >= 500) return { head: false, reason: "server_error" };
    if (outcome.text.includes("low_permissions")) return { head: false, reason: "low_permissions" };
    return { head: false, reason: "request_failed" };
  }
  const body = outcome.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { head: false, reason: "member_or_none" };
  }
  const o = body as Record<string, unknown>;
  const id = toInt(o.id);
  const downstream = Array.isArray(o.downstream)
    ? o.downstream.map(toInt).filter((n): n is number => n !== null && n > 0)
    : [];
  // Explicit answer (agreed handoff, api-v1 Network.php:191-205). `id: null` = in no
  // network; `is_head` decides member vs head — an HQ with no active companies is a
  // head too (the blind spot of the heuristic below).
  if ("is_head" in o || ("id" in o && o.id === null)) {
    if (o.is_head !== true || id === null || id <= 0) return { head: false, reason: "member_or_none" };
    return { head: true, network_id: id, downstream, companies: toCompanies(o.companies) };
  }
  // Fallback for an api-v1 without `is_head` (pre-handoff): head ⇔ id AND non-empty downstream.
  if (id === null || id <= 0 || downstream.length === 0) {
    return { head: false, reason: "member_or_none" };
  }
  return { head: true, network_id: id, downstream, companies: toCompanies(o.companies) };
}

/** Headship probe for one company. Never throws. */
export async function probeHeadship(auth: ZoozaAuth, companyId: number): Promise<HeadshipProbe> {
  let outcome: NetworkInfoOutcome;
  try {
    const body = await zoozaFetch<unknown>(
      "/network",
      { headers: { ...NETWORK_SCOPE_HEADERS } },
      withCompany(auth, companyId),
    );
    outcome = { ok: true, body };
  } catch (err) {
    outcome =
      err instanceof ZoozaApiError
        ? { ok: false, status: err.status, text: err.responseText }
        : { ok: false, status: 0, text: err instanceof Error ? err.message : String(err) };
  }
  return classifyHeadship(outcome);
}

/** Owner gate: does a `/v1/user` body (fetched FOR one company) grant Manage Network?
 *  Mirrors franchise-app `auth-service.ts:160-168` exactly. Pure; exported for tests. */
export function hasManageNetworkPermission(rawUser: unknown): boolean {
  if (!rawUser || typeof rawUser !== "object") return false;
  const user = (rawUser as Record<string, unknown>).user;
  if (!user || typeof user !== "object") return false;
  const permissions = (user as Record<string, unknown>).permissions;
  if (!Array.isArray(permissions)) return false;
  return permissions.some((p) => {
    if (!p || typeof p !== "object") return false;
    const e = p as Record<string, unknown>;
    // api-v1 casts user_can to bool (Permissions.php:63); 1 tolerated like the app's truthy check.
    return e.permission === "manage_network" && (e.user_can === true || e.user_can === 1);
  });
}

/** Owner gate for one company: `/v1/user` with that company as X-ZOOZA-COMPANY.
 *  `null` = the call failed (cannot tell). Never throws. */
export async function checkManageNetwork(auth: ZoozaAuth, companyId: number): Promise<boolean | null> {
  try {
    const raw = await zoozaFetch<unknown>(
      "/user",
      { query: { widget_type: "unknown" } },
      withCompany(auth, companyId),
    );
    return hasManageNetworkPermission(raw);
  } catch {
    return null;
  }
}
