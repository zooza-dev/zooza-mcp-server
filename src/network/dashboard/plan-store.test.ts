import { beforeEach, describe, expect, it } from "vitest";
import {
  DASHBOARD_PLAN_TTL_MS,
  clearDashboardPlans,
  dashboardPlanCompany,
  getDashboardPlan,
  saveDashboardPlan,
  type DashboardPlan,
} from "./plan-store.js";

const PLAN = {
  company_id: 7,
  sub: "u1",
  target: { kind: "new", view_type: "network_dashboard", name: "N", visibility: "private" },
  widget: {},
} as unknown as DashboardPlan;

const T0 = Date.UTC(2026, 10, 24, 10);

describe("dashboard plan TTL", () => {
  beforeEach(() => clearDashboardPlans());

  it("getDashboardPlan: valid just under the TTL, expired at issued + TTL", () => {
    const { token } = saveDashboardPlan(PLAN, T0);
    expect(getDashboardPlan(token, T0 + DASHBOARD_PLAN_TTL_MS - 1).ok).toBe(true);
    expect(getDashboardPlan(token, T0 + DASHBOARD_PLAN_TTL_MS)).toEqual({ ok: false, reason: "expired" });
    expect(getDashboardPlan(token, T0)).toEqual({ ok: false, reason: "unknown" }); // expired entry was dropped
  });

  it("dashboardPlanCompany: company just under the TTL, null at issued + TTL", () => {
    const { token } = saveDashboardPlan(PLAN, T0);
    expect(dashboardPlanCompany(token, T0 + DASHBOARD_PLAN_TTL_MS - 1)).toBe(7);
    expect(dashboardPlanCompany(token, T0 + DASHBOARD_PLAN_TTL_MS)).toBeNull();
  });
});
