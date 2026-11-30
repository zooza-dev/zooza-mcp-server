import { describe, expect, it } from "vitest";
import { classifyHeadship, hasManageNetworkPermission } from "./headship.js";

// Shapes taken from live api-test calls, 2026-11-23 (research network_whoami.md).

describe("classifyHeadship", () => {
  it("200 with id and non-empty downstream → head, with the company list", () => {
    const r = classifyHeadship({
      ok: true,
      body: {
        id: 1,
        downstream: [1, 2, 14],
        companies: [
          { id: 1, name: "HQ s.r.o." },
          { id: 2, name: "Bratislava" },
          { id: 14, name: "Košice" },
        ],
      },
    });
    expect(r).toEqual({
      head: true,
      network_id: 1,
      downstream: [1, 2, 14],
      companies: [
        { id: 1, name: "HQ s.r.o." },
        { id: 2, name: "Bratislava" },
        { id: 14, name: "Košice" },
      ],
    });
  });

  it("tolerates string-encoded ids", () => {
    const r = classifyHeadship({ ok: true, body: { id: "8", downstream: ["182"], companies: [{ id: "182", name: "X" }] } });
    expect(r).toMatchObject({ head: true, network_id: 8, downstream: [182] });
  });

  it("200 member (id set, empty downstream) → not a head", () => {
    expect(classifyHeadship({ ok: true, body: { id: 1, downstream: [], companies: [] } })).toEqual({
      head: false,
      reason: "member_or_none",
    });
  });

  it("200 without an id → not a head", () => {
    expect(classifyHeadship({ ok: true, body: { downstream: [5] } })).toEqual({ head: false, reason: "member_or_none" });
    expect(classifyHeadship({ ok: true, body: [] })).toEqual({ head: false, reason: "member_or_none" });
  });

  it("500 (company in no network: uninitialised typed $id) → not a head", () => {
    expect(
      classifyHeadship({
        ok: false,
        status: 500,
        text: "Typed property Network\\Network::$id must not be accessed before initialization",
      }),
    ).toEqual({ head: false, reason: "server_error" });
  });

  it("low_permissions → not a head", () => {
    expect(
      classifyHeadship({ ok: false, status: 403, text: JSON.stringify({ error_log_raw: [{ key: "low_permissions" }] }) }),
    ).toEqual({ head: false, reason: "low_permissions" });
  });

  it("any other failure → not a head (request_failed)", () => {
    expect(classifyHeadship({ ok: false, status: 0, text: "fetch failed" })).toEqual({ head: false, reason: "request_failed" });
  });
});

describe("hasManageNetworkPermission (owner gate, franchise-app rule)", () => {
  const user = (permissions: unknown) => ({ user: { id: 1, permissions } });

  it("true only for manage_network with user_can === true", () => {
    expect(
      hasManageNetworkPermission(
        user([
          { permission: "edit_courses", user_can: true },
          { permission: "manage_network", user_can: true },
        ]),
      ),
    ).toBe(true);
  });

  it("tolerates user_can: 1 (truthy, as the Network app reads it)", () => {
    expect(hasManageNetworkPermission(user([{ permission: "manage_network", user_can: 1 }]))).toBe(true);
  });

  it("owner without the row (user_can false) → false", () => {
    expect(hasManageNetworkPermission(user([{ permission: "manage_network", user_can: false }]))).toBe(false);
  });

  it("missing row, missing array, odd shapes → false", () => {
    expect(hasManageNetworkPermission(user([{ permission: "edit_courses", user_can: true }]))).toBe(false);
    expect(hasManageNetworkPermission(user(undefined))).toBe(false);
    expect(hasManageNetworkPermission(user({ manage_network: true }))).toBe(false);
    expect(hasManageNetworkPermission(user([{ permission: "manage_network", user_can: "false" }]))).toBe(false);
    expect(hasManageNetworkPermission(null)).toBe(false);
    expect(hasManageNetworkPermission({})).toBe(false);
  });
});

// Agreed handoff zooza-mcp-to-api-v1-20261123-001: get_info() adds `is_head` + `master_id`,
// and a company in no network answers 200 with `id: null` (api-v1 Network.php:174-207).
describe("classifyHeadship — explicit is_head (agreed handoff)", () => {
  it("is_head true → head, even with an empty downstream (HQ without active companies)", () => {
    expect(
      classifyHeadship({ ok: true, body: { id: 8, is_head: true, master_id: 182, downstream: [], companies: [] } }),
    ).toEqual({ head: true, network_id: 8, downstream: [], companies: [] });
  });

  it("is_head true with companies → head with the list", () => {
    expect(
      classifyHeadship({
        ok: true,
        body: { id: 1, is_head: true, master_id: 1, downstream: [1, 2], companies: [{ id: 1, name: "HQ" }, { id: 2, name: "B" }] },
      }),
    ).toMatchObject({ head: true, network_id: 1, downstream: [1, 2] });
  });

  it("is_head false wins over a non-empty downstream (member)", () => {
    expect(
      classifyHeadship({ ok: true, body: { id: 1, is_head: false, master_id: 1, downstream: [5], companies: [] } }),
    ).toEqual({ head: false, reason: "member_or_none" });
  });

  it("200 with id: null (no network, or a 2+ network anomaly) → not a head, no 5xx needed", () => {
    expect(
      classifyHeadship({ ok: true, body: { id: null, is_head: false, master_id: null, downstream: [], companies: [] } }),
    ).toEqual({ head: false, reason: "member_or_none" });
    expect(classifyHeadship({ ok: true, body: { id: null, downstream: [3] } })).toEqual({
      head: false,
      reason: "member_or_none",
    });
  });

  it("is_head true but no usable id → not a head (never guesses a network id)", () => {
    expect(classifyHeadship({ ok: true, body: { id: null, is_head: true } })).toEqual({
      head: false,
      reason: "member_or_none",
    });
  });

  it("fallback: payload without is_head still uses the slice-1 heuristic", () => {
    expect(classifyHeadship({ ok: true, body: { id: 1, downstream: [1], companies: [] } })).toMatchObject({ head: true });
    expect(classifyHeadship({ ok: true, body: { id: 1, downstream: [], companies: [] } })).toMatchObject({ head: false });
  });
});
