import { z } from "zod";
import type { RequestAuthContext, ZoozaAuth } from "../../auth/types.js";
import type { ToolResult } from "../../server/wrappers.js";
import { dualPhaseConfirmedSchema, dualPhaseTokenSchema, resolveDualPhase } from "../../tools/dual-phase.js";
import { DASHBOARDS_NEED_NETWORK_KEY, isNetworkKeyFallback } from "../api-key.js";
import {
  claimDashboardPlan,
  getDashboardPlan,
  invalidateDashboardPlan,
  markDashboardPlanUsed,
  releaseDashboardPlan,
  saveDashboardPlan,
  type DashboardPlan,
  type DashboardPlanLookup,
  type DashboardTarget,
} from "../dashboard/plan-store.js";
import { loadDashboards, targetOptions } from "../dashboard/targets.js";
import { appendWidget, checkAppend, hasWidgetsArray, NO_WIDGETS_ARRAY_MESSAGE, checkNewDashboard, newDashboardConfig, type StoredWidget } from "../dashboard/widget-schema.js";
import { checkManageNetwork } from "../headship.js";
import type { NetworkHq } from "../types.js";
import {
  conflictCurrentView,
  createView,
  getView,
  isEditableFrom,
  WRITE_VIEW_TYPE,
  putViewConfig,
  type ViewsCallError,
  type ViewsFetcher,
} from "../views-client.js";
import { CHART_VALUES_NOTE, chartDefinitionShape, chartJson, prepareChart, type ChartDeps } from "./chart-common.js";
import { errorResult, hqCompanyIdField, jsonResult } from "./report-common.js";

// network_add_chart_to_dashboard — dual-phase `add` (spec ZMCP-20261123-001 §10).
// Preview (no token): permission row, chart from POST /network/chart (see
// ../chart-client.ts), target view read + caps / envelope / widgets_version checked, the
// loaded `updated` stored in the plan. Apply (token + confirmed): append the widget and
// `PUT /views/{id}/` with `expected_updated` (or `POST /views/` for a new dashboard).
//
// Conflict (agreed handoff franchise-app-to-api-v1-20261123-001): api-v1 answers a stale
// `expected_updated` with HTTP 400 + error key `view_conflict` and the current row
// (`class/View.php:531-581`, `Responses/Views.php:151-157`). We match the KEY, never the
// status; nothing is written, the plan is dropped, the operator is asked to re-preview.
// No automatic retry.
//
// One preview → at most one write: apply claims the plan synchronously right before the
// write, so a second concurrent apply is refused. A definite api-v1 rejection (4xx with an
// error key) releases it for ONE retry; a transport error / 5xx / unreadable answer keeps it
// spent — the write may have landed, so the operator checks the dashboard first.

export const networkAddChartToDashboardTitle = "Add a chart to a network dashboard (preview, then apply)";

export const networkAddChartToDashboardDescription =
  "Saves a network chart into one of the user's Network-app dashboards. TWO CALLS. First WITHOUT `token`: pass the chart definition (as network_preview_chart) and `target`; " +
  "returns a preview (chart, dashboard, who will see it) and a token. Without `target` it lists where the chart can " +
  "go, in the order to offer: the user's default dashboard, another dashboard they may edit, a new private one, a " +
  "new shared one — ask the user. Only network dashboards that have their own saved layout (even an empty one) can be added to; one still " +
  "showing the Network app's default charts is not offered (save to a new dashboard instead). Second call: `token` + `confirmed: true` only. If the dashboard changed since the " +
  "preview, nothing is written — run the preview again.";

const opt = Object.fromEntries(Object.entries(chartDefinitionShape).map(([k, s]) => [k, s.optional()])) as {
  [K in keyof typeof chartDefinitionShape]: z.ZodOptional<(typeof chartDefinitionShape)[K]>;
};

export const networkAddChartToDashboardInputSchema = {
  company_id: hqCompanyIdField,
  token: dualPhaseTokenSchema,
  confirmed: dualPhaseConfirmedSchema,
  target: z
    .union([z.number().int().positive(), z.enum(["new_private", "new_shared"])])
    .optional()
    .describe(
      'FIRST call: where to save — a dashboard view_id (network_list_dashboards), "new_private" or "new_shared". ' +
        "Omit to get the options; ask the user.",
    ),
  name: z.string().min(1).max(255).optional().describe("Name for a new dashboard (new_private / new_shared)."),
  ...opt,
};

export interface AddChartDeps extends ChartDeps {
  viewsFetcher?: ViewsFetcher;
  checkPermission?: (auth: ZoozaAuth, companyId: number) => Promise<boolean | null>;
}

const DEFAULT_NEW_NAME = "Charts from the assistant";

const SHARED_WARNING = "Shared dashboard: visible to every network manager.";

async function permissionError(ctx: RequestAuthContext, hq: NetworkHq, deps: AddChartDeps): Promise<string | null> {
  // Contract "Writing": MCP requires the manage_network permission row — stricter than
  // api-v1's owner bypass (`common.php:4494`, ZOOZA-4954). Checked fresh on every phase.
  const allowed = await (deps.checkPermission ?? checkManageNetwork)(ctx.auth, hq.company_id);
  if (allowed === null) return "Could not verify the Manage Network permission right now — nothing was saved. Try again in a moment.";
  if (!allowed) {
    return (
      `Saving to dashboards needs the Manage Network permission on ${hq.company_name}, which this user does not have. ` +
      "Nothing was saved. Ask the HQ administrator to grant it."
    );
  }
  return null;
}

async function preview(raw: Record<string, unknown>, ctx: RequestAuthContext, hq: NetworkHq, deps: AddChartDeps, now: Date) {
  const perm = await permissionError(ctx, hq, deps);
  if (perm) return errorResult(perm);

  const { company_id: _c, token: _t, confirmed: _f, target, name, ...definitionArgs } = raw;

  if (target === undefined || target === null) {
    const loaded = await loadDashboards(ctx.auth, hq, deps.viewsFetcher);
    if (!loaded.ok) return errorResult(loaded.error);
    const options = targetOptions(loaded.snapshot);
    return errorResult(
      "target is required — ask the user where to save the chart, offering these in this order: " +
        options.map((o, i) => `${i + 1}) ${o.label} → target ${JSON.stringify(o.target)}`).join("; ") +
        ". Then call again with that target.",
    );
  }

  const prepared = await prepareChart(definitionArgs, ctx, hq, { ...deps, now });
  if (!prepared.ok) return errorResult(prepared.error);
  const chart = prepared.chart;
  const widget = chart.draft_widget;

  let planTarget: DashboardTarget;
  if (target === "new_private" || target === "new_shared") {
    const visibility = target === "new_shared" ? "shared" : "private";
    const viewName = typeof name === "string" && name.trim() !== "" ? name.trim() : DEFAULT_NEW_NAME;
    const problem = checkNewDashboard(widget);
    if (problem) return errorResult(problem);
    planTarget = { kind: "new", view_type: "network_dashboard", name: viewName, visibility };
  } else if (typeof target === "number") {
    const got = await getView(ctx.auth, hq, target, deps.viewsFetcher);
    if (!got.ok) {
      if (got.keys.includes("resource_not_found")) {
        return errorResult(`Dashboard ${target} does not exist or this user cannot see it. List them with network_list_dashboards.`);
      }
      return errorResult(got.error);
    }
    const v = got.view;
    if (v.view_type !== WRITE_VIEW_TYPE) {
      return errorResult(`View ${target} ("${v.name}") is not a network dashboard (type ${v.view_type}). Pick one from network_list_dashboards.`);
    }
    if (!isEditableFrom(v, hq.company_id)) {
      return errorResult(
        `This user may not add to "${v.name}" from ${hq.company_name} (it is archived, belongs to another company, ` +
          "or is someone else's private view). Offer another dashboard or a new one.",
      );
    }
    if (!v.updated) return errorResult(`Zooza did not return the version of "${v.name}", so it cannot be saved safely. Nothing was changed.`);
    // checkAppend refuses a config that is not an object, so the cast below is safe.
    const problem = checkAppend(v.config, widget);
    if (problem) return errorResult(problem);
    planTarget = {
      kind: "existing",
      view_id: v.id,
      view_name: v.name,
      view_type: v.view_type,
      visibility: v.visibility,
      expected_updated: v.updated,
      config: v.config as Record<string, unknown>,
    };
  } else {
    return errorResult('target must be a dashboard view_id, "new_private" or "new_shared".');
  }

  const plan: DashboardPlan = { company_id: hq.company_id, sub: ctx.session.sub, target: planTarget, widget };
  const saved = saveDashboardPlan(plan, now.getTime());
  const visibility = planTarget.visibility;
  return jsonResult({
    status: "preview",
    token: saved.token,
    expires_in_seconds: saved.expires_in_seconds,
    target:
      planTarget.kind === "existing"
        ? { view_id: planTarget.view_id, name: planTarget.view_name, view_type: planTarget.view_type, new: false }
        : { name: planTarget.name, view_type: planTarget.view_type, new: true },
    visibility,
    visible_to: visibility === "shared" ? "every network manager" : "only this user",
    chart: chartJson(chart, hq),
    widget,
    warnings: visibility === "shared" ? [SHARED_WARNING] : [],
    note: CHART_VALUES_NOTE,
    next: "Show this preview to the user. If they approve, call again with only token and confirmed: true.",
  });
}

function tokenError(lookup: Exclude<DashboardPlanLookup, { ok: true }>): ToolResult {
  if (lookup.reason === "in_flight") {
    return errorResult(
      "This preview is already being saved by another call. Wait for that result — do not apply it again.",
    );
  }
  return errorResult(
    `This preview token is ${lookup.reason}. Run network_add_chart_to_dashboard again without a token for a fresh preview.`,
  );
}

function conflictMessage(name: string, e: ViewsCallError): string {
  const current = conflictCurrentView(e.responseText);
  const when = current?.updated ? ` (last changed ${current.updated})` : "";
  return (
    `view_conflict: Dashboard "${name}" changed since the preview${when}. Nothing was overwritten and nothing was ` +
    "saved. This preview is no longer valid — run network_add_chart_to_dashboard again WITHOUT a token to preview " +
    "against the current dashboard. Do not retry automatically."
  );
}

/** Gateway / auth statuses that refuse a request before api-v1 writes anything. */
const REFUSED_STATUSES = [401, 403, 413, 429];
/** api-v1 keys that mean a transient failure: the same request may succeed on a second try. */
const TRANSIENT_KEYS = ["update_failed", "insert_failed"];

/** api-v1 refused the request with an error key, or a gateway / auth layer refused it: nothing was written. */
function isDefiniteRejection(e: ViewsCallError): boolean {
  if (REFUSED_STATUSES.includes(e.status)) return true;
  return e.status >= 400 && e.status < 500 && e.keys.length > 0;
}

/** A failed write that is not one of the specially handled keys. */
function writeFailed(token: string, name: string, e: ViewsCallError): ToolResult {
  if (isDefiniteRejection(e)) {
    // Resending the identical request only makes sense for a transient api-v1 failure.
    const retry = e.keys.some((k) => TRANSIENT_KEYS.includes(k)) && releaseDashboardPlan(token);
    if (!retry) markDashboardPlanUsed(token);
    return errorResult(
      `${e.error} Nothing was saved; ` +
        (retry
          ? "the preview token stays valid for one retry."
          : "run network_add_chart_to_dashboard again without a token for a fresh preview."),
    );
  }
  markDashboardPlanUsed(token);
  return errorResult(
    `${e.error} Zooza did not confirm the save, so the chart may or may not have been added to "${name}". ` +
      "Do NOT apply or preview again yet: ask the user to check that dashboard in the Network app first. " +
      "This token cannot be reused.",
  );
}

async function apply(token: string, ctx: RequestAuthContext, hq: NetworkHq, deps: AddChartDeps, now: Date) {
  const lookup = getDashboardPlan(token, now.getTime());
  if (!lookup.ok) return tokenError(lookup);
  const plan = lookup.plan;
  if (plan.sub !== ctx.session.sub) {
    return errorResult("This preview was made by another user. Run network_add_chart_to_dashboard again without a token.");
  }
  if (plan.company_id !== hq.company_id) {
    return errorResult("This preview belongs to another HQ company. Run the preview again for this network.");
  }
  const perm = await permissionError(ctx, hq, deps);
  if (perm) return errorResult(perm);

  // A stale preview / explicit id must not reach a view that is not a valid append target.
  if (plan.target.kind === "existing" && (plan.target.view_type !== WRITE_VIEW_TYPE || !hasWidgetsArray(plan.target.config))) {
    invalidateDashboardPlan(token);
    return errorResult(
      plan.target.view_type !== WRITE_VIEW_TYPE
        ? `"${plan.target.view_name}" is not a network dashboard the Network app shows charts for. Nothing was saved. Offer a network dashboard or a new one.`
        : `${NO_WIDGETS_ARRAY_MESSAGE} Nothing was saved.`,
    );
  }

  // Claim right before the write (synchronous): a concurrent apply now sees in_flight.
  const claimed = claimDashboardPlan(token, now.getTime());
  if (!claimed.ok) return tokenError(claimed);

  // The widget was validated at preview and the plan is immutable — only re-stamp it.
  const widget: StoredWidget = { ...plan.widget, created_at: now.toISOString() };

  if (plan.target.kind === "new") {
    const t = plan.target;
    const created = await createView(
      ctx.auth,
      plan.company_id,
      { view_type: t.view_type, name: t.name, visibility: t.visibility, config: newDashboardConfig(widget) },
      deps.viewsFetcher,
    );
    if (!created.ok) {
      if (created.keys.includes("low_permissions")) {
        invalidateDashboardPlan(token);
        return errorResult("Zooza refused to create the dashboard: this user may not create network dashboards here (low_permissions). Nothing was saved.");
      }
      return writeFailed(token, t.name, created);
    }
    markDashboardPlanUsed(token);
    return jsonResult({
      status: "applied",
      dashboard: { view_id: created.view?.id ?? null, name: t.name, new: true, visibility: t.visibility },
      widget_id: widget.id,
      note: "Saved. It appears in the Network app on the next load of that dashboard.",
    });
  }

  const t = plan.target;
  const put = await putViewConfig(ctx.auth, plan.company_id, t.view_id, appendWidget(t.config, widget), t.expected_updated, deps.viewsFetcher);
  if (!put.ok) {
    if (put.keys.includes("view_conflict")) {
      invalidateDashboardPlan(token);
      return errorResult(conflictMessage(t.view_name, put));
    }
    if (put.keys.includes("low_permissions")) {
      invalidateDashboardPlan(token);
      return errorResult(
        `Zooza refused to change "${t.view_name}": it belongs to another company in the network, or this user may not ` +
          "edit it (low_permissions). Nothing was saved. Offer one of the user's own dashboards or a new one.",
      );
    }
    if (put.keys.includes("resource_not_found")) {
      invalidateDashboardPlan(token);
      return errorResult(`Dashboard "${t.view_name}" no longer exists or is no longer visible. Nothing was saved.`);
    }
    return writeFailed(token, t.view_name, put);
  }
  markDashboardPlanUsed(token);
  return jsonResult({
    status: "applied",
    dashboard: { view_id: t.view_id, name: t.view_name, new: false, visibility: t.visibility },
    widget_id: widget.id,
    updated: put.view?.updated ?? null,
    note: "Saved. It appears in the Network app on the next load of that dashboard.",
  });
}

export async function runNetworkAddChartToDashboard(
  rawArgs: unknown,
  ctx: RequestAuthContext,
  hq: NetworkHq,
  deps: AddChartDeps = {},
): Promise<ToolResult> {
  // Without the network-MCP key a view would be stored under app 1 — invisible to the
  // Network app (src/network/api-key.ts). Refuse both phases.
  if (isNetworkKeyFallback()) return errorResult(DASHBOARDS_NEED_NETWORK_KEY);
  const decision = resolveDualPhase(rawArgs);
  if (decision.kind === "error") return errorResult(decision.message);
  const now = deps.now ?? new Date();
  if (decision.kind === "apply") return apply(decision.token, ctx, hq, deps, now);
  return preview((rawArgs ?? {}) as Record<string, unknown>, ctx, hq, deps, now);
}
