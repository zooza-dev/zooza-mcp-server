/**
 * Table payload for list/find tools rendered as an MCP App (ZMCP-20261116-001,
 * tables extension). Same approach as the confirmation card: read the result the
 * tool already produces (JSON text, or structuredContent for sessions_find_events)
 * and derive ONE generic table shape. The tool's own output is never modified.
 *
 * Sorting and filtering happen in the view over the rows already returned — no
 * extra API calls. "Load more" re-calls the same tool with page + 1.
 */

export const TABLE_KIND = "zooza.table";

export type ColumnType = "text" | "number" | "money" | "date" | "datetime" | "status";

export interface TableColumn {
  key: string;
  /** Translation key; the view falls back to `label`. */
  label_key: string;
  label: string;
  type: ColumnType;
  /** Secondary line under the main value (e.g. email under the client name). */
  sub_key?: string;
}

export interface TableRow {
  id: string;
  cells: Record<string, string | number | null>;
  /** App route under ZOOZA_APP_URL, e.g. "#registrations/52816". */
  route?: string;
  /** Prompt the "Ask Claude" action sends for this row (English; the model answers in the user's language). */
  ask?: string;
  /** Status cell → badge tone. */
  tone?: Record<string, "success" | "warning" | "danger" | "info" | "neutral">;
}

export interface TablePayload {
  kind: typeof TABLE_KIND;
  version: 1;
  tool: string;
  title_key: string;
  title: string;
  columns: TableColumn[];
  rows: TableRow[];
  total: number;
  page: number;
  page_size: number;
  truncated: boolean;
  currency: string | null;
  warnings: string[];
  /** Args to re-call the tool for the next page (page is overwritten by the view). */
  query?: Record<string, unknown>;
  /** Zooza web app base URL, when configured. */
  app_url?: string;
}

export const TABLE_TOOLS = [
  "bookings_find",
  "classes_find_classes",
  "sessions_find_events",
  "payments_find_orders",
  // /mcp/network (ZMCP-20261123-001). No app routes: rows live in the Network app.
  "network_find_units",
  "network_list_product_codes",
  "network_get_overview",
  "network_compare_units",
  "network_get_unit",
  "network_get_product_metric",
] as const;
export type TableTool = (typeof TABLE_TOOLS)[number];

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
const str = (v: unknown): string | null =>
  v === null || v === undefined || v === "" ? null : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : null;

const PAYMENT_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  paid: "success",
  no_debt: "neutral",
  overpaid: "warning",
  partially_paid: "warning",
  unpaid: "danger",
};
const BOOKING_TONE: Record<string, "success" | "warning" | "danger" | "info" | "neutral"> = {
  registered: "success",
  guest: "info",
  waitlist: "warning",
  canceled: "neutral",
  late: "danger",
  auto_unenrolled: "neutral",
};
function bookingTone(status: string | null) {
  if (!status) return "neutral" as const;
  if (status.startsWith("trial")) return "info" as const;
  if (status.startsWith("pre_")) return "warning" as const;
  return BOOKING_TONE[status] ?? "neutral";
}

function base(tool: TableTool, title: string, j: Obj, list: unknown[]): TablePayload {
  const total = num(j.total) ?? num(obj(j.meta).total) ?? list.length;
  const page = num(j.page) ?? num(obj(j.meta).page) ?? 0;
  const page_size = num(j.page_size) ?? num(obj(j.meta).page_size) ?? list.length;
  return {
    kind: TABLE_KIND,
    version: 1,
    tool,
    title_key: `table.${tool}`,
    title,
    columns: [],
    rows: [],
    total,
    page,
    page_size,
    truncated: typeof j.truncated === "boolean" ? j.truncated : total > (page + 1) * page_size,
    currency: null,
    warnings: [str(j.warning), ...arr(obj(j.meta).warnings).map(str)].filter((w): w is string => !!w),
  };
}


// ── /mcp/network report tables (ZMCP-20261123-001). Columns are dynamic: only the metrics
// the network tracks (the tool's `metrics` list), or the months of a 7-month window. The
// tool text already carries totals/coverage; the table repeats them as a total row + warnings.

interface MetricCol {
  key: string;
  label: string;
  money: boolean;
}

function metricCols(j: Obj): MetricCol[] {
  return arr(j.metrics)
    .map(obj)
    .map((m) => ({ key: str(m.key) ?? "", label: str(m.label) ?? str(m.key) ?? "", money: m.money === true }))
    .filter((m) => m.key !== "");
}

function metricColumns(ms: MetricCol[]): TableColumn[] {
  return ms.map((m) => ({ key: `m_${m.key}`, label_key: `metric.${m.key}`, label: m.label, type: m.money ? "money" : "number" }));
}

function metricCells(values: unknown, ms: MetricCol[]): Record<string, number | null> {
  const v = obj(values);
  return Object.fromEntries(ms.map((m) => [`m_${m.key}`, num(v[m.key])]));
}

function monthColumns(months: unknown, money: boolean): TableColumn[] {
  return arr(months)
    .map(str)
    .filter((m): m is string => !!m)
    .map((m) => ({ key: `p_${m}`, label_key: "col.month", label: m, type: money ? "money" : "number" }));
}

function monthCells(series: unknown, months: unknown): Record<string, number | null> {
  const s = obj(series);
  return Object.fromEntries(
    arr(months)
      .map(str)
      .filter((m): m is string => !!m)
      .map((m) => [`p_${m}`, num(s[m])]),
  );
}

function reportWarnings(j: Obj, ...extra: unknown[]): string[] {
  const out = [str(j.coverage), str(j.note), ...arr(j.totals_notes).map(str), ...arr(j.notes).map(str), ...extra.map(str)];
  const untracked = arr(j.not_tracked_for_this_network).map(str).filter(Boolean);
  if (untracked.length > 0) out.push(`Not tracked for this network: ${untracked.join(", ")}.`);
  return out.filter((w): w is string => !!w);
}

function reportBase(tool: TableTool, title: string, j: Obj, rows: TableRow[]): TablePayload {
  const p = base(tool, title, j, rows);
  p.total = rows.length;
  p.page = 0;
  p.page_size = rows.length;
  p.truncated = false; // report views are not paged
  p.currency = str(j.currency);
  p.rows = rows;
  return p;
}

function companyRows(list: unknown, ms: MetricCol[]): TableRow[] {
  return arr(list).map((r, i) => {
    const e = obj(r);
    return {
      id: str(e.company_id) ?? `row-${i}`,
      cells: { name: str(e.name), role: str(e.role) ?? str(e.place_name), ...metricCells(e.values, ms) },
      ask: `How is ${str(e.name) ?? "this company"} doing? Drill into it by product.`,
    };
  });
}

function totalRow(label: string, values: unknown, ms: MetricCol[]): TableRow {
  return { id: "total", cells: { name: label, role: null, ...metricCells(values, ms) } };
}

const ADAPTERS: Record<TableTool, (j: Obj) => TablePayload | null> = {
  bookings_find(j) {
    const list = arr(j.matches);
    const p = base("bookings_find", "Bookings", j, list);
    const distinct = list.length > 0 && obj(list[0]).registration_id === undefined;
    if (distinct) {
      p.title_key = "table.clients";
      p.title = "Clients";
      p.columns = [
        { key: "client", label_key: "col.client", label: "Client", type: "text", sub_key: "email" },
        { key: "user_id", label_key: "col.id", label: "ID", type: "number" },
      ];
      p.rows = list.map((r) => {
        const e = obj(r);
        const id = str(e.user_id) ?? "";
        return {
          id,
          cells: { client: str(e.client_name), email: str(e.email), user_id: num(e.user_id) },
          route: `#users/${id}`,
          ask: `Show me the bookings of client ${str(e.client_name) ?? ""} (user ${id}).`,
        };
      });
      return p;
    }
    p.columns = [
      { key: "client", label_key: "col.client", label: "Client", type: "text", sub_key: "email" },
      { key: "class", label_key: "col.class", label: "Class", type: "text", sub_key: "when" },
      { key: "status", label_key: "col.status", label: "Status", type: "status" },
      { key: "payment", label_key: "col.payment", label: "Payment", type: "status" },
      { key: "balance", label_key: "col.balance", label: "Balance", type: "money" },
      { key: "created", label_key: "col.created", label: "Created", type: "date" },
    ];
    p.rows = list.map((r) => {
      const e = obj(r);
      const id = str(e.registration_id) ?? "";
      const status = str(e.status);
      const payment = str(e.payment_status);
      return {
        id,
        cells: {
          client: str(e.client_name),
          email: str(e.email),
          class: str(e.class_name) ?? (num(e.schedule_id) !== null ? `#${num(e.schedule_id)}` : null),
          when: [str(e.class_weekday), str(e.class_time)].filter(Boolean).join(" ") || null,
          status,
          payment,
          balance: num(e.payment_balance),
          created: str(e.created),
        },
        tone: { status: bookingTone(status), payment: PAYMENT_TONE[payment ?? ""] ?? "neutral" },
        route: `#registrations/${id}`,
        ask: `Tell me more about booking #${id} (${str(e.client_name) ?? "client"}): payments, attendance and anything that needs attention.`,
      };
    });
    return p;
  },

  classes_find_classes(j) {
    const list = arr(j.matches);
    const p = base("classes_find_classes", "Classes", j, list);
    p.columns = [
      { key: "name", label_key: "col.class", label: "Class", type: "text", sub_key: "when" },
      { key: "trainer", label_key: "col.trainer", label: "Trainer", type: "text", sub_key: "place" },
      { key: "fill", label_key: "col.fill", label: "Booked", type: "text" },
      { key: "status", label_key: "col.status", label: "Status", type: "status" },
      { key: "start", label_key: "col.start", label: "Start", type: "date" },
    ];
    p.rows = list.map((r) => {
      const e = obj(r);
      const id = str(e.schedule_id) ?? "";
      const cap = num(e.capacity);
      const status = str(e.status);
      return {
        id,
        cells: {
          name: str(e.name) || `#${id}`,
          when: [str(e.time), num(e.duration_minutes) ? `${num(e.duration_minutes)} min` : null].filter(Boolean).join(" · ") || null,
          trainer: str(e.trainer_name),
          place: str(e.place_name),
          fill: `${num(e.registrations_count) ?? 0}${cap ? ` / ${cap}` : ""}`,
          status,
          start: str(e.start),
        },
        tone: { status: status === "active" ? "success" : status === "archive" ? "neutral" : "warning" },
        route: `#courses/schedules/${id}`,
        ask: `Show me the upcoming sessions and bookings of class #${id} (${str(e.name) ?? ""}).`,
      };
    });
    return p;
  },

  sessions_find_events(j) {
    const list = arr(j.events);
    const p = base("sessions_find_events", "Sessions", j, list);
    p.columns = [
      { key: "date", label_key: "col.date", label: "Date", type: "datetime" },
      { key: "course", label_key: "col.class", label: "Class", type: "text", sub_key: "place" },
      { key: "trainer", label_key: "col.trainer", label: "Trainer", type: "text" },
      { key: "going", label_key: "col.going", label: "Going", type: "text" },
      { key: "status", label_key: "col.status", label: "Status", type: "status" },
    ];
    p.rows = list.map((r) => {
      const e = obj(r);
      const id = str(e.event_id) ?? "";
      const a = obj(e.attendance_counts);
      const cap = num(e.capacity);
      const status = str(e.status);
      return {
        id,
        cells: {
          date: str(e.date),
          course: str(e.course_name),
          place: str(e.place_name),
          trainer: str(e.trainer_name),
          going: `${num(a.going) ?? 0}${cap ? ` / ${cap}` : ""}`,
          status,
        },
        tone: { status: status === "unplanned" ? "danger" : status === "finished" ? "neutral" : "success" },
        route: `#courses/events/${id}`,
        ask: `Show me the attendance for session #${id} (${str(e.course_name) ?? ""}, ${str(e.date) ?? ""}).`,
      };
    });
    return p;
  },

  payments_find_orders(j) {
    const list = arr(j.orders);
    const p = base("payments_find_orders", "Orders", j, list);
    p.currency = str(obj(list[0]).currency);
    p.columns = [
      { key: "client", label_key: "col.client", label: "Client", type: "text", sub_key: "product" },
      { key: "status", label_key: "col.status", label: "Status", type: "status" },
      { key: "payment", label_key: "col.payment", label: "Payment", type: "status" },
      { key: "charged", label_key: "col.charged", label: "Charged", type: "money" },
      { key: "balance", label_key: "col.balance", label: "Balance", type: "money" },
      { key: "created", label_key: "col.created", label: "Created", type: "date" },
    ];
    p.rows = list.map((r) => {
      const e = obj(r);
      const id = str(e.order_id) ?? "";
      const payment = str(e.payment_status);
      return {
        id,
        cells: {
          client: str(e.client_name),
          product: str(e.product_name),
          status: str(e.status),
          payment,
          charged: num(e.charged),
          balance: num(e.balance),
          created: str(e.created),
        },
        tone: { status: e.status === "completed" ? "success" : e.status === "deleted" ? "neutral" : "warning", payment: PAYMENT_TONE[payment ?? ""] ?? "neutral" },
        route: `#orders/${id}`,
        ask: `Tell me more about order #${id} (${str(e.client_name) ?? ""}, ${str(e.product_name) ?? ""}).`,
      };
    });
    return p;
  },

  // /mcp/network list adapters (ZMCP-20261123-001). No app routes: rows live in the Network app.
  network_find_units(j) {
    const list = arr(j.companies);
    const p = base("network_find_units", "Companies", j, list);
    p.total = num(j.matched) ?? num(j.total_companies) ?? list.length;
    p.columns = [
      { key: "name", label_key: "col.company", label: "Company", type: "text", sub_key: "role" },
      { key: "company_id", label_key: "col.id", label: "ID", type: "number" },
    ];
    p.rows = list.map((r) => {
      const e = obj(r);
      const id = str(e.company_id) ?? "";
      return {
        id,
        cells: { name: str(e.name), role: str(e.role), company_id: num(e.company_id) },
      };
    });
    return p;
  },

  network_list_product_codes(j) {
    const list = arr(j.products);
    const p = base("network_list_product_codes", "Products (SKU codes)", j, list);
    // api-v1 has no paging for this list — "load more" would refetch the same rows.
    p.truncated = false;
    if (str(j.note)) p.warnings.push(str(j.note) as string);
    p.columns = [
      { key: "name", label_key: "col.product", label: "Product", type: "text" },
      { key: "sku", label_key: "col.sku", label: "SKU code", type: "text" },
      { key: "type", label_key: "col.type", label: "Type", type: "status" },
    ];
    p.rows = list.map((r) => {
      const e = obj(r);
      const id = str(e.product_code_id) ?? "";
      const type = str(e.type);
      return {
        id,
        cells: { name: str(e.name), sku: str(e.sku_code), type },
        tone: { type: type === "external" ? "info" : "neutral" },
      };
    });
    return p;
  },

  network_get_overview(j) {
    const ms = metricCols(j);
    const rows = companyRows(j.companies, ms);
    if (rows.length > 0 && j.totals) rows.push(totalRow("Network total", j.totals, ms));
    const p = reportBase("network_get_overview", `Network overview ${str(j.month) ?? ""}`.trim(), j, rows);
    p.columns = [{ key: "name", label_key: "col.company", label: "Company", type: "text", sub_key: "role" }, ...metricColumns(ms)];
    p.warnings = reportWarnings(j, j.places_note);
    return p;
  },

  network_compare_units(j) {
    const metric = obj(j.metric);
    const money = metric.money === true;
    const rows: TableRow[] = arr(j.companies).map((r, i) => {
      const e = obj(r);
      return {
        id: str(e.company_id) ?? `row-${i}`,
        cells: { rank: num(e.rank), name: str(e.name), role: str(e.role), ...monthCells(e.series, j.months) },
        ask: `How is ${str(e.name) ?? "this company"} doing? Drill into it by product.`,
      };
    });
    const p = reportBase("network_compare_units", `Companies by ${str(metric.label) ?? "metric"}`, j, rows);
    p.columns = [
      { key: "rank", label_key: "col.rank", label: "#", type: "number" },
      { key: "name", label_key: "col.company", label: "Company", type: "text", sub_key: "role" },
      ...monthColumns(j.months, money),
    ];
    p.warnings = reportWarnings(j, j.more);
    return p;
  },

  network_get_unit(j) {
    const ms = metricCols(j);
    const rows: TableRow[] = arr(j.products).map((r, i) => {
      const e = obj(r);
      return {
        id: `${str(e.sku_code) ?? "row"}-${str(e.place_id) ?? i}`,
        cells: { name: str(e.product), role: str(e.place_name), ...metricCells(e.values, ms) },
      };
    });
    if (rows.length > 0 && j.company_total) rows.push(totalRow("Company total", j.company_total, ms));
    const company = obj(j.company);
    const p = reportBase("network_get_unit", `${str(company.name) ?? "Company"} ${str(j.month) ?? ""}`.trim(), j, rows);
    p.columns = [{ key: "name", label_key: "col.product", label: "Product", type: "text", sub_key: "role" }, ...metricColumns(ms)];
    p.warnings = reportWarnings(j);
    return p;
  },

  network_get_product_metric(j) {
    if (j.view === "metric_product") {
      const metric = obj(j.metric);
      const rows: TableRow[] = arr(j.products).map((r, i) => {
        const e = obj(r);
        return { id: str(e.sku_code) ?? `row-${i}`, cells: { name: str(e.product), ...monthCells(e.series, j.months) } };
      });
      const p = reportBase("network_get_product_metric", `Products by ${str(metric.label) ?? "metric"}`, j, rows);
      p.columns = [{ key: "name", label_key: "col.product", label: "Product", type: "text" }, ...monthColumns(j.months, metric.money === true)];
      p.warnings = reportWarnings(j);
      return p;
    }
    const ms = metricCols(j);
    const rows = companyRows(j.companies, ms);
    if (rows.length > 0 && j.totals) rows.push(totalRow("Network total", j.totals, ms));
    const product = obj(j.product);
    const p = reportBase("network_get_product_metric", `${str(product.name) ?? "Product"} ${str(j.month) ?? ""}`.trim(), j, rows);
    p.columns = [{ key: "name", label_key: "col.company", label: "Company", type: "text", sub_key: "role" }, ...metricColumns(ms)];
    p.warnings = reportWarnings(j, j.sort_note);
    return p;
  },
};

export interface TableInput {
  tool: string;
  args: unknown;
  text?: string;
  structured?: Record<string, unknown>;
  appUrl?: string | null;
}

/** Build the table payload, or null for non-table tools / unparseable results. Never throws. */
export function buildTable({ tool, args, text, structured, appUrl }: TableInput): TablePayload | null {
  if (!(TABLE_TOOLS as readonly string[]).includes(tool)) return null;
  try {
    let j: Obj | null = structured ? obj(structured) : null;
    if (!j && text) {
      const v = JSON.parse(text);
      j = obj(v);
    }
    if (!j) return null;
    const p = ADAPTERS[tool as TableTool](j);
    if (!p) return null;
    const q = { ...obj(args) };
    delete q.page;
    p.query = q;
    if (appUrl) p.app_url = appUrl.replace(/\/+$/, "") + "/";
    return p;
  } catch {
    return null;
  }
}
