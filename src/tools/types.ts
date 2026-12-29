export type ScheduleType = "fixed_period" | "lead_collection";
export type Cadence = "daily" | "weekly" | "biweekly" | "monthly";
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export interface ResolvedSchedule {
  course_id: number;
  course_name: string;
  /** Optional. Omit when the user didn't explicitly request a name — api-v1 auto-renders `{course_name} {class_name} {session_dates}` for end users. */
  name?: string;
  place_id: number;
  place_name: string;
  room_id: number;
  trainer_id: number;
  trainer_rate_type_id: number;
  capacity: number;
  duration_minutes: number;
  all_day: boolean;
  online_registration: boolean;
  schedule_type: ScheduleType;
  unit_price: number;
  price: number;
  registration_fee: number;
  /** Session budget: planned session count. Enters no price (API-20261130-001). */
  events_budget: number;
  billing_period_id?: number;
  /** schedules.in_trial, applied by classes_commit_class as a follow-up PUT. Absent = programme default. */
  trial_enabled?: boolean;
  /**
   * The operator's TOTAL for the whole run, carried from the course when it is
   * priced in instalments. classes_commit_class divides it by the created session
   * count to produce `unit_price`, because that count does not exist until the
   * sessions do. Absent for one-off pricing, where `price` already IS the total.
   */
  total_price?: number;
}

export interface AvailablePaymentTemplate {
  id: number;
  name: string;
  selected_by_default: boolean;
}

export interface PreviewScheduleResult {
  schedule: ResolvedSchedule;
  payment_templates: AvailablePaymentTemplate[];
  warnings: string[];
}

export interface PreviewEvent {
  date_string: string;
  time: string;
  time_minutes: number;
  duration: number;
  trainer_id?: number;
}

/**
 * Outgoing block sent to api-v1 /v1/events/preview/. Each block must carry
 * EXACTLY ONE of `until_date` or `count` — api-v1 rejects both/neither with
 * `wrong_parameters_sent:block_repeat_mode`.
 */
export interface EventsPreviewBlock {
  weekdays?: Weekday[];
  time_minutes: number;
  duration: number;
  all_day: boolean;
  billable: boolean;
  cadence?: Cadence;
  trainer_id?: number;
  until_date?: string;
  count?: number;
}

export interface AdditionalDate {
  date_string: string;
  time_minutes: number;
  duration: number;
  billable: boolean;
  trainer_id?: number;
}

export interface EventsPreviewRequest {
  place_id: number;
  from_date: string;
  blocks: EventsPreviewBlock[];
  additional_dates: AdditionalDate[];
  skip_holidays: boolean;
  skip_school_holidays: boolean;
  skip_custom_holidays: boolean;
}

export interface EventsPreviewResponseEvent {
  date_string: string;
  time_minutes: number;
  duration: number;
  billable: boolean;
  trainer_id?: number;
}

export interface EventsPreviewSkipped {
  date_string: string;
  reason: string;
  label?: string;
}

export interface EventsPreviewResponse {
  events: EventsPreviewResponseEvent[];
  skipped: EventsPreviewSkipped[];
  holidays_snapshot_id?: string | null;
}

export interface CourseDto {
  id: number;
  name: string;
  registration_type?: "single" | "full2" | "open";
  target_audience?: string;
  price_type?: string;
  unit_price?: number | string;
  price?: number | string;
  registration_fee?: number | string;
  events_budget?: number | string;
  /** Deprecated alias of `events_budget`, still returned by api-v1 for a transition. */
  billable_events?: number | string;
  /** "none" = the programme offers no trial lessons. */
  trial_type?: string;
}

export interface PlaceDto {
  id: number;
  name: string;
  rooms?: Array<{ id: number; name?: string; capacity?: number }>;
}

/**
 * Common envelope returned by api-v1's list endpoints (e.g. /v1/courses).
 * Settings echoes back the applied query filters so the LLM can confirm
 * what was searched.
 */
export interface ApiListResponse<T> {
  total?: number;
  page?: number;
  page_size?: number;
  settings?: Record<string, unknown>;
  data?: T[];
}

/** Shape returned to the LLM by find_* tools (envelope only — matches[] is per-tool). */
export interface FindMatchesEnvelope<T> {
  matches: T[];
  total: number;
  page: number;
  page_size: number;
  truncated: boolean;
  echo: Record<string, unknown>;
}

/** Curated match shape for classes_find_courses — see ZMCP-20260523-001. */
export interface CourseMatch {
  id: number;
  name: string;
  registration_type: string;
  target_audience: string;
  price: number;
  unit_price: number;
  price_type: string;
  archive: boolean;
  online_registration: boolean;
  schedules_count: number;
  registrations_count: number;
}

/** Raw course row from GET /v1/courses/{id} as consumed by
 *  classes_update_course_settings (ZMCP-20260805-001). The tool reads current
 *  values dynamically per whitelisted section field, so the shape is an open
 *  record plus the header fields it always surfaces and the guard-echo flags
 *  it always reads. */
export interface CourseSettingsRecord {
  id: number;
  name: string;
  registration_type?: string;
  archive?: boolean | number | string;
  feedback_during_course?: boolean | number | string;
  feedback_after_course?: boolean | number | string;
  fees_included_in_price?: boolean | number | string;
  __calc__registrations_count?: number | string;
  [field: string]: unknown;
}

/** Raw course record from /v1/courses — superset of CourseDto, only the fields classes_find_courses reads. */
export interface RawCourseRecord {
  id: number;
  name: string;
  registration_type?: string;
  target_audience?: string;
  price?: number | string;
  unit_price?: number | string;
  price_type?: string;
  archive?: boolean;
  online_registration?: boolean;
  __calc__schedules_count?: number | string;
  __calc__registrations_count?: number | string;
}

/** Curated match shape for classes_find_classes — see ZMCP-20260615-001.
 *  `start`/`end`/`time` + `trainer_name`/`place_name` are the disambiguators when
 *  several classes share a name; `schedule_id` is the resolve payload (feeds
 *  comms_send_message audience.schedule_id). `course_name` is intentionally
 *  ABSENT: the /schedules collection path does not honor load_course, so only
 *  course_id is available without a second call — resolve the name with
 *  classes_find_courses if needed. */
export interface ScheduleMatch {
  schedule_id: number;
  name: string;
  course_id: number;
  start: string;
  end: string;
  time: string;
  trainer_id: number;
  trainer_name: string;
  place_id: number;
  place_name: string;
  /** Room within the venue (`0` = no specific room). Two classes can share a
   *  place_id and differ only here — copy it into classes_preview_schedule. */
  room_id: number;
  /** The class's own session length in minutes — may differ from the
   *  programme default that classes_preview_schedule falls back to. */
  duration_minutes: number;
  /** Instructor pay-rate type (`0` = none set, or hidden from the caller's role). */
  trainer_rate_type_id: number;
  capacity: number;
  registrations_count: number;
  /** Number of sessions (events) the schedule has — from the materialised
   *  `total_events` column. Lets a caller answer "which classes have sessions /
   *  how many" without a sessions_find_events scan. May lag live event edits by
   *  the cron materialiser interval; for an exact live count chain sessions_find_events. */
  sessions_count: number;
  status: string;
  /** Whether the class currently has a trial enabled (schedule `in_trial`). */
  in_trial: boolean;
  /** The class's additional lecturers — people who work it ALONGSIDE the main
   *  instructor in `trainer_id`/`trainer_name`. At class level this is the
   *  eligibility roster; which sessions each actually works comes from
   *  sessions_find_events. `[]` when there are none. */
  additional_trainers: AdditionalTrainer[];
  /** Public per-schedule booking URL (`__calc__registration_url`); `""` when the
   *  class isn't publicly bookable or the company has no registration widget. */
  registration_url: string;
  /** Billing period (a.k.a. term) the class belongs to; `0` when none. */
  billing_period_id: number;
  /** Schedule kind — e.g. `lead_collection` (a lead pipeline) or `fixed_period`;
   *  `""` when unset. Lets a caller spot a lead-collection schedule. */
  schedule_type: string;
}

/** Raw schedule record from /v1/schedules (collection path, load_trainer=1).
 *  Only the fields classes_find_classes reads are typed. */
export interface RawScheduleRecord {
  id: number;
  name?: string;
  course_id?: number;
  start?: string;
  end?: string;
  /** Minutes since midnight (int) — see scheduleTimeHHMM in common.ts. */
  time?: number | string;
  trainer_id?: number;
  place_id?: number;
  room_id?: number | string;
  duration?: number | string;
  trainer_rate_type_id?: number | string;
  capacity?: number | string;
  status?: string;
  /** Materialised session count (schedules.total_events). Drives sessions_count and
   *  the with_events=1 has-sessions filter. */
  total_events?: number | string;
  /** Schedule kind (schedules.schedule_type), e.g. lead_collection / fixed_period. */
  schedule_type?: string;
  /** Trial-enabled flag (schedules.in_trial). */
  in_trial?: boolean | number | string;
  /** Denormalised venue name (Schedule::place()). */
  __calc__course_place?: string;
  /** Materialised active-registration count (Schedule __calc__registered). */
  __calc__registered?: number | string;
  /** Materialised public booking deep-link (Schedule __calc__registration_url). */
  __calc__registration_url?: string;
  /** Present only when the request passed load_trainer=1. */
  trainer?: {
    id?: number;
    first_name?: string;
    last_name?: string;
  };
  /** The class's ADDITIONAL lecturers. Present only when the request passed
   *  load_trainers=1 (plural — added by api-v1 5890eb95 for handoff
   *  zooza-mcp-to-api-v1-20260908-001), and OMITTED entirely on classes that
   *  have none. Note load_trainer (singular) is a different flag for the MAIN
   *  instructor above; both are wanted, neither replaces the other. */
  trainers_schedules?: Array<{ trainer_id?: number; role?: string }>;
  /** Loaded by default (load_billing_period, api-v1 Collection/Schedules.php:50,225-228). */
  billing_periods_schedules?: BillingPeriodScheduleLink | BillingPeriodScheduleLink[] | null;
}

interface BillingPeriodScheduleLink {
  billing_period_id?: number | string | null;
}

/** Curated booking row for bookings_find (default mode) — see ZMCP-20260615-002.
 *  Resolves a BOOKING (registration) → `registration_id`. `client_name` is the
 *  ENROLLED person (ef_full_name — the child in a kids' class), falling back to
 *  the account holder; `user_id` is the account holder (the comms/payment target).
 *  Course/schedule NAMES are intentionally ABSENT: build_advanced_query only joins
 *  `course_name` / `schedule_name` in export mode (common.php:6478,6501), and export
 *  bypasses pagination — a single paged call carries only the ids. Resolve names
 *  with classes_find_courses / classes_find_classes if needed. */
export interface RegistrationMatch {
  registration_id: number;
  user_id: number;
  client_name: string;
  email: string;
  course_id: number;
  schedule_id: number;
  status: string;
  payment_status: string;
  /** Total CHARGED (negative), not what is still owed — __calc__debt. */
  payment_debt: number;
  /** Amount actually received — __calc__paid. */
  payment_paid: number;
  /** payment_paid + payment_debt: negative = still owed, positive = overpaid — __calc__balance. */
  payment_balance: number;
  /** When the booking was made, "YYYY-MM-DD HH:MM:SS" — "the most recent booking". */
  created?: string;
  /** Only with include_extra_fields — filled custom booking-form answers. */
  extra_fields?: Array<{ field: string; label: string; value: string }>;
  /** When the class meets (class-info.ts); absent when unknown. */
  class_name?: string;
  class_weekday?: string;
  class_time?: string;
}

/** Curated client row for bookings_find `distinct: true` — one row per account
 *  holder (GROUP BY user_id). Person fields only; the misleading per-booking
 *  fields (status, payment, which class) are dropped because the row no longer
 *  represents one booking. `client_name` here is the account holder. */
export interface ClientMatch {
  user_id: number;
  client_name: string;
  email: string;
}

/** Raw registration row from GET /v1/registrations?advanced_search=1 — only the
 *  fields bookings_find projects are typed (the $select is large; common.php:6469+). */
export interface RawRegistrationRecord {
  registration_id?: number;
  /** r.created AS created (common.php:8064) — when the booking was made. */
  created?: string;
  user_id?: number | string;
  /** r.__users__full_name (common.php:6542) — the account holder / payer. */
  full_name?: string;
  /** r.__extra_fields__full_name AS ef_full_name (common.php:6572) — the enrolled
   *  person (often the child); preferred for the roster display name. */
  ef_full_name?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  course_id?: number;
  schedule_id?: number;
  status?: string;
  payment_status?: string;
  /** r.__calc__debt AS payment_debt (common.php:6544) — decimal, may arrive as string. */
  payment_debt?: number | string;
  /** r.__calc__paid AS payment_paid (common.php:8138). */
  payment_paid?: number | string;
  /** r.__calc__balance AS payment_balance (common.php:8136). */
  payment_balance?: number | string;
  /** r.__extra_fields__extra_field_N AS ef_extra_field_N (common.php:8174-8188) —
   *  the raw answer; a choice field holds the option KEY. See extra-fields.ts. */
  [efSlot: `ef_extra_field_${number}`]: string | number | null | undefined;
}

/** Curated match shape for classes_find_resource (kind:'billing_period') — see ZMCP-20260523-004. */
export interface BillingPeriodMatch {
  id: number;
  name: string;
  active: boolean;
  /** Optional calendar span. Added to api-v1 by migration
   *  2026_07_02_120000_billing_periods_add_period_dates.sql (spec API-20260702-001)
   *  and serialised since; this tool dropped both until ZMCP-20260824-002.
   *  Either bound may be null — an open-ended period is a valid state. */
  period_start: string | null;
  period_end: string | null;
}

/** Raw billing period record from /v1/billing_periods. */
export interface RawBillingPeriodRecord {
  id: number;
  name: string;
  active?: boolean;
  period_start?: string | null;
  period_end?: string | null;
}

/** Curated match shape for classes_find_resource (kind:'trainer_rate_type') — see ZMCP-20260703-001. */
export interface TrainerRateTypeMatch {
  id: number;
  name: string;
  minutes: number | null;
  type: string | null;
}

/** Raw trainer rate type record from /v1/trainer_rates/types. Company-level config. */
export interface RawTrainerRateTypeRecord {
  id: number;
  name: string;
  minutes?: number | null;
  type?: string | null;
}

/** Curated match shape for classes_find_resource (kind:'trainer') — see ZMCP-20260523-003. */
export interface TrainerMatch {
  id: number;
  full_name: string;
  email: string;
  active: boolean;
  /**
   * True for system-wide placeholder trainers ("To be decided", "Trainer unassigned",
   * "Guest trainer", etc.) — accepted by api-v1 as `trainer_id` but with no real
   * user behind them. Treat them as valid pick options when the operator hasn't
   * assigned a real person yet.
   */
  virtual: boolean;
}

/** Raw user record from /v1/users. */
export interface RawUserRecord {
  id: number;
  first_name?: string;
  last_name?: string;
  email?: string;
  role?: { role?: string } | string;
}

/** One additional lecturer on a class or a session (spec ZMCP-20260908-002).
 *  NOT the main instructor — that stays in `trainer_id` / `trainer_name`.
 *  `role` is the raw api-v1 enum: secondary | assistant | helper | trainer.
 *  `trainer_name` is null when the roster lookup failed or the id is unknown —
 *  never treat null as proof the trainer does not exist. */
export interface AdditionalTrainer {
  trainer_id: number;
  trainer_name: string | null;
  role: string | null;
  /** sessions_find_events only (session assignments, never the class roster):
   *  this trainer's pay on the session — see trainer-pay.ts. null when the
   *  session has no pay or api-v1 listed no entry for this trainer. */
  pay?: TrainerPay | null;
}

/** One trainer's pay on one session, as api-v1 calculates it (= the trainer report). */
export interface TrainerPay {
  /** api-v1's `to_pay`, 2 dp. 0 = no rate set for the session's rate type;
   *  null = hidden from this caller (a trainer caller sees only their own). */
  amount: number | null;
}

/** Session-level pay on a sessions_find_events row. */
export interface EventPay {
  rate_type_id: number;
  /** Rate type kind: 'per_minute' | 'fixed'. */
  rate_type: string | null;
  /** 0..1 fraction (1 = full rate; cancelled sessions are zeroed by api-v1). */
  payout_percentage: number;
  /** The session's effective duration: its own, else the class's. */
  minutes: number;
  /** null when the session has no main trainer. */
  main_trainer: TrainerPay | null;
}

/** Raw `pay` sub-resource from GET /events?load_pay=1 (`api-v1/class/Trainer_Pay.php`). */
export interface RawEventPay {
  rate_type_id: number;
  rate_type: string | null;
  payout_percentage: number;
  minutes: number;
  main_trainer: { trainer_id: number; to_pay: number | null } | null;
  additional_trainers: Array<{ trainer_id: number; to_pay: number | null }>;
}

/** Curated match shape for classes_find_resource (kind:'place') — see ZMCP-20260523-002. */
export interface PlaceMatch {
  id: number;
  name: string;
  city: string;
  street: string;
  rooms: Array<{ id: number; name: string; capacity: number }>;
}

/** Raw place record from /v1/places. */
export interface RawPlaceRecord {
  id: number;
  name?: string;
  city?: string;
  street?: string | null;
  status?: string;
  rooms?: Array<{
    id: number;
    name?: string;
    capacity?: number;
    status?: string;
  }>;
}

export type PaymentScheduleType =
  | "single_payment"
  | "in_advance"
  | "pay_as_you_go"
  | "by_attendance";

export type PaymentScheduleFrequency =
  | "monthly"
  | "weekly"
  | "biweekly"
  | "quarterly"
  | "annual";

export interface PaymentScheduleTemplateDto {
  id: number;
  name?: string;
  schedule_type?: PaymentScheduleType;
  frequency?: PaymentScheduleFrequency | string;
  value_date?: number;
  discount?: string;
}

// ─── sessions_find_events / sessions_get_attendance / sessions_mark_attendance ─────────────────────────
// Shared types for the attendance tooling pillar (ZMCP-20260527-002, -003, -004).

/** Per-event attendance counters surfaced by sessions_find_events. Derived from
 *  api-v1's materialised `__calc__attendance__*` columns. Sums of
 *  `registrations.slots`, not COUNTs (one registration can book multiple slots). */
export interface AttendanceCounts {
  going: number;
  attended: number;
  noshow: number;
  canceled: number;
  canceled_late: number;
  waitlist: number;
}

/** Curated event row for sessions_find_events output. Trimmed from the full api-v1
 *  /v1/events row + embedded sub-resources for reasoning-ready LLM use. */
export interface EventMatch {
  event_id: number;
  schedule_id: number;
  course_id: number;
  trainer_id: number;
  place_id: number;
  room_id: number;
  date: string;
  duration: number;
  status: string;
  course_name: string;
  trainer_name: string;
  place_name: string;
  event_number: string;
  capacity: number;
  // Remaining places = capacity − going, floored at 0. null when capacity is 0
  // (open/unlimited event), so "which sessions have free spots" is answerable
  // without the caller re-deriving it from capacity and attendance_counts.going.
  free_spots: number | null;
  attendance_counts: AttendanceCounts;
  segments: string[];
  is_substituted: boolean;
  is_replacement: boolean;
  has_public_summary: boolean;
  cancellation_reasoning_public: string | null;
  /** Additional lecturers actually working THIS session (trainers_events). */
  additional_trainers: AdditionalTrainer[];
  /** The parent class's roster of lecturers ELIGIBLE to work it
   *  (trainers_schedules) — not necessarily on this session. Kept as a separate
   *  field because conflating eligibility with assignment is the whole trap. */
  class_additional_trainers: AdditionalTrainer[];
  /** Trainer pay inputs + the main trainer's amount (each additional trainer's
   *  amount rides on its own `pay`). null when the session has no rate type or
   *  the rate table could not be read. Spec ZMCP-20261009-011. */
  pay: EventPay | null;
}

export interface FindEventsScopeHint {
  reason: "caller_is_trainer";
  trainer_id: number;
}

export interface FindEventsResult {
  // JSON-object DTO returned as a tool's structuredContent sidecar; the index
  // signature makes it assignable to the MCP SDK's `Record<string, unknown>`.
  [key: string]: unknown;
  meta: {
    page: number;
    page_size: number;
    total: number;
    scoped_to: FindEventsScopeHint | null;
    warnings?: string[];
  };
  events: EventMatch[];
}

/** Mark-attendance per-row result. */
export type MarkAttendanceRowStatus = "ok" | "error";

export interface MarkAttendanceRow {
  registration_id: number;
  attendance: string;
  status: MarkAttendanceRowStatus;
  error_code?: string;
  error_message?: string;
  /** Deferred action the caller should surface after this write (ZMCP-20260527-002
   *  / agreed handoff -20260527-001, api API-20260529-001). Currently only
   *  `"trial_followup"`: set when an `attended` write on a trial's final session
   *  produced an open `trial_followup` todo. The attendance skill resolves it. */
  pending_action?: "trial_followup";
  /** The `todos` row id backing `pending_action`, for the skill to read/resolve. */
  todo_id?: number;
}

export interface MarkAttendanceResult {
  event_id: number;
  total: number;
  succeeded: number;
  failed: number;
  results: MarkAttendanceRow[];
  /** Current event-level summary state — same shape as sessions_get_attendance's. Surfaced
   *  here so after-mark the LLM can offer sessions_add_summary without
   *  a separate read. */
  summary: EventSummaryState;
}

/** Per-row entrance-voucher state surfaced by sessions_get_attendance.
 *  Non-null only when the attendee's course has registration_type="open". */
export interface AttendanceVoucher {
  unused_entrance_vouchers: number;
  credit_id: number | null;
}

/** Identity block for one party on an attendance row.
 *
 *  Zooza's data model splits each registration into TWO people:
 *  - **attendee** (api-v1 field: `customer`) — the person who actually
 *    shows up. Often a child; may have `user_id = 0` if they aren't a
 *    registered Zooza account holder (typical for children).
 *  - **client** (api-v1 field: `buyer`) — the account holder / payer.
 *    Usually an adult; has a real `user_id`. Contact info (email, phone)
 *    lives here when the attendee is a child.
 *
 *  When the attendee IS the client (adult attending themselves), the two
 *  blocks carry the same data. */
export interface AttendancePerson {
  name: string;
  user_id: number;
  email: string | null;
  phone: string | null;
}

/** The attendee carries no date of birth: attendance never needs it, and the
 *  attendee is often a child (data minimisation; OpenAI plugin review flagged it). */
export type AttendeeIdentity = AttendancePerson;

/** One attendee row in sessions_get_attendance output. */
export interface AttendanceRow {
  registration_id: number;
  /** Pre-formatted one-line display label. When attendee == client, just
   *  the one name (e.g. "Martin Rapavy"). When they differ, the attendee
   *  with the client in parens (e.g. "Jozko Jozko (Martin Rapavy)") so
   *  the LLM can list attendees without needing to compose names itself. */
  display_name: string;
  /** Person who attends (customer in api-v1). Often a child. */
  attendee: AttendeeIdentity;
  /** Account holder / payer (buyer in api-v1). Contact info lives here. */
  client: AttendancePerson;
  status: string;
  is_trial: boolean;
  /** V1: always null. See spec ZMCP-20260527-003 Notes — derivation requires
   *  either an api-v1 schema-level field or per-row lookups; deferred. */
  is_last_trial_session: boolean | null;
  attendance: string | null;
  cancellation_reason: string | null;
  note: string | null;
  replacement: boolean;
  is_free_event: boolean;
  cross_company: boolean;
  /** Statuses THIS caller is permitted to set for THIS attendee. Computed
   *  per row using the rules mirrored from `class/Attendance.php:1358-1367`. */
  allowed_statuses: string[];
  entrance_voucher: AttendanceVoucher | null;
}

export interface AttendanceResult {
  // JSON-object DTO returned as structuredContent; index signature makes it
  // assignable to the MCP SDK's `Record<string, unknown>`.
  [key: string]: unknown;
  event_id: number;
  course: {
    id: number;
    registration_type: string;
    attendance_management: string;
  };
  totals: {
    enrolled: number;
    marked: number;
    trial: number;
  };
  /** Current event-level summary state. Lets the LLM decide whether to
   *  offer sessions_add_summary as a follow-up without a second tool call. */
  summary: EventSummaryState;
  /** Lecturers working this session alongside the main instructor
   *  (trainers_events), with roles. [] = nobody. */
  additional_trainers: AdditionalTrainer[];
  attendees: AttendanceRow[];
}

/** Raw nested person block on an attendance row (customer or buyer). */
export interface RawAttendancePerson {
  id?: number;
  user_id?: number | string;
  first_name?: string;
  last_name?: string;
  person_data?: {
    email?: string | null;
    phone?: string | null;
    date_of_birth?: string | null;
  };
}

/** Raw row from /v1/attendance/view?event_id=… listing. */
export interface RawAttendanceRow {
  registration_id?: number;
  event_id?: number;
  user_id?: number | string;
  full_name?: string;
  email?: string;
  attendance?: string | null;
  cancellation_reason?: string | null;
  note?: string | null;
  status?: string;
  attendance_management?: string;
  replacement?: boolean | number;
  is_free_event?: boolean | number;
  company_id?: number;
  registration_type?: string;
  /** Attendee (the person who shows up; often a child). */
  customer?: RawAttendancePerson;
  /** Account holder / payer (often the parent). */
  buyer?: RawAttendancePerson;
  /** Free-text "full name" extra field — sometimes the attendee name
   *  for legacy data shapes. Used as a fallback when customer is absent. */
  ef_full_name?: string;
  entrance_voucher?: {
    user_id?: number | string;
    unused_entrance_vouchers?: number | string;
    credit_id?: number | string | null;
  };
}

/** Raw event row from /v1/events?filter=filter — the collection path,
 *  which (unlike the bare /v1/events/{id} detail path) embeds the FULL
 *  course object including track_attendance, registration_type, and
 *  other course fields. Both sessions_get_attendance and sessions_mark_attendance
 *  use the collection-with-ids form to fetch a single event so the
 *  embedded course is populated. */
export interface RawEventDetail {
  id?: number;
  course_id?: number;
  course?: {
    id?: number;
    registration_type?: string;
    attendance_management?: string;
    /** 0/false disables attendance tracking — the hard error condition.
     *  Only populated via the collection path; absent on the detail path. */
    track_attendance?: boolean | number | string;
  };
  // Summary state — surfaced for the sessions_add_summary follow-up and
  // for the hint blocks on sessions_get_attendance/sessions_mark_attendance responses.
  summary?: string | null;
  summary_public?: string | null;
  summary_public_locked?: boolean | number | null;
  summary_public_filled_at?: string | null;
  /** Additional lecturers on THIS session; omitted by api-v1 when none. */
  trainers_events?: Array<{ trainer_id?: number; role?: string }>;
}

/** Event-level summary state — surfaced as a hint by sessions_get_attendance
 *  and sessions_mark_attendance so the LLM can offer sessions_add_summary as a
 *  follow-up without a separate read. Also returned by sessions_add_summary
 *  itself as the post-write echo. */
export interface EventSummaryState {
  public_set: boolean;
  public_filled_at: string | null;
  public_locked: boolean;
  internal_set: boolean;
  /** True iff the caller's role allows writing summaries (owner/assistant
   *  per api-v1's edit_course permission). */
  writable_by_caller: boolean;
}

/** Per-field write outcome inside sessions_add_summary's response. */
export type AddSessionSummaryFieldStatus = "ok" | "error" | "skipped";

export interface AddSessionSummaryFieldResult {
  status: AddSessionSummaryFieldStatus;
  error_code?: string;
  error_message?: string;
  reason?: string;
  /** Set on a successful public write — count of attendees whose
   *  Person_Feed will receive the SUMMARY_PUBLIC item. */
  delivered_to_attendees?: number;
}

export interface AddSessionSummaryResult {
  // JSON-object DTO returned as structuredContent; index signature makes it
  // assignable to the MCP SDK's `Record<string, unknown>`.
  [key: string]: unknown;
  event_id: number;
  results: {
    internal_summary: AddSessionSummaryFieldResult;
    public_summary: AddSessionSummaryFieldResult;
  };
  summary_state_after: EventSummaryState;
}

/** classes_add_course's structuredContent (ZMCP-20260805-002). */
export interface AddCourseResult {
  [key: string]: unknown;
  created: true;
  course: {
    id: number;
    name: string;
    registration_type: string;
    programme_kind: string;
    target_audience: string;
    for_children: boolean;
    unit_price: number;
    price: number;
    registration_fee: number;
    public: boolean;
    online_registration: boolean;
  };
  auto_configured: string[];
  warnings: string[];
  next_steps: string;
}

/** Raw event row from api-v1 /v1/events?filter=filter — the modern
 *  collection path. Only fields sessions_find_events consumes are typed; everything
 *  else is intentionally untyped (read-and-discard at projection). */
export interface RawEventRecord {
  id: number;
  company_id?: number;
  course_id?: number;
  schedule_id?: number;
  trainer_id?: number;
  place_id?: number;
  room_id?: number;
  name?: string;
  date?: string;
  duration?: number | string;
  status?: string;
  is_custom_replacement_event?: boolean | number;
  /** The session is charged for. Decides alone whether it enters the class price. */
  billable?: boolean | number;
  substituted?: boolean | number;
  summary_public?: string | null;
  summary_public_locked?: boolean | number;
  cancellation_reasoning_public?: string | null;
  trainer_rate_type_id?: number | string;
  /** 0..1 fraction (api-v1 `events.php:2073-2085` clamps it). */
  trainer_payout_percentage?: number | string;
  /** Present only with `load_pay=1`. null = no rate type, or caller may not see financials. */
  pay?: RawEventPay | null;
  // Materialised display + counter fields
  __calc__event_number?: string | number;
  __calc__event_trainer?: string;
  __calc__event_place?: string;
  __calc__attendance__going?: number | string;
  __calc__attendance__attended?: number | string;
  __calc__attendance__noshow?: number | string;
  __calc__attendance__canceled?: number | string;
  __calc__attendance__canceled_late?: number | string;
  __calc__attendance__waitlist?: number | string;
  __schedule_segments__id?: string;
  __schedule_segments__name?: string;
  // Embedded sub-resources (read for denormalised hints, then discarded)
  course?: {
    id?: number;
    name?: string;
    registration_type?: string;
  };
  schedule?: {
    id?: number;
    capacity?: number | string;
    duration?: number | string;
  };
  segments?: Array<{ id?: number; name?: string }>;
  /** Additional lecturers assigned to THIS session. Always loaded by api-v1
   *  (Collection/Events load_event_trainers is hardcoded on) but OMITTED on
   *  events that have none. */
  trainers_events?: Array<{ trainer_id?: number; role?: string }>;
  /** The parent class's additional-lecturer roster. Always loaded
   *  (load_schedule_trainers), omitted when empty. */
  trainers_schedules?: Array<{ trainer_id?: number; role?: string }>;
}
