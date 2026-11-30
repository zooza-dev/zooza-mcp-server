import type { CompanyRef } from "../auth/types.js";

/** One company the caller may act on as network HQ: it heads a network AND the user
 *  holds Manage Network on it (see headship.ts). */
export interface NetworkHq {
  /** The HQ company — sent as X-ZOOZA-COMPANY on every network call. */
  company_id: number;
  company_name: string;
  /** `networks.id` the HQ heads. Only ever taken from this cache, never from model input. */
  network_id: number;
  /** Active companies of the network, as `GET /v1/network` lists them. Includes the
   *  HQ itself — a head is a company in its own network (live, api-test 2026-11-23). */
  companies: CompanyRef[];
}

/** Why a session company did not qualify as an HQ — kept for whoami's explanation. */
export type NotHqReason =
  | "no_manage_network" // /v1/user permissions for that company lack manage_network.user_can
  | "not_a_head" // headship probe: member of a network, or in none
  | "probe_failed"; // /v1/user or GET /v1/network failed for that company

export interface NetworkSessionCache {
  /** Epoch ms of the discovery run that produced this cache. */
  discovered_at: number;
  hqs: NetworkHq[];
  /** Session companies that were checked and did not qualify, with the reason.
   *  `uncertain`: the probe answered 5xx — shown as not_a_head, but the cache is kept short. */
  rejected: Array<{ company_id: number; company_name: string; reason: NotHqReason; uncertain?: true }>;
}
