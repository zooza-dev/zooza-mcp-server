import { afterEach, describe, expect, it } from "vitest";
import { config } from "../../config.js";
import { CONFIRM_CARD_HTML } from "./view.js";
import { confirmCardToolMeta, withConfirmCard } from "./index.js";
import { buildConfirmCard, CONFIRM_CARD_KIND } from "./payload.js";

const NOW = Date.parse("2026-11-16T12:00:00Z");
const text = (o: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(o) }] });
const flags = config.features as { confirmCards: boolean };

afterEach(() => {
  flags.confirmCards = false;
});

describe("buildConfirmCard — preview", () => {
  it("maps a course-settings diff to before→after changes with token + expiry", () => {
    const p = buildConfirmCard({
      tool: "classes_update_course_settings",
      args: { course_id: 12 },
      text: JSON.stringify({
        token: "tok",
        expires_in_seconds: 900,
        course: { id: 12, name: "Baby swim" },
        section: "booking",
        diff: [{ field: "online_registration", label: "Online booking", current: true, proposed: false }],
        warnings: ["w1"],
      }),
      now: NOW,
    })!;
    expect(p.kind).toBe(CONFIRM_CARD_KIND);
    expect(p.phase).toBe("preview");
    expect(p.token).toBe("tok");
    expect(p.expires_at).toBe("2026-11-16T12:15:00.000Z");
    expect(p.subtitle).toBe("Baby swim · booking");
    expect(p.changes).toEqual([{ label: "Online booking", before: "true", after: "false" }]);
    expect(p.warnings).toEqual(["w1"]);
  });

  it("marks sessions_cancel destructive and reports whether clients get an email", () => {
    const p = buildConfirmCard({
      tool: "sessions_cancel",
      args: {},
      text: JSON.stringify({
        phase: "preview",
        token: "t",
        expires_in_seconds: 900,
        scope: { kind: "date", description: "Mon 24 Nov" },
        sessions: [{ event_id: 1, date: "2026-11-24 09:30", class_name: "Swim", trainer_name: "Eva", going: 8, capacity: 10 }],
        totals: { sessions_to_cancel: 1, clients_affected: 8 },
        notification: { will_send: false, messages: 0, messages_if_enabled: 8 },
        replacement: null,
        reason: "pool closed",
        warnings: [],
      }),
    })!;
    expect(p.severity).toBe("destructive");
    expect(p.items?.total).toBe(1);
    expect(p.side_effects).toEqual([{ text: "email_clients", active: false }]);
    expect(p.facts).toContainEqual({ label: "reason", value: "pool closed" });
  });

  it("turns comms pending_approval into a second-confirm phase that carries confirm_large_send", () => {
    const p = buildConfirmCard({
      tool: "comms_send_message",
      args: { token: "t", confirmed: true },
      text: JSON.stringify({ status: "pending_approval", requires_second_confirmation: true, job_id: 5, recipient_count: 900 }),
    })!;
    expect(p.phase).toBe("needs_second_confirm");
    expect(p.apply_args).toEqual({ confirm_large_send: true });
  });
});

describe("buildConfirmCard — apply + errors", () => {
  it("reports a partial cancel when some sessions failed", () => {
    const p = buildConfirmCard({
      tool: "sessions_cancel",
      args: { token: "t", confirmed: true },
      text: JSON.stringify({
        phase: "applied",
        cancelled: [{ event_id: 1 }],
        failed: [{ event_id: 2, message: "locked" }],
        totals: { requested: 2, cancelled: 1, failed: 1 },
      }),
    })!;
    expect(p.phase).toBe("partial");
    expect(p.result).toMatchObject({ succeeded: 1, failed: 1 });
  });

  it("classifies a used token as expired, not as a generic error", () => {
    const p = buildConfirmCard({
      tool: "payments_add_plan",
      args: { token: "t", confirmed: true },
      isError: true,
      text: "This payment-plan preview is used. Run payments_add_plan again without a token.",
    })!;
    expect(p.phase).toBe("expired");
    expect(p.error?.code).toBe("token_used");
  });

  it("returns null for tools that are not dual-phase and for non-JSON success text", () => {
    expect(buildConfirmCard({ tool: "whoami", args: {}, text: "{}" })).toBeNull();
    expect(buildConfirmCard({ tool: "classes_update", args: {}, text: "not json" })).toBeNull();
  });
});

describe("withConfirmCard", () => {
  const preview = text({ token: "t", expires_in_seconds: 900, summary: { classes: [], diffs: [] } });

  it("is a no-op with the flag off — same object back, no _meta", async () => {
    const wrapped = withConfirmCard("classes_update", async () => preview);
    expect(await wrapped({})).toBe(preview);
    expect(confirmCardToolMeta("classes_update")).toEqual({});
  });

  it("adds structuredContent with the flag on and leaves the text byte-identical", async () => {
    flags.confirmCards = true;
    const before = preview.content[0].text;
    const r = await withConfirmCard("classes_update", async () => preview)({});
    expect(r.content[0].text).toBe(before);
    expect(r.structuredContent?.kind).toBe(CONFIRM_CARD_KIND);
    expect(confirmCardToolMeta("call_tool")._meta).toMatchObject({ ui: { resourceUri: "ui://zooza/confirm-card" } });
    expect(confirmCardToolMeta("whoami")).toEqual({});
  });
});

describe("view", () => {
  it("is self-contained — no external scripts, styles or fonts", () => {
    expect(CONFIRM_CARD_HTML).not.toMatch(/<script[^>]+src=|<link[^>]+href=|@import|https?:\/\/(?!www\.w3\.org)/);
  });
});
