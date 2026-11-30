import { randomUUID } from "node:crypto";
import type { StoredWidget } from "./widget-schema.js";

// In-memory plans for network_add_chart_to_dashboard (dual-phase, spec ZMCP-20261123-001 §10).
// Same model as src/tools/course-settings-plan-store.ts: module-level Map, 15-minute TTL.
//
// Replica-local by design (spec Notes → "Multi-replica / DB impact"): a token is only valid
// on the replica that issued it — no DB, no shared store, no new infra. Preview → apply
// therefore relies on sticky routing to one replica, exactly like every existing dual-phase
// tool on /mcp. A token that lands on another replica reads as "unknown", and that message
// already tells the model to run the preview again.

export type DashboardTarget =
  | {
      kind: "existing";
      view_id: number;
      view_name: string;
      view_type: string;
      visibility: string;
      /** `updated` read at preview — sent back as `expected_updated` (handoff
       *  franchise-app-to-api-v1-20261123-001). */
      expected_updated: string;
      /** The config read at preview; apply appends to exactly this copy. */
      config: Record<string, unknown>;
    }
  | { kind: "new"; view_type: "network_dashboard"; name: string; visibility: "private" | "shared" };

export interface DashboardPlan {
  /** HQ company — frozen at preview; apply never reads it from args. */
  company_id: number;
  /** The user who previewed (`session.sub`); apply by anyone else is refused. */
  sub: string;
  target: DashboardTarget;
  /** Stored widget (Network-app shape), validated at preview; `created_at` is re-stamped at apply. */
  widget: StoredWidget;
}

/** ready → in_flight (claimed by one apply) → used; a definite upstream rejection may
 *  put it back to ready once. */
type PlanState = "ready" | "in_flight" | "used";

interface Stored {
  plan: DashboardPlan;
  expiresAt: number;
  state: PlanState;
  retriesLeft: number;
}

export const DASHBOARD_PLAN_TTL_MS = 15 * 60 * 1000;
const store = new Map<string, Stored>();

function prune(now: number): void {
  for (const [t, e] of store) if (e.expiresAt <= now) store.delete(t);
}

export function saveDashboardPlan(plan: DashboardPlan, now: number = Date.now()): { token: string; expires_in_seconds: number } {
  prune(now);
  const token = `ndb_p_${randomUUID()}`;
  store.set(token, { plan, expiresAt: now + DASHBOARD_PLAN_TTL_MS, state: "ready", retriesLeft: 1 });
  return { token, expires_in_seconds: Math.floor(DASHBOARD_PLAN_TTL_MS / 1000) };
}

export type DashboardPlanLookup =
  | { ok: true; plan: DashboardPlan }
  | { ok: false; reason: "unknown" | "expired" | "used" | "in_flight" };

export function getDashboardPlan(token: string, now: number = Date.now()): DashboardPlanLookup {
  const e = store.get(token);
  if (!e) return { ok: false, reason: "unknown" };
  if (e.expiresAt <= now) {
    store.delete(token);
    return { ok: false, reason: "expired" };
  }
  if (e.state !== "ready") return { ok: false, reason: e.state };
  return { ok: true, plan: e.plan };
}

/** HQ company of a live plan (any state), or null for an unknown / expired token. Lets
 *  resolveNetworkCompany pick the HQ for an apply call that carries only the token. */
export function dashboardPlanCompany(token: string, now: number = Date.now()): number | null {
  const e = store.get(token);
  return e && e.expiresAt > now ? e.plan.company_id : null;
}

/**
 * Claims a ready plan for one apply, synchronously — call it right before the write. A
 * second apply arriving while the first is in flight (or after it) is refused here, so
 * one preview can never produce two writes.
 */
export function claimDashboardPlan(token: string, now: number = Date.now()): DashboardPlanLookup {
  const lookup = getDashboardPlan(token, now);
  if (lookup.ok) store.get(token)!.state = "in_flight";
  return lookup;
}

/** The write succeeded, or its outcome is unknown — the token is spent either way. */
export function markDashboardPlanUsed(token: string): void {
  const e = store.get(token);
  if (e) e.state = "used";
}

/** api-v1 definitely refused the write (nothing saved): allow ONE more apply with this
 *  token. Returns whether a retry is allowed; otherwise the token stays spent. */
export function releaseDashboardPlan(token: string): boolean {
  const e = store.get(token);
  if (!e || e.retriesLeft <= 0) {
    if (e) e.state = "used";
    return false;
  }
  e.retriesLeft -= 1;
  e.state = "ready";
  return true;
}

/** Drop a plan whose loaded view is stale (view_conflict) — a retry must re-preview. */
export function invalidateDashboardPlan(token: string): void {
  store.delete(token);
}

/** Test helper — never call from tool code. */
export function clearDashboardPlans(): void {
  store.clear();
}
