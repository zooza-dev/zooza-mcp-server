import { z } from "zod";
import { withCompany } from "../auth/session-store.js";
import type { ZoozaAuth } from "../auth/types.js";
import { ZoozaApiError, zoozaFetch } from "../zooza.js";
import { getCallerContext, isAutoScopedRole } from "./caller-context.js";
import { companyIdSchema, pickStr, unwrapList } from "./common.js";
import {
  EMPTY_TRAINER_DIRECTORY,
  hasAnyTrainerLinks,
  loadTrainerDirectory,
  projectAdditionalTrainers,
  type TrainerDirectory,
} from "./trainer-directory.js";
import { additionalTrainerPay, payMissing, projectEventPay } from "./trainer-pay.js";
import type {
  ApiListResponse,
  AttendanceCounts,
  EventMatch,
  FindEventsResult,
  FindEventsScopeHint,
  RawEventRecord,
} from "./types.js";

const STATUS_VALUES = ["scheduled", "unplanned", "finished", "any"] as const;
const TYPE_VALUES = [
  "over_capacity",
  "under_capacity",
  "custom_replacement",
  "rescheduled",
  "substituted",
  "cancelled",
] as const;
const SORT_VALUES = [
  "date_asc",
  "date_desc",
  "event_no_asc",
  "event_no_desc",
  "created_asc",
  "created_desc",
] as const;

const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A fresh schema per field: one shared instance serialises as `$ref` for every field
 *  after the first, which leaves those fields without a `type` (tool-descriptions.test.ts). */
const numberOrNumberArray = () =>
  z.union([z.number().int().positive(), z.array(z.number().int().positive()).min(1)]);

export const findEventsTitle = "Find events (scheduled sessions)";

export const findEventsDescription =
  "List **events** (scheduled sessions of classes) in the caller's company. Use this whenever you need to resolve an `event_id` from natural language (\"my next class,\" \"Monday's ballet,\" \"all swim sessions this week,\" \"Sarah's classes tomorrow\") before chaining into another tool like `sessions_get_attendance` or `sessions_mark_attendance`. With no filters at all, returns the company's **upcoming** scheduled sessions (from today onward, earliest first) — not just the caller's — so a bare call stays near-term instead of dumping years of history. **Any** filter you add returns the FULL matching set, including PAST sessions: pass a `schedule_id` to get a class's entire history (past + future), or use `from`/`to` for an explicit window. There is no `past` flag — past sessions are just a range with `from` set early (or omitted alongside another scope). Filters cover date window, course, schedule, trainer, place, room, segment, billing period, status, and event-type (over-capacity, substituted, cancelled, etc.). Each returned row includes denormalised names (trainer, place, event-number), the event's date and duration, `capacity`, `free_spots` (remaining places = capacity − going, or null for open/unlimited events — use this to answer \"which sessions still have space\"), and an `attendance_counts` object (`going`, `attended`, `noshow`, `canceled`, `canceled_late`, `waitlist`). Read-only — does not modify events.\n\n**Additional lecturers.** Two separate fields, and they mean different things. `additional_trainers` = who is actually working THAT session alongside the main instructor. `class_additional_trainers` = the parent class's roster of people ELIGIBLE to work it, who are not necessarily on that session. Answer \"who is helping on Wednesday?\" from `additional_trainers`, never from the roster. Both are always arrays (`[]` = nobody), and neither includes the main instructor, who stays in `trainer_id`/`trainer_name`. Each entry is `{trainer_id, trainer_name, role}`; `role` is the raw enum — show it to operators as `secondary` = \"Secondary instructor\", `assistant` = \"Assistant\", `helper` = \"Assistant instructor\", `trainer` = \"Instructor\". `trainer_name` can be null if the lookup failed — that is not proof the trainer is gone. To CHANGE any of this, use `trainers_add_helpers`.\n\n**Trainer pay (payroll).** `pay` = `{rate_type_id, rate_type, payout_percentage, minutes, main_trainer}`; each `additional_trainers[]` entry has its own `pay`. Each trainer's `{amount}` is calculated by Zooza and equals the trainer report — use it as-is, never recompute it from rates. `amount: 0` = that trainer has no rate set for the session's rate type; `amount: null` = hidden from this caller (a trainer sees only their own). `payout_percentage` is a 0–1 fraction (cancelled sessions are 0). `pay` is null when the session has no rate type or this caller may not see financial data — never report that as 0. `main_trainer` is null when the session has no main instructor. For one trainer's monthly cost, sum `pay.main_trainer.amount` ONLY on rows whose `trainer_id` is that trainer, plus `pay.amount` of THEIR entry in `additional_trainers[]` — the `trainer_id` filter also returns sessions they are merely linked to (substituted away, class roster), which pay them nothing. The roster (`class_additional_trainers`) carries no pay.\n\n**Critical: \"my sessions\" / \"what am I teaching\" / \"my classes today\".** When the user is asking for THEIR OWN sessions (any first-person framing), you MUST pass `trainer_id` matching `whoami.identity.user_id`. Without it, this tool returns every trainer's events in the company — which is almost never what the user meant when they said \"my.\" The only exception: when the caller's role is `member` or `external_member`, the server silently auto-scopes to their assignments anyway; `meta.scoped_to` in the response flags when this has happened.\n\nFilter notes:\n- `trainer_id` matches across FIVE trainer relationships including pre-substitution and schedule-level extras. Treat it as \"events trainer X is connected to,\" not strictly \"events trainer X currently teaches.\"\n- `status` uses raw db terms: `scheduled` (default — only state attendance can be tracked on), `unplanned` (includes cancelled events), `finished`, or `any`.\n- `segment_id=[0]` is a sentinel matching events with NO segment assignment.\n- Counters in `attendance_counts` may be sub-second-stale; for real-time counts on one event, chain into `sessions_get_attendance`. DISPLAYING A CLASS'S TIMETABLE: when the user wants to SEE a class's sessions (e.g. viewing or COPYING a class), render them as a weekly GRID — days across the top (Mon–Sun), time down the left, like the Zooza app calendar — collapsed to the weekday+time pattern with the run range + session count in a one-line caption; list individual dates only if the user explicitly asks. (Display only — ignore when you are merely resolving an event_id to chain into another tool.)";

export const findEventsInputSchema = {
  company_id: companyIdSchema,
  ids: z
    .array(z.number().int().positive())
    .min(1)
    .optional()
    .describe(
      "Specific event (session) ids to fetch. Bypasses the upcoming/scheduled defaults so the requested rows come back as-is.",
    ),
  from: z
    .string()
    .optional()
    .describe(
      "YYYY-MM-DD, inclusive lower bound on event date. To see PAST sessions, set this (e.g. from a schedule's start) — there is no `past` flag; past + future is simply an unbounded-below range.",
    ),
  to: z.string().optional().describe("YYYY-MM-DD, inclusive upper bound on event date."),
  date: z.string().optional().describe("YYYY-MM-DD, exact-day match."),
  status: z
    .enum(STATUS_VALUES)
    .optional()
    .describe(
      'Event lifecycle status. Default "scheduled" (matches dashboard; attendance can only be tracked on scheduled events). "unplanned" covers cancelled events. "any" expands to (scheduled, unplanned).',
    ),
  type: z
    .enum(TYPE_VALUES)
    .optional()
    .describe(
      'Event-shape filter. "cancelled" surfaces events explicitly cancelled (server-side maps to status=unplanned). Other values target dashboard cases: oversold, undersold, ad-hoc replacements, etc.',
    ),
  schedule_id: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Restrict to sessions belonging to one class. Resolve with classes_find_classes."),
  course_id: numberOrNumberArray()
    .optional()
    .describe(
      "Restrict to sessions of one or more programmes (courses). Resolve with classes_find_courses.",
    ),
  trainer_id: numberOrNumberArray()
    .optional()
    .describe(
      "Restrict to sessions an instructor is connected to (one or more). Resolve: classes_find_resource kind:trainer. See the trainer filter note above — this matches across five trainer relationships.",
    ),
  place_id: numberOrNumberArray()
    .optional()
    .describe("Restrict to sessions at one or more venues (places). Resolve: classes_find_resource kind:place."),
  room_id: numberOrNumberArray()
    .optional()
    .describe("Restrict to sessions held in one or more specific rooms within a venue."),
  segment_id: z
    .array(z.number().int().nonnegative())
    .min(1)
    .optional()
    .describe(
      "Schedule-segment id(s). Pass [0] to match events with NO segment assignment (sentinel).",
    ),
  billing_period_id: numberOrNumberArray()
    .optional()
    .describe(
      "Restrict to sessions in one or more billing periods (a.k.a. terms). Resolve: classes_find_resource kind:billing_period.",
    ),
  sort: z
    .enum(SORT_VALUES)
    .optional()
    .describe(
      "Result ordering. date_asc/date_desc sort by session date; event_no_asc/event_no_desc by event number; created_asc/created_desc by record creation time. Default date_asc.",
    ),
  page: z.number().int().min(0).optional().describe("0-based page index (default 0)."),
  page_size: z
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .optional()
    .describe("Number of results per page (max 200)."),
};

const inputSchema = z.object(findEventsInputSchema);

/** Today as YYYY-MM-DD in the server's local time. Used as the default lower
 *  bound for a fully unscoped search so it returns near-term sessions rather
 *  than the entire history. A lower bound only needs to include today's date;
 *  local-time is close enough (no per-company tz handling exists here yet). */
function todayDate(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function runFindEvents(
  rawInput: unknown,
  auth: ZoozaAuth,
): Promise<{
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: FindEventsResult;
}> {
  const parsed = inputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return errorResult(
      `Missing or invalid input: ${parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"} — ${i.message}`)
        .join("; ")}.`,
    );
  }
  const input = parsed.data;

  // Local date-shape validation (api-v1 silently drops malformed dates).
  for (const field of ["from", "to", "date"] as const) {
    const v = input[field];
    if (v !== undefined && !ISO_DATE.test(v)) {
      return errorResult(
        `Invalid ${field}: '${v}' — expected YYYY-MM-DD.`,
      );
    }
  }

  const warnings: string[] = [];
  // The schema already caps at MAX_PAGE_SIZE, but a wrapper or future schema
  // change might let a larger value through. Clamp defensively and warn.
  const requestedPageSize = input.page_size ?? DEFAULT_PAGE_SIZE;
  let pageSize = requestedPageSize;
  if (pageSize > MAX_PAGE_SIZE) {
    pageSize = MAX_PAGE_SIZE;
    warnings.push(`page_size clamped to ${MAX_PAGE_SIZE} (received ${requestedPageSize}).`);
  }
  const page = input.page ?? 0;

  // When the caller is targeting specific event ids, don't second-guess
  // them with date/status defaults — they want the requested rows as-is.
  // The dashboard defaults only apply for open-ended searches.
  const targetingIds = input.ids !== undefined && input.ids.length > 0;

  const query: Record<string, string | number | undefined> = {
    filter: "filter",
    page,
    page_size: pageSize,
    sort_by: input.sort ?? "date_asc",
    // Trainer pay calculated by api-v1, one query per page (spec ZMCP-20261029-001).
    load_pay: 1,
  };

  if (input.status !== undefined) {
    query.status = input.status;
  } else if (!targetingIds) {
    query.status = "scheduled";
  }

  // No hidden date filter. The old code injected `upcoming_events=true` for any
  // non-id search, which is not a sort but a set-restricting FILTER (it dropped
  // ~8800 of 9169 past sessions on the test company) — that silently truncated
  // schedule listings and their counts. Instead: sort date_asc (already set) and
  // let from/to/date do all date scoping. Only a FULLY unscoped call gets a
  // `from=today` default, so a bare "list sessions" returns near-term rows rather
  // than the entire history oldest-first. Any scope (schedule_id, course_id, ids,
  // trainer/place/room/segment/billing-period, type) or any explicit date filter
  // suppresses it → the complete matching set (incl. past). spec ZMCP-20260827-002.
  const hasScope =
    targetingIds ||
    input.schedule_id !== undefined ||
    input.course_id !== undefined ||
    input.trainer_id !== undefined ||
    input.place_id !== undefined ||
    input.room_id !== undefined ||
    input.segment_id !== undefined ||
    input.billing_period_id !== undefined ||
    input.type !== undefined ||
    input.from !== undefined ||
    input.to !== undefined ||
    input.date !== undefined;
  if (!hasScope) {
    const today = todayDate();
    query.from = today;
    warnings.push(
      `No filters given — defaulted to sessions from ${today} onward (ordered by date). ` +
        "Pass from/to, a schedule_id, or a date to widen — e.g. set `from` to include past sessions.",
    );
  }
  if (input.from !== undefined) query.from = input.from;
  if (input.to !== undefined) query.to = input.to;
  if (input.date !== undefined) query.date = input.date;
  if (input.type !== undefined) query.type = input.type;
  if (input.schedule_id !== undefined) query.schedule_id = input.schedule_id;
  if (input.ids !== undefined) query.ids = pipeJoin(input.ids);
  if (input.course_id !== undefined) query.course_id = pipeJoin(input.course_id);
  if (input.trainer_id !== undefined) query.trainer_id = pipeJoin(input.trainer_id);
  if (input.place_id !== undefined) query.place_id = pipeJoin(input.place_id);
  if (input.room_id !== undefined) query.room_id = pipeJoin(input.room_id);
  if (input.segment_id !== undefined) query.segment_id = pipeJoin(input.segment_id);
  if (input.billing_period_id !== undefined)
    query.billing_period_id = pipeJoin(input.billing_period_id);

  try {
    const callAuth = withCompany(auth, input.company_id!);
    const [raw, caller] = await Promise.all([
      zoozaFetch<ApiListResponse<RawEventRecord> | RawEventRecord[]>(
        "/events",
        { query },
        callAuth,
      ),
      // Detection of server-side trainer auto-scoping needs the caller's
      // role. /v1/user is the cheapest way to read it; ride along in
      // parallel with the events fetch so the wall-clock impact is
      // bounded by the slower of the two requests.
      safeCallerContext(callAuth),
    ]);
    const { records, total } = unwrapList<RawEventRecord>(raw);

    // Names are not in the events payload — trainers_events/trainers_schedules
    // carry only trainer_id + role — so resolve them from the roster. Skipped
    // entirely when no row on this page has additional lecturers, which is the
    // common case.
    const needsNames = hasAnyTrainerLinks([
      ...records.map((r) => r.trainers_events),
      ...records.map((r) => r.trainers_schedules),
    ]);
    const trainerDir: TrainerDirectory = needsNames
      ? await loadTrainerDirectory(callAuth)
      : EMPTY_TRAINER_DIRECTORY;
    if (payMissing(records)) {
      warnings.push("Trainer pay unavailable (the API did not return it) — pay is null.");
    }

    const events: EventMatch[] = records.map((r) => projectEvent(r, trainerDir));

    const scoped_to: FindEventsScopeHint | null =
      caller && isAutoScopedRole(caller.role) && caller.user_id !== null
        ? { reason: "caller_is_trainer", trainer_id: caller.user_id }
        : null;

    const result: FindEventsResult = {
      meta: {
        page,
        page_size: pageSize,
        total,
        scoped_to,
        ...(warnings.length > 0 ? { warnings } : {}),
      },
      events,
    };

    // Dual-content response: compact markdown for the LLM to pass through
    // verbatim (saves output tokens vs reformatting JSON every turn) and
    // structuredContent with the full JSON for chaining into
    // sessions_get_attendance / sessions_mark_attendance. MCP clients that support
    // structuredContent may also render it as a richer widget.
    return {
      content: [{ type: "text", text: formatEventsMarkdown(result, input) }],
      structuredContent: result,
    };
  } catch (error) {
    if (error instanceof ZoozaApiError) {
      return errorResult(
        `Could not list events (api-v1 ${error.status}: ${error.humanMessage}).`,
      );
    }
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Compact markdown summary the LLM passes through to the user. Designed
 * to be scannable in Claude.ai's renderer (one bullet per session, grouped
 * by date) and to avoid re-stating data the LLM can pull from
 * structuredContent on follow-up questions.
 *
 * Format:
 *
 *   **{title}** — showing **{n} of {total}** *(scoped hint)*
 *
 *   ### {weekday}, {month} {day}
 *   - **HH:MM** — Course @ Place — Trainer (going/capacity)
 *
 * Edge handling: empty result → "no matches" line. Capacity = 0 (open
 * events) → just the going count. Trainer / place absent → skipped.
 * Unplanned events get a "[cancelled]" suffix; finished events get "[done]".
 */
function formatEventsMarkdown(
  result: FindEventsResult,
  input: z.infer<typeof inputSchema>,
): string {
  if (result.events.length === 0) {
    return "No matching events found.";
  }

  const title = inferTitle(input);
  const scope = result.meta.scoped_to
    ? " *(scoped to your assignments)*"
    : "";
  const headerLine = `**${title}** — showing **${result.events.length} of ${result.meta.total}**${scope}`;

  // Group by YYYY-MM-DD prefix of the event's date string. api-v1 emits
  // local time; we slice rather than parsing to avoid timezone churn.
  const groups = new Map<string, EventMatch[]>();
  const order: string[] = [];
  for (const ev of result.events) {
    const dateKey = (ev.date ?? "").slice(0, 10);
    if (!groups.has(dateKey)) {
      groups.set(dateKey, []);
      order.push(dateKey);
    }
    groups.get(dateKey)!.push(ev);
  }

  const sections: string[] = [];
  for (const dateKey of order) {
    sections.push(`### ${formatDateHeader(dateKey)}`);
    for (const ev of groups.get(dateKey)!) {
      sections.push(`- ${formatEventLine(ev)}`);
    }
  }

  const out = [headerLine, "", ...sections];
  if (result.meta.warnings && result.meta.warnings.length > 0) {
    out.push("");
    out.push(`_Warnings: ${result.meta.warnings.join("; ")}_`);
  }
  return out.join("\n");
}

function inferTitle(input: z.infer<typeof inputSchema>): string {
  if (input.type === "cancelled") return "Cancelled sessions";
  if (input.status === "unplanned") return "Unplanned sessions";
  // Only a FULLY unscoped search defaults to from=today (see runFindEvents) — that
  // one is genuinely "Upcoming". Any scope or date filter returns the full matching
  // set (which may include past), so it's just "Sessions".
  const scoped =
    (input.ids !== undefined && input.ids.length > 0) ||
    input.schedule_id !== undefined ||
    input.course_id !== undefined ||
    input.trainer_id !== undefined ||
    input.place_id !== undefined ||
    input.room_id !== undefined ||
    input.segment_id !== undefined ||
    input.billing_period_id !== undefined ||
    input.from !== undefined ||
    input.to !== undefined ||
    input.date !== undefined ||
    input.status === "finished" ||
    input.status === "any";
  return scoped ? "Sessions" : "Upcoming sessions";
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

function formatDateHeader(yyyymmdd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyymmdd)) return yyyymmdd || "(no date)";
  // Parse as local-date to avoid the UTC midnight shift that "YYYY-MM-DD"
  // strings get when fed straight into new Date().
  const [y, m, d] = yyyymmdd.split("-").map((n) => parseInt(n, 10));
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return yyyymmdd;
  return `${WEEKDAYS[dt.getDay()]}, ${MONTHS[dt.getMonth()]} ${dt.getDate()}`;
}

function formatEventLine(ev: EventMatch): string {
  const time = (ev.date ?? "").slice(11, 16) || "??:??";
  const parts: string[] = [`**${time}**`];

  if (ev.course_name) {
    parts.push(`— ${ev.course_name}`);
  }
  if (ev.place_name) {
    parts.push(`@ ${ev.place_name}`);
  }
  if (ev.trainer_name) {
    parts.push(`— ${ev.trainer_name}`);
  }

  // Attendance hint: going/capacity for closed-capacity events; bare
  // going count for open-capacity (capacity=0). Skip when neither is
  // informative.
  const going = ev.attendance_counts.going;
  if (ev.capacity > 0) {
    const free = ev.free_spots ?? 0;
    parts.push(`(${going}/${ev.capacity}, ${free} free)`);
  } else if (going > 0) {
    parts.push(`(${going} going)`);
  }

  // Status badge suffix (only when non-default).
  if (ev.status === "unplanned") parts.push("**[cancelled]**");
  else if (ev.status === "finished") parts.push("[done]");

  // event_id MUST appear in the rendered text — it's the join key for chaining
  // into sessions_get_attendance / sessions_mark_attendance. Clients that don't surface
  // structuredContent to the model (e.g. plain browser chat) can only see this
  // markdown, so omitting the id silently breaks the documented chain.
  parts.push(`· \`event_id:${ev.event_id}\``);

  return parts.join(" ");
}

function projectEvent(
  r: RawEventRecord,
  trainerDir: TrainerDirectory,
): EventMatch {
  const attendance_counts: AttendanceCounts = {
    going: toInt(r.__calc__attendance__going),
    attended: toInt(r.__calc__attendance__attended),
    noshow: toInt(r.__calc__attendance__noshow),
    canceled: toInt(r.__calc__attendance__canceled),
    canceled_late: toInt(r.__calc__attendance__canceled_late),
    waitlist: toInt(r.__calc__attendance__waitlist),
  };

  // Segments: prefer the embedded segments[] (richer), fall back to the
  // __schedule_segments__name materialiser column, which api-v1 joins with '|'
  // (class/Materialization.php:421, GROUP_CONCAT … SEPARATOR '|'). It was split on ','
  // until 2026-11-22: a session in two blocks showed as one block "A|B", and a block
  // name containing a comma was cut in two.
  let segments: string[] = [];
  if (Array.isArray(r.segments) && r.segments.length > 0) {
    segments = r.segments
      .map((s) => (typeof s?.name === "string" ? s.name : ""))
      .filter((n) => n.length > 0);
  } else if (typeof r.__schedule_segments__name === "string" && r.__schedule_segments__name.length > 0) {
    segments = r.__schedule_segments__name
      .split("|")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }

  const course_name = pickStr(r.course?.name) ?? "";
  const trainer_name = pickStr(r.__calc__event_trainer) ?? "";
  const place_name = pickStr(r.__calc__event_place) ?? "";
  const event_number = stringify(r.__calc__event_number);
  const capacity = toInt(r.schedule?.capacity);
  // Derived remaining places. capacity=0 means open/unlimited → null (no cap to
  // subtract against), mirroring the markdown hint below which shows a bare
  // "going" count in that case.
  const free_spots = capacity > 0 ? Math.max(0, capacity - attendance_counts.going) : null;
  const has_public_summary =
    typeof r.summary_public === "string" && r.summary_public.trim().length > 0;
  const cancellation_reasoning_public =
    typeof r.cancellation_reasoning_public === "string" &&
    r.cancellation_reasoning_public.length > 0
      ? r.cancellation_reasoning_public
      : null;

  return {
    event_id: r.id,
    schedule_id: r.schedule_id ?? 0,
    course_id: r.course_id ?? 0,
    trainer_id: r.trainer_id ?? 0,
    place_id: r.place_id ?? 0,
    room_id: r.room_id ?? 0,
    date: pickStr(r.date) ?? "",
    duration: toInt(r.duration),
    status: pickStr(r.status) ?? "",
    course_name,
    trainer_name,
    place_name,
    event_number,
    capacity,
    free_spots,
    attendance_counts,
    segments,
    is_substituted: !!r.substituted,
    is_replacement: !!r.is_custom_replacement_event,
    has_public_summary,
    cancellation_reasoning_public,
    additional_trainers: projectAdditionalTrainers(r.trainers_events, trainerDir).map((t) => ({
      ...t,
      pay: additionalTrainerPay(r, t.trainer_id),
    })),
    class_additional_trainers: projectAdditionalTrainers(r.trainers_schedules, trainerDir),
    pay: projectEventPay(r),
  };
}

/**
 * Best-effort caller context fetch. Returns null on failure so we degrade
 * gracefully: scoped_to becomes null and the LLM gets standard results
 * instead of the call hard-failing because /v1/user is briefly unhappy.
 */
async function safeCallerContext(auth: ZoozaAuth) {
  try {
    return await getCallerContext(auth);
  } catch {
    return null;
  }
}

function pipeJoin(v: number | number[]): string {
  return Array.isArray(v) ? v.join("|") : String(v);
}

function stringify(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  return String(v);
}

function toInt(v: number | string | undefined | null): number {
  if (v === undefined || v === null || v === "") return 0;
  const n = typeof v === "number" ? v : Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : 0;
}

function errorResult(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}
