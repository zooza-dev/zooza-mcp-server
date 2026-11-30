import { describe, expect, it, vi } from "vitest";
import type { CompanyRef, RequestAuthContext, ZoozaAuth } from "../auth/types.js";
import {
  discoverNetworks,
  ensureNetworks,
  NETWORK_CACHE_SHORT_TTL_MS,
  NETWORK_CACHE_TTL_MS,
  NO_NETWORK_ACCESS_MESSAGE,
  resolveNetworkCompany,
  type DiscoveryDeps,
} from "./context.js";
import { clearDashboardPlans, saveDashboardPlan } from "./dashboard/plan-store.js";
import type { StoredWidget } from "./dashboard/widget-schema.js";
import type { HeadshipProbe } from "./headship.js";
import type { NetworkHq } from "./types.js";

function ctxWith(companies: CompanyRef[]): RequestAuthContext {
  return {
    mode: "jwt",
    auth: { mode: "jwt", apiKey: "k", company: String(companies[0]?.id ?? 0), bearer: "b", baseUrl: "http://test-eu/v1" },
    session: { sub: "42", companies },
    claims: null,
  };
}

/** Fake api-v1: `perm` = companies with Manage Network, `heads` = company → network id. */
function deps(perm: number[], heads: Record<number, number>, now = 1_000): DiscoveryDeps {
  return {
    checkPermission: vi.fn(async (_a, id: number) => perm.includes(id)),
    probe: vi.fn(async (_a, id: number): Promise<HeadshipProbe> =>
      heads[id]
        ? { head: true, network_id: heads[id], downstream: [id, 900], companies: [{ id, name: `C${id}` }, { id: 900, name: "Unit" }] }
        : { head: false, reason: "member_or_none" },
    ),
    now: () => now,
  };
}

const ok = { content: [{ type: "text" as const, text: "ran" }] };

describe("discoverNetworks (owner gate AND headship)", () => {
  it("keeps only companies passing both gates, with reasons for the rest", async () => {
    const d = deps([1, 2], { 1: 10, 3: 30 });
    const cache = await discoverNetworks(ctxWith([]).auth, [
      { id: 1, name: "HQ" },
      { id: 2, name: "Member" },
      { id: 3, name: "Owner without row" },
    ], d);
    expect(cache.hqs.map((h) => [h.company_id, h.network_id])).toEqual([[1, 10]]);
    expect(cache.rejected).toEqual([
      { company_id: 2, company_name: "Member", reason: "not_a_head" },
      { company_id: 3, company_name: "Owner without row", reason: "no_manage_network" },
    ]);
    // Owner gate refuses before the probe runs.
    expect(d.probe).not.toHaveBeenCalledWith(expect.anything(), 3);
  });

  it("a failed permission lookup is 'probe_failed', not 'no permission'", async () => {
    const d = deps([], {});
    d.checkPermission = vi.fn(async () => null);
    const cache = await discoverNetworks(ctxWith([]).auth, [{ id: 5, name: "X" }], d);
    expect(cache.rejected[0].reason).toBe("probe_failed");
  });
});

describe("ensureNetworks cache", () => {
  it("reuses a fresh cache and re-discovers after the TTL or on refresh", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }]);
    const d = deps([1], { 1: 10 }, 1_000);
    await ensureNetworks(ctx, {}, d);
    await ensureNetworks(ctx, {}, d);
    expect(d.probe).toHaveBeenCalledTimes(1);
    await ensureNetworks(ctx, { refresh: true }, d);
    expect(d.probe).toHaveBeenCalledTimes(2);
    d.now = () => 1_000 + NETWORK_CACHE_TTL_MS + 1;
    await ensureNetworks(ctx, {}, d);
    expect(d.probe).toHaveBeenCalledTimes(3);
  });

  it("a result with ≥1 HQ and no failed check is kept for the long TTL", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }]);
    let now = 1_000;
    const d = { ...deps([1], { 1: 10 }), now: () => now };
    await ensureNetworks(ctx, {}, d);
    now += NETWORK_CACHE_SHORT_TTL_MS + 1;
    await ensureNetworks(ctx, {}, d);
    expect(d.probe).toHaveBeenCalledTimes(1);
  });

  it("no HQ (e.g. a 5xx probe read as not a head) → cached only briefly, so a blip heals", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }]);
    let now = 1_000;
    const d = { ...deps([1], {}), now: () => now };
    await ensureNetworks(ctx, {}, d);
    now += NETWORK_CACHE_SHORT_TTL_MS - 1;
    await ensureNetworks(ctx, {}, d);
    expect(d.probe).toHaveBeenCalledTimes(1);
    now += 2;
    await ensureNetworks(ctx, {}, d);
    expect(d.probe).toHaveBeenCalledTimes(2);
  });

  it("an HQ found but another company's check failed (probe_failed) → short TTL too", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }, { id: 2, name: "Unknown" }]);
    let now = 1_000;
    const d = { ...deps([1], { 1: 10 }), now: () => now };
    d.checkPermission = vi.fn(async (_a, id: number) => (id === 2 ? null : true));
    const first = await ensureNetworks(ctx, {}, d);
    expect(first.rejected).toEqual([{ company_id: 2, company_name: "Unknown", reason: "probe_failed" }]);
    now += NETWORK_CACHE_SHORT_TTL_MS + 1;
    await ensureNetworks(ctx, {}, d);
    expect(d.checkPermission).toHaveBeenCalledTimes(4);
  });

  it("an HQ found but another company's probe answered 5xx → not_a_head, uncertain, short TTL", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }, { id: 2, name: "Second HQ" }]);
    let now = 1_000;
    const d = { ...deps([1, 2], { 1: 10 }), now: () => now };
    const base = d.probe;
    d.probe = vi.fn(async (a: ZoozaAuth, id: number) =>
      id === 2 ? ({ head: false, reason: "server_error" } as const) : base(a, id),
    );
    const first = await ensureNetworks(ctx, {}, d);
    expect(first.hqs.map((h) => h.company_id)).toEqual([1]);
    expect(first.rejected).toEqual([{ company_id: 2, company_name: "Second HQ", reason: "not_a_head", uncertain: true }]);
    now += NETWORK_CACHE_SHORT_TTL_MS + 1;
    await ensureNetworks(ctx, {}, d);
    expect(d.probe).toHaveBeenCalledTimes(4);
  });

  it("concurrent callers share one in-flight discovery", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }, { id: 2, name: "Second" }]);
    const d = deps([1, 2], { 1: 10, 2: 20 });
    const [a, b, c] = await Promise.all([
      ensureNetworks(ctx, {}, d),
      ensureNetworks(ctx, {}, d),
      ensureNetworks(ctx, { refresh: true }, d),
    ]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(d.probe).toHaveBeenCalledTimes(2); // once per company, not per caller
    expect(ctx.session.networksInFlight).toBeUndefined();
    await ensureNetworks(ctx, { refresh: true }, d); // a later refresh runs again
    expect(d.probe).toHaveBeenCalledTimes(4);
  });
});

describe("resolveNetworkCompany", () => {
  it("single HQ → fills company_id and passes the cached HQ (network id from the session)", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }, { id: 2, name: "Other" }]);
    const handler = vi.fn(async (_args: Record<string, unknown>, _hq: NetworkHq) => ok);
    const res = await resolveNetworkCompany(ctx, handler, deps([1], { 1: 10 }))({ query: "x" });
    expect(res).toBe(ok);
    expect(handler).toHaveBeenCalledWith({ query: "x", company_id: 1 }, expect.objectContaining({ company_id: 1, network_id: 10 }));
  });

  it("several HQs and no company_id → directive error listing them", async () => {
    const ctx = ctxWith([{ id: 1, name: "North" }, { id: 2, name: "South" }]);
    const handler = vi.fn(async () => ok);
    const res = await resolveNetworkCompany(ctx, handler, deps([1, 2], { 1: 10, 2: 20 }))({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("company_id is required");
    expect(res.content[0].text).toContain("1 (North)");
    expect(res.content[0].text).toContain("2 (South)");
    expect(handler).not.toHaveBeenCalled();
  });

  it("several HQs with a valid company_id → that HQ", async () => {
    const ctx = ctxWith([{ id: 1, name: "North" }, { id: 2, name: "South" }]);
    const handler = vi.fn(async (_args: Record<string, unknown>, _hq: NetworkHq) => ok);
    await resolveNetworkCompany(ctx, handler, deps([1, 2], { 1: 10, 2: 20 }))({ company_id: 2 });
    expect(handler).toHaveBeenCalledWith({ company_id: 2 }, expect.objectContaining({ network_id: 20 }));
  });

  it("several HQs, apply with only a token → the HQ the plan was previewed on", async () => {
    clearDashboardPlans();
    const ctx = ctxWith([{ id: 1, name: "North" }, { id: 2, name: "South" }]);
    const { token } = saveDashboardPlan({
      company_id: 2,
      sub: "42",
      target: { kind: "new", view_type: "network_dashboard", name: "X", visibility: "private" },
      widget: {} as StoredWidget,
    });
    const handler = vi.fn(async (_args: Record<string, unknown>, _hq: NetworkHq) => ok);
    const res = await resolveNetworkCompany(ctx, handler, deps([1, 2], { 1: 10, 2: 20 }))({ token, confirmed: true });
    expect(res).toBe(ok);
    expect(handler).toHaveBeenCalledWith({ token, confirmed: true, company_id: 2 }, expect.objectContaining({ network_id: 20 }));
  });

  it("several HQs, unknown token and no company_id → normal path (asks for company_id)", async () => {
    const ctx = ctxWith([{ id: 1, name: "North" }, { id: 2, name: "South" }]);
    const handler = vi.fn(async () => ok);
    const res = await resolveNetworkCompany(ctx, handler, deps([1, 2], { 1: 10, 2: 20 }))({ token: "ndb_p_nope", confirmed: true });
    expect(res.content[0].text).toContain("company_id is required");
    expect(handler).not.toHaveBeenCalled();
  });

  it("company_id that is not an HQ → directive error, handler not run", async () => {
    const ctx = ctxWith([{ id: 1, name: "HQ" }, { id: 7, name: "Unit" }]);
    const handler = vi.fn(async () => ok);
    const res = await resolveNetworkCompany(ctx, handler, deps([1], { 1: 10 }))({ company_id: 7 });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("not one of this user's network HQ companies");
    expect(handler).not.toHaveBeenCalled();
  });

  it("no HQ at all → no network access error", async () => {
    const ctx = ctxWith([{ id: 1, name: "Solo" }]);
    const handler = vi.fn(async () => ok);
    const res = await resolveNetworkCompany(ctx, handler, deps([], {}))({});
    expect(res).toEqual({ isError: true, content: [{ type: "text", text: NO_NETWORK_ACCESS_MESSAGE }] });
    expect(handler).not.toHaveBeenCalled();
  });

  it("no companies in the session → tells the model to call whoami", async () => {
    const res = await resolveNetworkCompany(ctxWith([]), vi.fn(async () => ok), deps([], {}))({});
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("whoami");
  });
});
