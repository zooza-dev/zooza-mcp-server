import { withCompany } from "../auth/session-store.js";
import type { ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError, zoozaFetch, type ZoozaRequestOptions } from "../zooza.js";
import { hasWidgetsArray, widgetsState } from "./dashboard/widget-schema.js";
import { NETWORK_SCOPE_HEADERS } from "./headship.js";
import type { NetworkHq } from "./types.js";

// Saved views (`/v1/views`) for network dashboards (spec ZMCP-20261123-001 §10).
// api-v1 routes (`class/Zooza/Responses/Views.php:15-23`):
//   GET  views/?view_type=&status=&page=&page_size=  list — own + company-shared + network-shared
//        (string filters `view_type`, `visibility`, `status`; ints `page`, `page_size`, :203-206)
//   GET  views/default/                               the caller's `{view_type: view_id}` map (:36-53)
//   GET  views/{id}/                                  one view (:64-80)
//   POST views/                                       create (:114-123)
//   PUT  views/{id}/                                  update; optional `expected_updated` (:127-161)
// Every call: HQ company header + `X-ZOOZA-SCOPE: downstream` — network-wide sharing only
// applies with that header (`class/View.php:330-348`).

export const NETWORK_VIEW_TYPES = ["network_dashboard", "reports_main"] as const;
export type NetworkViewType = (typeof NETWORK_VIEW_TYPES)[number];

/** The only view type the Network app renders widgets for (franchise-app `pages/dashboard.tsx`).
 *  `reports_main` views may still be listed/read, but are never a chart save target. */
export const WRITE_VIEW_TYPE = "network_dashboard" as const;

/** Collection default page size is 50 (`class/Collection.php:14`); ask for more in one call. */
export const VIEWS_PAGE_SIZE = 100;

export interface SavedView {
  id: number;
  company_id: number | null;
  user_id: number | null;
  view_type: string;
  name: string;
  visibility: string;
  status: string;
  is_owner: boolean;
  /** "Y-m-d H:i:s" — the value `expected_updated` must echo (`class/View.php:491-512`). */
  updated: string | null;
  config: unknown;
}

export type ViewsFetcher = (auth: ZoozaAuth, path: string, options: ZoozaRequestOptions) => Promise<unknown>;
const defaultFetcher: ViewsFetcher = (auth, path, options) => zoozaFetch<unknown>(path, options, auth);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const int = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null;
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export function parseView(v: unknown): SavedView | null {
  if (!isObj(v)) return null;
  const id = int(v.id);
  if (id === null) return null;
  return {
    id,
    company_id: int(v.company_id),
    user_id: int(v.user_id),
    view_type: str(v.view_type),
    name: str(v.name) || `view ${id}`,
    visibility: str(v.visibility),
    status: str(v.status) || "active",
    is_owner: v.is_owner === true,
    updated: typeof v.updated === "string" && v.updated !== "" ? v.updated : null,
    config: v.config,
  };
}

/**
 * May this user (an HQ with the Manage Network row — enforced by network discovery) write
 * this view from the HQ company?
 *  - archived views are frozen (`class/View.php:365-369`);
 *  - only views owned by the CALLING company — another company's network-shared view is
 *    refused with `low_permissions` (`View.php:460-481`, handoff franchise-app-to-api-v1-
 *    20261123-001, decided 2026-11-24);
 *  - author always; a shared view also for `manage_network` (`View.php:169-183`).
 */
export function isEditableFrom(view: SavedView, hqCompanyId: number): boolean {
  if (view.status === "archived") return false;
  if (view.company_id !== hqCompanyId) return false;
  return view.is_owner || view.visibility === "shared";
}

/** Can a chart be appended to this view? Permission (`isEditableFrom`) plus: it is a
 *  `network_dashboard` and it has a stored `page.widgets` array (without one the Network app
 *  shows its code-defined default widgets, which appending would wipe). */
export function isAppendTarget(view: SavedView, hqCompanyId: number): boolean {
  return view.view_type === WRITE_VIEW_TYPE && isEditableFrom(view, hqCompanyId) && hasWidgetsArray(view.config);
}

/** Stored widget count; null when the view has no `page.widgets` array (Network app defaults). */
export function widgetCount(view: SavedView): number | null {
  return hasWidgetsArray(view.config) ? widgetsState(view.config).widgets.length : null;
}

function hdr(): Record<string, string> {
  return { ...NETWORK_SCOPE_HEADERS };
}

/** api-v1 error keys from an error body: `errors[]` entries, `error_data.registering_error[].key`
 *  (`common.php:2895-2897`), `error_log_raw[].key`. Match on keys, never on HTTP status. */
export function errorKeys(responseText: string): string[] {
  let body: unknown;
  try {
    body = JSON.parse(responseText);
  } catch {
    return [];
  }
  if (!isObj(body)) return [];
  const out = new Set<string>();
  for (const e of Array.isArray(body.errors) ? body.errors : []) {
    if (typeof e === "string") out.add(e);
    else if (isObj(e))
      for (const v of Object.values(e)) {
        if (typeof v === "string") out.add(v);
        else if (Array.isArray(v) && typeof v[0] === "string") out.add(v[0]);
      }
  }
  const reg = isObj(body.error_data) ? body.error_data.registering_error : undefined;
  for (const e of Array.isArray(reg) ? reg : []) if (isObj(e) && typeof e.key === "string") out.add(e.key);
  for (const e of Array.isArray(body.error_log_raw) ? body.error_log_raw : [])
    if (isObj(e) && typeof e.key === "string") out.add(e.key);
  return [...out];
}

/**
 * The stored row api-v1 attaches to a `view_conflict`. Views.php:155 sets
 * `$api->request['current_view']`, and an error response IS `$this->request`
 * (`common.php:2687`) — so `current_view` sits at the TOP level of the body, next to
 * `errors` (translated text, `common.php:2676-2680` → format_error :2800-2817) and
 * `error_log_raw[].key` (the untranslated key, `common.php:3605`).
 */
export function conflictCurrentView(responseText: string): SavedView | null {
  try {
    const body: unknown = JSON.parse(responseText);
    return isObj(body) ? parseView(body.current_view) : null;
  } catch {
    return null;
  }
}

export type ViewsCallError = { ok: false; keys: string[]; status: number; error: string; responseText: string };

function isJsonObject(text: string): boolean {
  try {
    const b: unknown = JSON.parse(text);
    return isObj(b);
  } catch {
    return false;
  }
}

/** Model-facing text carries api-v1's own message only for a 4xx with a structured body. A 5xx, a
 *  non-JSON body (PHP fatal, ingress page) or a transport error gets generic text; the detail goes
 *  to the server log only (same rule as chart-client.ts mapError). */
function asError(err: unknown, what: string): ViewsCallError {
  if (err instanceof ZoozaApiError) {
    const structured = err.status < 500 && isJsonObject(err.responseText);
    if (!structured) console.error(`[views] ${what}: ${err.message}`);
    return {
      ok: false,
      keys: errorKeys(err.responseText),
      status: err.status,
      error: structured
        ? `Zooza refused to ${what}. (Detail: ${err.humanMessage})`
        : `Zooza could not ${what} (HTTP ${err.status}).`,
      responseText: err.responseText,
    };
  }
  console.error(`[views] ${what}: ${err instanceof Error ? err.message : String(err)}`);
  return { ok: false, keys: [], status: 0, error: `Could not reach Zooza to ${what}. Try again in a moment.`, responseText: "" };
}

export async function listViews(
  auth: ZoozaAuth,
  hq: NetworkHq,
  viewType: NetworkViewType,
  fetcher: ViewsFetcher = defaultFetcher,
): Promise<{ ok: true; views: SavedView[]; total: number } | ViewsCallError> {
  try {
    const body = await fetcher(withCompany(auth, hq.company_id), "/views/", {
      query: { view_type: viewType, page: 1, page_size: VIEWS_PAGE_SIZE },
      headers: hdr(),
    });
    const list = isObj(body) && Array.isArray(body.data) ? body.data : Array.isArray(body) ? body : [];
    const views = list.map(parseView).filter((v): v is SavedView => v !== null);
    const total = isObj(body) ? (int(body.total) ?? views.length) : views.length;
    return { ok: true, views, total };
  } catch (err) {
    return asError(err, "list the dashboards");
  }
}

/** The caller's whole default-view map (`Views.php:36-53`, read in app 131's row for network
 *  view types once handoff franchise-app-to-api-v1-20261123-002 ships). */
export async function getDefaults(
  auth: ZoozaAuth,
  hq: NetworkHq,
  fetcher: ViewsFetcher = defaultFetcher,
): Promise<{ ok: true; defaults: Record<string, number> } | ViewsCallError> {
  try {
    const body = await fetcher(withCompany(auth, hq.company_id), "/views/default/", { headers: hdr() });
    const out: Record<string, number> = {};
    if (isObj(body)) for (const [k, v] of Object.entries(body)) if (int(v) !== null) out[k] = int(v)!;
    return { ok: true, defaults: out };
  } catch (err) {
    return asError(err, "read the default dashboard");
  }
}

export async function getView(
  auth: ZoozaAuth,
  hq: NetworkHq,
  id: number,
  fetcher: ViewsFetcher = defaultFetcher,
): Promise<{ ok: true; view: SavedView } | ViewsCallError> {
  try {
    const body = await fetcher(withCompany(auth, hq.company_id), `/views/${id}/`, { headers: hdr() });
    const view = parseView(body);
    if (!view) return { ok: false, keys: [], status: 200, error: `Zooza returned no readable view ${id}.`, responseText: "" };
    return { ok: true, view };
  } catch (err) {
    return asError(err, `read dashboard ${id}`);
  }
}

export async function putViewConfig(
  auth: ZoozaAuth,
  companyId: number,
  id: number,
  config: unknown,
  expectedUpdated: string,
  fetcher: ViewsFetcher = defaultFetcher,
): Promise<{ ok: true; view: SavedView | null } | ViewsCallError> {
  try {
    const body = await fetcher(withCompany(auth, companyId), `/views/${id}/`, {
      method: "PUT",
      body: { config, expected_updated: expectedUpdated },
      headers: hdr(),
    });
    return { ok: true, view: parseView(body) };
  } catch (err) {
    return asError(err, "save the dashboard");
  }
}

export async function createView(
  auth: ZoozaAuth,
  companyId: number,
  input: { view_type: NetworkViewType; name: string; visibility: "private" | "shared"; config: unknown },
  fetcher: ViewsFetcher = defaultFetcher,
): Promise<{ ok: true; view: SavedView | null } | ViewsCallError> {
  try {
    const body = await fetcher(withCompany(auth, companyId), "/views/", {
      method: "POST",
      body: input,
      headers: hdr(),
    });
    return { ok: true, view: parseView(body) };
  } catch (err) {
    return asError(err, "create the dashboard");
  }
}
