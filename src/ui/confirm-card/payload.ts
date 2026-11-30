/**
 * Confirmation-card payload for dual-phase tools (spec ZMCP-20261116-001).
 *
 * Every dual-phase tool already returns its preview / apply result as
 * `JSON.stringify(...)` in the first text block. Rather than touching 11 tool
 * modules (and risking their text output), this module READS that JSON after the
 * tool has run and derives one shared `ConfirmCardPayload`, which the wrapper in
 * ./index.ts attaches as `structuredContent`. The text the model sees is never
 * modified — that is the spec's "byte-identical" criterion, and it is what keeps
 * clients without MCP Apps support exactly where they are today.
 *
 * Adapters are deliberately defensive: every field is optional on the way in, and
 * an adapter that finds nothing it recognises still yields a valid (thin) card.
 * A shape drift in one tool therefore degrades that tool's card, never the tool.
 *
 * Labels here are English. The card translates its own chrome (buttons, phases,
 * titles via `title_key`) by host locale; data labels pass through as-is.
 */

import { chartPayloadFromJson, type ChartPayload } from "../chart/payload.js";

export const CONFIRM_CARD_KIND = "zooza.confirm_card";

export type ConfirmCardPhase =
  | "preview" // token live, apply button enabled
  | "needs_second_confirm" // comms_send_message large-send approval (same token + extra flag)
  | "applied" // write landed in full
  | "partial" // write landed for some items only
  | "error" // validation / upstream failure
  | "expired"; // token unknown | expired | used

export type Severity = "normal" | "caution" | "destructive";

export interface CardFact {
  label: string;
  value: string;
}

export interface CardChange {
  label: string;
  before: string | null;
  after: string | null;
  group?: string;
  note?: string;
}

export interface CardItem {
  title: string;
  detail?: string;
  status?: "ok" | "skipped" | "failed" | "pending";
}

export interface ConfirmCardPayload {
  kind: typeof CONFIRM_CARD_KIND;
  version: 1;
  tool: string;
  phase: ConfirmCardPhase;
  /** Card translates this key; `title` is the English fallback. */
  title_key: string;
  title: string;
  subtitle?: string;
  severity: Severity;
  summary?: string;
  facts: CardFact[];
  changes: CardChange[];
  money?: {
    total: number | null;
    /** No preview carries a currency today — null until one does. */
    currency: string | null;
    label?: string;
    rows: Array<{ label: string; amount: number | null; note?: string }>;
    sentence?: string;
  };
  items?: { label: string; total: number; estimate?: boolean; rows: CardItem[]; truncated: boolean };
  /** Things that happen outside Zooza's own data — emails, invoices issued. */
  side_effects: Array<{ text: string; active: boolean }>;
  warnings: string[];
  result?: {
    succeeded: number;
    failed: number;
    failures: Array<{ id?: string; message: string }>;
    links: Array<{ label: string; url: string }>;
    note?: string;
  };
  token?: string;
  expires_at?: string;
  /** Translation key for the apply button verb. */
  apply_key?: string;
  /** Extra apply-phase args beyond `token` + `confirmed: true`. */
  apply_args?: Record<string, unknown>;
  retryable?: boolean;
  error?: { code: ErrorCode; message: string };
  /** Chart being saved (network_add_chart_to_dashboard, ZMCP-20261123-001 §10) — values as returned. */
  chart?: ChartPayload;
}

export type ErrorCode =
  | "token_unknown"
  | "token_expired"
  | "token_used"
  | "validation"
  | "upstream";

/** The dual-phase tools — every caller of resolveDualPhase() (11 on /mcp, 1 on /mcp/network). */
export const CONFIRM_CARD_TOOLS = [
  "classes_update_course_settings",
  "sessions_update",
  "sessions_cancel",
  "classes_add_share_link",
  "payments_send_invoice",
  "bookings_copy_booking",
  "payments_add_plan",
  "classes_update",
  "setup_update_course_templates",
  "comms_send_message",
  "trainers_add_helpers",
  // /mcp/network (ZMCP-20261123-001 §10)
  "network_add_chart_to_dashboard",
] as const;

export type ConfirmCardTool = (typeof CONFIRM_CARD_TOOLS)[number];

const ITEM_CAP = 8;

// ── small helpers ──────────────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}
function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}
function strings(v: unknown): string[] {
  return arr(v).map((w) => str(w)).filter((w): w is string => !!w);
}
function humanise(field: string): string {
  const s = field.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function capItems(label: string, rows: CardItem[], total?: number, estimate?: boolean) {
  return {
    label,
    total: total ?? rows.length,
    ...(estimate ? { estimate: true } : {}),
    rows: rows.slice(0, ITEM_CAP),
    truncated: rows.length > ITEM_CAP || (total ?? rows.length) > Math.min(rows.length, ITEM_CAP),
  };
}

function base(tool: string, title: string, phase: ConfirmCardPhase): ConfirmCardPayload {
  return {
    kind: CONFIRM_CARD_KIND,
    version: 1,
    tool,
    phase,
    title_key: tool,
    title,
    severity: "normal",
    facts: [],
    changes: [],
    side_effects: [],
    warnings: [],
  };
}

function withToken(p: ConfirmCardPayload, j: Obj, now: number): ConfirmCardPayload {
  const token = str(j.token);
  const ttl = num(j.expires_in_seconds);
  if (token) p.token = token;
  if (ttl !== null) p.expires_at = new Date(now + ttl * 1000).toISOString();
  return p;
}

const TITLES: Record<ConfirmCardTool, string> = {
  classes_update_course_settings: "Update programme settings",
  sessions_update: "Update sessions",
  sessions_cancel: "Cancel sessions",
  classes_add_share_link: "Create share link",
  payments_send_invoice: "Issue invoices",
  bookings_copy_booking: "Copy booking",
  payments_add_plan: "Assign payment plan",
  classes_update: "Update class",
  setup_update_course_templates: "Update programme templates",
  comms_send_message: "Send message",
  trainers_add_helpers: "Update helpers",
  network_add_chart_to_dashboard: "Add chart to dashboard",
};

// ── preview adapters ───────────────────────────────────────────────────────────

type Adapter = (j: Obj, p: ConfirmCardPayload) => void;

const PREVIEW: Record<ConfirmCardTool, Adapter> = {
  network_add_chart_to_dashboard(j, p) {
    const target = obj(j.target);
    const chart = chartPayloadFromJson("network_add_chart_to_dashboard", j.chart);
    if (chart) p.chart = chart;
    p.subtitle = str(target.name) ?? undefined;
    p.facts.push({ label: "target", value: `${str(target.name) ?? ""}${target.new ? " (new)" : ""}` });
    p.facts.push({ label: "visibility", value: `${str(j.visibility) ?? ""} — ${str(j.visible_to) ?? ""}` });
    if (chart) p.facts.push({ label: "chart", value: `${chart.chart_type} · ${chart.period.from ? `${chart.period.from} – ${chart.period.to}` : `last ${chart.period.last_months ?? "?"} months`}` });
    p.apply_key = "apply.add_chart";
  },
  classes_update_course_settings(j, p) {
    const course = obj(j.course);
    p.subtitle = [str(course.name), str(j.section)].filter(Boolean).join(" · ") || undefined;
    p.changes = arr(j.diff).map((d) => {
      const e = obj(d);
      return {
        label: str(e.label) ?? humanise(str(e.field) ?? ""),
        before: str(e.current_label) ?? str(e.current),
        after: str(e.proposed_label) ?? str(e.proposed),
      };
    });
    p.apply_key = "apply.save";
  },

  sessions_update(j, p) {
    if (j.op === "add") {
      p.title_key = "sessions_update.add";
      p.title = "Add sessions";
      p.subtitle = str(j.class_name) ?? undefined;
      const rows = arr(j.new_sessions).map((s) => {
        const e = obj(s);
        return { title: str(e.date) ?? "", detail: [str(e.time_minutes), e.duration ? `${str(e.duration)} min` : null].filter(Boolean).join(" · ") };
      });
      p.items = capItems("sessions", rows);
      p.apply_key = "apply.add";
    } else {
      const sessions = arr(j.sessions);
      p.subtitle = `${sessions.length}×`;
      for (const s of sessions) {
        const e = obj(s);
        const group = `#${str(e.event_id)}`;
        for (const c of arr(e.changes)) {
          const ch = obj(c);
          p.changes.push({ group, label: humanise(str(ch.field) ?? ""), before: str(ch.from), after: str(ch.to) });
        }
      }
      p.apply_key = "apply.save";
    }
    p.side_effects.push({ text: "email_clients", active: j.notify === true });
  },

  sessions_cancel(j, p) {
    p.severity = "destructive";
    p.subtitle = str(obj(j.scope).description) ?? undefined;
    const totals = obj(j.totals);
    const rows = arr(j.sessions).map((s) => {
      const e = obj(s);
      return {
        title: [str(e.date), str(e.class_name)].filter(Boolean).join(" · "),
        detail: [str(e.trainer_name), num(e.going) !== null ? `${num(e.going)}/${str(e.capacity) ?? "?"}` : null]
          .filter(Boolean)
          .join(" · "),
      };
    });
    p.items = capItems("sessions", rows, num(totals.sessions_to_cancel) ?? rows.length);
    const clients = num(totals.clients_affected);
    if (clients !== null) p.facts.push({ label: "clients_affected", value: String(clients) });
    const reason = str(j.reason);
    if (reason) p.facts.push({ label: "reason", value: reason });
    const pub = str(j.public_reason);
    if (pub) p.facts.push({ label: "public_reason", value: pub });
    const repl = obj(j.replacement);
    if (str(repl.date)) p.facts.push({ label: "replacement", value: str(repl.date)! });
    const n = obj(j.notification);
    p.side_effects.push({ text: "email_clients", active: n.will_send === true });
    p.apply_key = "apply.cancel_sessions";
  },

  classes_add_share_link(j, p) {
    const c = obj(j.class);
    p.subtitle = str(c.name) ?? undefined;
    const exp = str(j.link_expires);
    if (exp) p.facts.push({ label: "link_expires", value: exp });
    const note = str(j.expiry_note);
    if (note) p.summary = note;
    p.apply_key = "apply.create";
  },

  payments_send_invoice(j, p) {
    const rows = arr(j.to_invoice).map((r) => {
      const e = obj(r);
      return {
        label: `#${str(e.registration_id)}`,
        amount: num(e.invoice_amount),
        note: [str(e.period_start), str(e.period_end)].filter(Boolean).join(" – ") || undefined,
      };
    });
    p.money = { total: num(j.total_invoiced), currency: null, rows };
    const skipped = arr(j.skipped).map((s) => {
      const e = obj(s);
      return { title: `#${str(e.registration_id)}`, detail: str(e.reason) ?? undefined, status: "skipped" as const };
    });
    if (skipped.length) p.items = capItems("skipped", skipped);
    for (const r of arr(j.to_invoice)) p.warnings.push(...strings(obj(r).warnings));
    p.side_effects.push({ text: "invoice_issued", active: true });
    p.side_effects.push({ text: "email_clients", active: j.send_to_client === true });
    p.apply_key = "apply.issue";
  },

  bookings_copy_booking(j, p) {
    const move = j.action === "move";
    if (move) {
      p.title_key = "bookings_copy_booking.move";
      p.title = "Move booking";
    }
    p.subtitle = `#${str(j.registration_id)} → #${str(j.target_schedule_id)}`;
    const st = str(j.status);
    if (st) p.facts.push({ label: "status", value: st });
    const start = str(j.start);
    if (start) p.facts.push({ label: "start", value: start });
    const t = obj(j.target);
    if (num(t.free_places) !== null) p.facts.push({ label: "free_places", value: String(num(t.free_places)) });
    if (num(t.sessions_remaining) !== null)
      p.facts.push({ label: "sessions_remaining", value: String(num(t.sessions_remaining)) });
    const m = obj(j.money);
    if (Object.keys(m).length) {
      const rows = (
        [
          ["currently_owed", m.currently_owed],
          ["already_paid", m.already_paid],
          ["target_class_price_total", m.target_class_price_total],
          ["target_registration_fee", m.target_registration_fee],
        ] as const
      )
        .filter(([, v]) => num(v) !== null)
        .map(([label, v]) => ({ label, amount: num(v) }));
      p.money = {
        total: num(m.target_will_owe_total),
        label: "target_will_owe_total",
        currency: null,
        rows,
        sentence: str(m.result) ?? undefined,
      };
    }
    p.apply_key = move ? "apply.move" : "apply.copy";
  },

  payments_add_plan(j, p) {
    const plan = obj(j.plan);
    p.subtitle = [str(plan.label), `#${str(obj(j.booking).registration_id)}`].filter(Boolean).join(" · ");
    const per = num(j.expected_per_instalment);
    p.money = {
      total: num(j.total),
      currency: null,
      label: "total",
      rows: arr(j.instalments).map((i) => {
        const e = obj(i);
        return { label: str(e.date) ?? `#${str(e.n)}`, amount: per, note: e.sessions_covered ? `${str(e.sessions_covered)}×` : undefined };
      }),
    };
    const count = num(j.instalment_count);
    if (count !== null) p.facts.push({ label: "instalments", value: String(count) });
    if (obj(j.booking).current_plan_id) p.side_effects.push({ text: "replaces_plan", active: true });
    p.apply_key = "apply.assign";
  },

  classes_update(j, p) {
    const s = obj(j.summary);
    const classes = arr(s.classes).map((c) => str(obj(c).name)).filter(Boolean);
    p.subtitle = classes.slice(0, 3).join(", ") + (classes.length > 3 ? ` +${classes.length - 3}` : "") || undefined;
    for (const d of arr(s.diffs)) {
      const e = obj(d);
      const group = arr(s.diffs).length > 1 ? str(e.name) ?? `#${str(e.schedule_id)}` : undefined;
      for (const c of arr(e.field_changes)) {
        const ch = obj(c);
        p.changes.push({
          ...(group ? { group } : {}),
          label: humanise(str(ch.field) ?? ""),
          before: str(ch.from),
          after: str(ch.to),
          ...(ch.cascades ? { note: "cascades" } : {}),
        });
      }
    }
    const affected = num(s.sessions_affected);
    if (affected) p.facts.push({ label: "sessions_affected", value: String(affected) });
    const scope = str(s.session_scope);
    if (scope) p.facts.push({ label: "session_scope", value: scope });
    p.warnings.push(...strings(s.warnings));
    p.apply_key = "apply.save";
  },

  setup_update_course_templates(j, p) {
    p.subtitle = `#${str(j.course_id)}`;
    for (const l of strings(j.will_detach)) p.changes.push({ label: l, before: "attached", after: "detached" });
    for (const l of strings(j.will_attach)) p.changes.push({ label: `#${l}`, before: null, after: "attached" });
    const n = num(j.resulting_count);
    if (n !== null) p.facts.push({ label: "resulting_count", value: String(n) });
    p.apply_key = "apply.save";
  },

  comms_send_message(j, p) {
    const a = obj(j.audience);
    const c = obj(j.content);
    const subject = str(c.subject);
    if (subject) p.facts.push({ label: "subject", value: subject });
    const cls = str(j.classification);
    if (cls) p.facts.push({ label: "classification", value: cls });
    const when = str(j.scheduled_for);
    if (when) p.facts.push({ label: "scheduled_for", value: when });
    const body = str(c.body_preview);
    if (body) p.summary = body;
    const sample = arr(a.sample).map((r) => {
      const e = obj(r);
      return { title: str(e.name) ?? "", detail: str(e.email) ?? undefined };
    });
    const total = num(a.recipient_count) ?? sample.length;
    p.items = capItems("recipients", sample, total, a.recipient_count_is_estimate === true);
    p.items.truncated = total > sample.length;
    p.side_effects.push({ text: "email_clients", active: true });
    p.apply_key = "apply.send";
  },

  trainers_add_helpers(j, p) {
    for (const c of arr(j.classes)) {
      const e = obj(c);
      const group = str(e.name) ?? `#${str(e.schedule_id)}`;
      for (const ch of arr(e.changes)) {
        const x = obj(ch);
        p.changes.push({
          group,
          label: [str(x.trainer_name), str(x.role_label)].filter(Boolean).join(" · "),
          before: x.class_roster === "add" ? null : str(x.class_roster),
          after: str(x.class_roster),
          note: [
            num(x.sessions_activate) ? `+${num(x.sessions_activate)}` : null,
            num(x.sessions_deactivate) ? `−${num(x.sessions_deactivate)}` : null,
          ]
            .filter(Boolean)
            .join(" ") || undefined,
        });
      }
    }
    const t = obj(j.totals);
    if (num(t.classes) !== null) p.facts.push({ label: "classes", value: String(num(t.classes)) });
    if (num(t.trainers) !== null) p.facts.push({ label: "trainers", value: String(num(t.trainers)) });
    p.apply_key = "apply.save";
  },
};

// ── apply adapters ─────────────────────────────────────────────────────────────

const APPLY: Partial<Record<ConfirmCardTool, Adapter>> = {
  network_add_chart_to_dashboard(j, p) {
    const d = obj(j.dashboard);
    p.subtitle = str(d.name) ?? undefined;
    p.result = { succeeded: 1, failed: 0, failures: [], links: [], ...(str(j.note) ? { note: str(j.note)! } : {}) };
  },
  sessions_cancel(j, p) {
    const t = obj(j.totals);
    const failures = arr(j.failed).map((f) => ({ id: str(obj(f).event_id) ?? undefined, message: str(obj(f).message) ?? "" }));
    p.result = { succeeded: num(t.cancelled) ?? 0, failed: failures.length, failures, links: [] };
    p.warnings.push(...strings(j.notes));
    if (failures.length) p.phase = "partial";
  },
  sessions_update(j, p) {
    if (Array.isArray(j.created_event_ids)) {
      p.result = { succeeded: num(j.created_count) ?? arr(j.created_event_ids).length, failed: 0, failures: [], links: [] };
    } else {
      const skipped = arr(j.skipped_event_ids);
      p.result = {
        succeeded: arr(j.updated_event_ids).length,
        failed: skipped.length,
        failures: skipped.map((id) => ({ id: str(id) ?? undefined, message: "skipped" })),
        links: [],
      };
      if (skipped.length) p.phase = "partial";
    }
    const note = str(j.note);
    if (note) p.result.note = note;
  },
  payments_send_invoice(j, p) {
    const issued = arr(j.issued);
    const failures = arr(j.failed).map((f) => ({ id: str(obj(f).registration_id) ?? undefined, message: str(obj(f).error) ?? "" }));
    p.result = { succeeded: issued.length, failed: failures.length, failures, links: [] };
    const first = obj(issued[0]);
    p.money = {
      total: issued.reduce<number>((s, i) => s + (num(obj(i).total) ?? 0), 0),
      currency: str(first.currency),
      rows: issued.map((i) => {
        const e = obj(i);
        return { label: str(e.invoice_no) ?? `#${str(e.invoice_id)}`, amount: num(e.total) };
      }),
    };
    if (failures.length && issued.length) p.phase = "partial";
    p.retryable = false;
  },
  classes_add_share_link(j, p) {
    const link = str(j.link);
    p.result = { succeeded: 1, failed: 0, failures: [], links: link ? [{ label: "link", url: link }] : [] };
    const w = str(j.warning);
    if (w) p.warnings.push(w);
  },
  setup_update_course_templates(j, p) {
    p.warnings.push(...strings(j.warnings));
    p.result = { succeeded: arr(j.attached).length + arr(j.detached).length, failed: 0, failures: [], links: [] };
    if (j.updated === false) p.phase = "partial";
  },
  trainers_add_helpers(j, p) {
    const failures: Array<{ id?: string; message: string }> = [];
    for (const a of arr(j.applied)) {
      for (const f of arr(obj(a).failed)) failures.push({ id: str(obj(a).name) ?? undefined, message: str(f) ?? "" });
    }
    p.result = { succeeded: arr(j.applied).length, failed: failures.length, failures, links: [] };
    const note = str(j.note);
    if (note) p.result.note = note;
    if (failures.length) {
      p.phase = "partial";
      p.retryable = true;
    }
  },
  comms_send_message(j, p) {
    if (j.requires_second_confirmation === true) {
      p.phase = "needs_second_confirm";
      p.apply_args = { confirm_large_send: true };
      p.apply_key = "apply.send";
      const n = num(j.recipient_count);
      if (n !== null) p.facts.push({ label: "recipients", value: String(n) });
      p.side_effects.push({ text: "email_clients", active: true });
      return;
    }
    const n = num(j.recipient_count);
    p.result = { succeeded: n ?? 0, failed: 0, failures: [], links: [] };
    const note = str(j.note);
    if (note) p.result.note = note;
  },
};

// ── entry points ───────────────────────────────────────────────────────────────

function parseJson(text: string | undefined): Obj | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
  } catch {
    return null;
  }
}

/** Token lookup failures carry the reason only in prose (`… is ${reason}`). */
function classifyError(text: string, hadToken: boolean): ErrorCode {
  if (hadToken) {
    if (/\bexpired\b/i.test(text)) return "token_expired";
    if (/\b(already )?used\b/i.test(text)) return "token_used";
    if (/\bunknown\b|no longer valid|not a .* plan/i.test(text)) return "token_unknown";
  }
  return /HTTP \d{3}|upstream|api-v1|failed/i.test(text) ? "upstream" : "validation";
}

export interface CardInput {
  tool: string;
  args: unknown;
  isError?: boolean;
  text?: string;
  now?: number;
}

/**
 * Build the card payload for one tool result, or null when the tool is not a
 * card tool. Never throws: a payload that cannot be derived degrades to null and
 * the tool result goes out exactly as before.
 */
export function buildConfirmCard({ tool, args, isError, text, now = Date.now() }: CardInput): ConfirmCardPayload | null {
  if (!(CONFIRM_CARD_TOOLS as readonly string[]).includes(tool)) return null;
  const t = tool as ConfirmCardTool;
  const hadToken = typeof obj(args).token === "string" && (obj(args).token as string) !== "";
  try {
    if (isError) {
      const p = base(t, TITLES[t], "error");
      const message = text ?? "";
      const code = classifyError(message, hadToken);
      if (code.startsWith("token_")) p.phase = "expired";
      p.error = { code, message };
      // A failed apply on most tools leaves the token valid ("retry"); the card
      // still offers retry only when the text says so.
      p.retryable = hadToken && /retry|still valid/i.test(message);
      if (t === "sessions_cancel") p.severity = "destructive";
      return p;
    }
    const j = parseJson(text);
    if (!j) return null;
    if (!hadToken) {
      const p = withToken(base(t, TITLES[t], "preview"), j, now);
      PREVIEW[t](j, p);
      p.warnings.push(...strings(j.warnings).filter((w) => !p.warnings.includes(w)));
      return p;
    }
    const p = base(t, TITLES[t], "applied");
    if (t === "sessions_cancel") p.severity = "destructive";
    if (t === "bookings_copy_booking" && j.applied === "move") {
      p.title_key = "bookings_copy_booking.move";
      p.title = "Move booking";
    }
    APPLY[t]?.(j, p);
    if (!p.result && p.phase === "applied") {
      p.result = { succeeded: 1, failed: 0, failures: [], links: [] };
      const note = str(j.note);
      if (note) p.result.note = note;
    }
    for (const w of strings(j.warnings)) if (!p.warnings.includes(w)) p.warnings.push(w);
    return p;
  } catch {
    return null;
  }
}
