import type { ZoozaAuth } from "../../auth/types.js";
import type { NetworkHq } from "../types.js";
import {
  getDefaults,
  isAppendTarget,
  listViews,
  NETWORK_VIEW_TYPES,
  widgetCount,
  WRITE_VIEW_TYPE,
  type SavedView,
  type ViewsFetcher,
} from "../views-client.js";

// The user's network dashboards + where a chart may be saved (spec ZMCP-20261123-001 §10,
// "Where to save (target), offered in this order", decision 2026-11-23):
//   1) the user's default dashboard, if they may edit it;
//   2) another view they may edit;
//   3) a new private view;
//   4) a new shared view (every network manager sees it).

export interface DashboardEntry {
  view_id: number;
  name: string;
  view_type: string;
  visibility: string;
  is_owner: boolean;
  /** May a chart be added here: network_dashboard, permitted, and has a stored widgets array. */
  editable: boolean;
  /** null = no stored widgets array: the Network app shows its default charts. */
  widget_count: number | null;
  updated: string | null;
  is_default: boolean;
}

export interface DashboardsSnapshot {
  dashboards: DashboardEntry[];
  defaults: Record<string, number | null>;
  /** Views beyond the first page, per view type (never silently dropped). */
  not_listed: Record<string, number>;
}

export type TargetOption =
  | { target: number; label: string; reason: "default" | "editable" }
  | { target: "new_private" | "new_shared"; label: string; reason: "new" };

export async function loadDashboards(
  auth: ZoozaAuth,
  hq: NetworkHq,
  fetcher?: ViewsFetcher,
): Promise<{ ok: true; snapshot: DashboardsSnapshot } | { ok: false; error: string }> {
  const [lists, defaults] = await Promise.all([
    Promise.all(NETWORK_VIEW_TYPES.map((t) => listViews(auth, hq, t, fetcher))),
    getDefaults(auth, hq, fetcher),
  ]);
  const views: SavedView[] = [];
  const notListed: Record<string, number> = {};
  for (let i = 0; i < lists.length; i++) {
    const r = lists[i];
    if (!r.ok) return { ok: false, error: r.error };
    views.push(...r.views);
    if (r.total > r.views.length) notListed[NETWORK_VIEW_TYPES[i]] = r.total - r.views.length;
  }
  if (!defaults.ok) return { ok: false, error: defaults.error };
  const defaultIds = new Set(NETWORK_VIEW_TYPES.map((t) => defaults.defaults[t]).filter((v) => v !== undefined));
  const dashboards = views.map((v) => ({
    view_id: v.id,
    name: v.name,
    view_type: v.view_type,
    visibility: v.visibility,
    is_owner: v.is_owner,
    editable: isAppendTarget(v, hq.company_id),
    widget_count: widgetCount(v),
    updated: v.updated,
    is_default: defaultIds.has(v.id),
  }));
  const defaultsOut: Record<string, number | null> = {};
  for (const t of NETWORK_VIEW_TYPES) defaultsOut[t] = defaults.defaults[t] ?? null;
  return { ok: true, snapshot: { dashboards, defaults: defaultsOut, not_listed: notListed } };
}

/** Save targets in the agreed offer order. */
export function targetOptions(s: DashboardsSnapshot): TargetOption[] {
  const out: TargetOption[] = [];
  // Only `network_dashboard` views render widgets in the Network app; `editable` already
  // excludes reports_main and views still showing the app's default charts.
  const defaults = [s.defaults[WRITE_VIEW_TYPE]].filter((v): v is number => typeof v === "number");
  const seen = new Set<number>();
  for (const id of defaults) {
    const d = s.dashboards.find((x) => x.view_id === id);
    if (d && d.editable && !seen.has(id)) {
      out.push({ target: id, label: `${d.name} (your default dashboard)`, reason: "default" });
      seen.add(id);
    }
  }
  for (const d of s.dashboards) {
    if (!d.editable || seen.has(d.view_id)) continue;
    out.push({ target: d.view_id, label: `${d.name} (${d.visibility})`, reason: "editable" });
    seen.add(d.view_id);
  }
  out.push({ target: "new_private", label: "A new private dashboard (only you see it)", reason: "new" });
  out.push({ target: "new_shared", label: "A new shared dashboard (every network manager sees it)", reason: "new" });
  return out;
}
