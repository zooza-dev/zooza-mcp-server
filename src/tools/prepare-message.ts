import { z } from "zod";
import { withCompany } from "../auth/session-store.js";
import type { ZoozaAuth } from "../auth/types.js";
import { COMPILED_MERGE_VAR_NAMES } from "../merge-vars/compiled-vars.js";
import { ZoozaApiError, zoozaFetch } from "../zooza.js";
import { companyIdSchema } from "./common.js";
import {
  fetchEmailTemplates,
  fetchValidTemplateTypes,
  isReadOnlyTemplate,
  type RawEmailTemplate,
} from "./list-message-templates.js";
import { savePlan, type MessagePlan } from "./message-plan-store.js";

const audienceSchema = z
  .object({
    course_id: z.number().int().positive().optional().describe("Everyone registered in this course/programme."),
    schedule_id: z.number().int().positive().optional().describe("Everyone in this class (schedule)."),
    billing_period_id: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Everyone booked into this billing period (a.k.a. term). ONE id — classes_find_resource kind:'billing_period'. " +
          "Combine with course_id/schedule_id to narrow; several periods = one message each.",
      ),
    registration_id: z
      .union([z.number().int().positive(), z.array(z.number().int().positive()).nonempty()])
      .optional()
      .describe(
        "One booking id or a LIST (e.g. a bookings_find result, to message an ad-hoc cohort like the unpaid roster " +
          "without a saved segment).",
      ),
    user_id: z.number().int().positive().optional().describe("One client (all their registrations)."),
    segment_id: z.number().int().positive().optional().describe("A saved registration segment."),
    whole_company: z
      .boolean()
      .optional()
      .describe(
        "Broadcast to the ENTIRE company, one email per client; no id needed. ONLY for genuinely company-wide sends — " +
          "for a NAMED subset (unpaid roster, waitlist, one class) resolve it with bookings_find and use registration_id. " +
          "ALWAYS confirm scope with the operator first; pair with active_only.",
      ),
    active_only: z
      .boolean()
      .optional()
      .describe(
        "With whole_company only. true (DEFAULT) = clients with an ACTIVE booking. false = EVERYONE incl. " +
          "cancelled/inactive/past (spammy) — only if the operator explicitly asks. Ask which they mean.",
      ),
    labels: z
      .array(z.number().int().positive())
      .optional()
      .describe(
        "Registrations in COURSES labeled with any of these label ids — labels attach at course level, not per person.",
      ),
    exclude: z
      .array(z.number().int().positive())
      .optional()
      .describe("Registration ids to leave out."),
    guests: z
      .boolean()
      .optional()
      .describe("Default false. Also send to guest registrations (added at send time; not in the count estimate)."),
    inactive_only: z
      .boolean()
      .optional()
      .describe(
        "true → ONLY clients marked inactive (former clients). Default already includes them.",
      ),
  })
  .describe("Who receives the message. At least one targeting field is required.");

const contentSchema = z
  .object({
    template_type: z
      .string()
      .optional()
      .describe('Existing email template type from comms_list_templates, e.g. "registration_cancellation".'),
    subject: z.string().optional().describe("Custom email subject; may contain *|MERGE|* tags."),
    body: z.string().optional().describe("Custom email body (HTML or text); may contain *|MERGE|* tags."),
  })
  .describe("EITHER template_type OR subject+body — not both.");

export const prepareMessageInputSchema = {
  company_id: companyIdSchema,
  channel: z
    .enum(["email"])
    .describe("Only 'email' is implemented. WhatsApp is specced and coming — do not promise it yet."),
  audience: audienceSchema,
  content: contentSchema,
  marketing: z
    .boolean()
    .describe(
      "REQUIRED. true = promotional content (consent rules apply; say so to the operator). " +
        "false = operational (schedule changes, payment reminders, session info).",
    ),
  schedule_at: z
    .object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD")
        .describe("Local send date, YYYY-MM-DD."),
      hour: z.number().int().min(0).max(23).describe("Local send hour, 0-23 (24-hour clock)."),
      minute: z.number().int().min(0).max(59).describe("Local send minute, 0-59."),
    })
    .optional()
    .describe("Omit to send immediately on commit."),
  bcc: z.string().optional().describe("Comma-separated BCC addresses."),
};

const inputSchema = z.object(prepareMessageInputSchema);

type AudienceInput = z.infer<typeof audienceSchema>;

const TARGETING_FIELDS = [
  "course_id",
  "schedule_id",
  "billing_period_id",
  "registration_id",
  "user_id",
  "segment_id",
  "labels",
] as const;

/**
 * Chooses the template content for a send. The first row of the type is the
 * effective one (api-v1 orders the default before variants — handoff
 * api-v1-to-zooza-mcp-20261208-001). A Zooza read-only email (`editable:
 * false`) is never message content, and a null/blank subject or body is "no
 * content", never an empty message.
 */
export function pickTemplateContent(
  records: RawEmailTemplate[],
  type: string,
  validTypesHint?: string[],
): { subject: string; body: string } | { error: string } {
  const match = records.find((r) => r.type === type);
  if (!match) {
    const validTypes =
      validTypesHint ?? [...new Set(records.filter((r) => !isReadOnlyTemplate(r)).map((r) => r.type))];
    return {
      error: `No email template of type '${type}'. Valid types for this company: ${validTypes.join(", ")}.`,
    };
  }
  if (isReadOnlyTemplate(match)) {
    return {
      error:
        `The '${type}' email is a Zooza system email (read-only) and cannot be used as message content. ` +
        "Pick another template from comms_list_templates, or compose a custom subject+body.",
    };
  }
  const subject = match.subject ?? "";
  const body = match.body ?? "";
  if (!subject.trim() || !body.trim()) {
    return {
      error:
        `The '${type}' template has no ${!subject.trim() ? "subject" : "body"}, so there is nothing to send. ` +
        "Pick another template from comms_list_templates, or compose a custom subject+body.",
    };
  }
  return { subject, body };
}

export function hasTargeting(audience: AudienceInput): boolean {
  // whole_company is a valid audience on its own (no id needed). Only `true`
  // counts — `false` must not satisfy the guard.
  if (audience.whole_company === true) return true;
  return TARGETING_FIELDS.some((f) => {
    const v = audience[f];
    return Array.isArray(v) ? v.length > 0 : v !== undefined;
  });
}

/**
 * Maps the tool's audience input to the query params shared by the count
 * estimate (GET /registrations?advanced_search) and the real send
 * (POST /message_jobs `params`) — both run api-v1's build_advanced_query.
 */
export function buildAudienceParams(audience: AudienceInput): Record<string, string | number> {
  const params: Record<string, string | number> = {};
  if (audience.course_id !== undefined) params.course_id = audience.course_id;
  if (audience.schedule_id !== undefined) params.schedule_id = audience.schedule_id;
  // ONE scalar only: api-v1 takes `r.billing_period_id = :id` (common.php:8794-8797); a `|` list is silently
  // dropped and matches the whole company, so the schema forbids arrays.
  if (audience.billing_period_id !== undefined) params.billing_period_id = audience.billing_period_id;
  if (audience.registration_id !== undefined) {
    // api-v1 build_advanced_query explodes a `|`-joined registration_id into
    // `r.id IN (...)` (common.php:7205-7218) — same pattern as `exclude`. A single
    // number passes through as scalar equality. So one field covers both cases.
    params.registration_id = Array.isArray(audience.registration_id)
      ? audience.registration_id.join("|")
      : audience.registration_id;
  }
  if (audience.user_id !== undefined) params.user_id = audience.user_id;
  if (audience.segment_id !== undefined) params.segment_id = audience.segment_id;
  if (audience.labels?.length) params.labels = audience.labels.join("|");
  if (audience.exclude?.length) params.exclude = audience.exclude.join("|");
  // inactive_customers=1 RESTRICTS to role "inactive_customer" (common.php:9008-9016);
  // absent, inactive customers are already included. Issue #33.
  if (audience.inactive_only) params.inactive_customers = 1;
  // Whole-company broadcast: no id filter (api-v1's build_advanced_query returns
  // all company registrations), deduped to one row per client. active_only
  // (the default) narrows to registered bookings via status — mirrors the app's
  // two broadcast options ("all clients" vs "all with an active booking").
  if (audience.whole_company) {
    params.distinct = 1;
    if (audience.active_only !== false) params.status = "registered";
  }
  return params;
}

const TAG_RE = /\*\|([A-Z0-9_]+)\|\*/g;

export function extractMergeTags(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(TAG_RE)) names.add(m[1]);
  return [...names];
}

/** Names valid per the compiled api-v1 Merge_Vars list. */
const VALID_TAG_NAMES = new Set<string>(COMPILED_MERGE_VAR_NAMES);

/**
 * Naive closest-match: a valid name that contains the unknown one or vice
 * versa (CLIENT_FIRST_NAME → FIRST_NAME). Good enough for a hint; the full
 * catalogue is one comms_list_merge_vars call away.
 */
export function suggestTag(unknown: string): string | undefined {
  for (const valid of VALID_TAG_NAMES) {
    if (unknown.includes(valid) || valid.includes(unknown)) return valid;
  }
  return undefined;
}

export function findUnknownTags(names: string[]): Array<{ tag: string; suggestion?: string }> {
  return names
    .filter((n) => !VALID_TAG_NAMES.has(n))
    .map((n) => {
      const suggestion = suggestTag(n);
      return suggestion ? { tag: `*|${n}|*`, suggestion: `*|${suggestion}|*` } : { tag: `*|${n}|*` };
    });
}

/** Envelope returned by GET /registrations?advanced_search (common.php:6191-6197). */
interface AdvancedSearchEnvelope {
  total?: number;
  total_capped?: boolean;
  results?: Array<{
    full_name?: string;
    first_name?: string;
    last_name?: string;
    email?: string;
  }>;
}

export async function runPrepareMessage(
  rawInput: unknown,
  auth: ZoozaAuth,
): Promise<{
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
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

  if (!hasTargeting(input.audience)) {
    return errorResult(
      "audience must contain at least one of: course_id, schedule_id, billing_period_id, registration_id, user_id, segment_id, labels, " +
        "or whole_company:true for a company-wide broadcast. Ask the operator who the message is for — a whole " +
        "programme, one class, a single client, or everyone — then resolve the id: classes_find_courses → course_id, " +
        "classes_find_classes → schedule_id, sessions_find_events → event_id.",
    );
  }

  const hasTemplate = input.content.template_type !== undefined;
  const hasCustom = input.content.subject !== undefined || input.content.body !== undefined;
  if (hasTemplate === hasCustom || (hasCustom && (!input.content.subject || !input.content.body))) {
    return errorResult(
      "content must be EITHER template_type OR subject+body (both fields), not both modes or neither. " +
        "Use comms_list_templates to offer existing templates, or compose a custom subject+body.",
    );
  }

  const companyAuth = withCompany(auth, input.company_id!);

  try {
    // Resolve content.
    let subject: string;
    let body: string;
    let contentSource: "template" | "custom";
    if (hasTemplate) {
      const type = input.content.template_type!;
      // `type` filters server-side; the hint is fetched only when the type is unknown.
      const records = await fetchEmailTemplates(companyAuth, undefined, { type });
      const hint = records.some((r) => r.type === type)
        ? undefined
        : await fetchValidTemplateTypes(companyAuth, { sendableOnly: true });
      const picked = pickTemplateContent(records, type, hint);
      if ("error" in picked) return errorResult(picked.error);
      subject = picked.subject;
      body = picked.body;
      contentSource = "template";
    } else {
      subject = input.content.subject!;
      body = input.content.body!;
      contentSource = "custom";
    }

    // Resolve audience count + sample. Same build_advanced_query resolver the
    // real send uses; email_rejected=0 excludes unsubscribed clients like the
    // send will. Remaining estimate gaps: per-email dedup and guest fan-out.
    const audienceParams = buildAudienceParams(input.audience);
    const envelope = await zoozaFetch<AdvancedSearchEnvelope>(
      "/registrations",
      {
        query: {
          advanced_search: 1,
          count: "exact",
          page: 0,
          page_size: 5,
          email_rejected: 0,
          ...audienceParams,
        },
      },
      companyAuth,
    );
    const recipientCount = envelope?.total ?? 0;
    const sample = (envelope?.results ?? []).slice(0, 5).map((r) => ({
      name: r.full_name || [r.first_name, r.last_name].filter(Boolean).join(" ") || "(no name)",
      email: r.email ?? "(no email)",
    }));

    // Validate merge tags.
    const tagsUsed = extractMergeTags(`${subject}\n${body}`);
    const unknownTags = findUnknownTags(tagsUsed);

    const warnings: string[] = [];
    if (recipientCount === 0) {
      warnings.push(
        "No recipients match these filters. Common causes: wrong course/schedule id, all matching clients " +
          "unsubscribed, or inactive_only:true narrowed it to former clients only. " +
          "Refine the audience — this plan cannot be committed with 0 recipients.",
      );
    }
    for (const u of unknownTags) {
      warnings.push(
        `Unknown merge tag will render as literal text: ${u.tag}.` +
          (u.suggestion ? ` Did you mean ${u.suggestion}?` : " Check comms_list_merge_vars for valid tags."),
      );
    }
    if (input.audience.guests) {
      warnings.push(
        "Guest recipients are added at send time and are NOT included in the estimated count.",
      );
    }
    if (input.audience.whole_company) {
      warnings.push(
        input.audience.active_only === false
          ? `WHOLE-COMPANY broadcast, ALL clients — this includes people with cancelled/inactive/past bookings ` +
              `(${recipientCount} recipients). Confirm the operator really wants everyone, not just active bookings, before sending.`
          : `WHOLE-COMPANY broadcast, active bookings only (${recipientCount} recipients). Clients with only ` +
              `cancelled/inactive bookings are excluded. If the operator wanted literally everyone, set active_only:false.`,
      );
    }

    const plan: MessagePlan = {
      company_id: input.company_id!,
      channel: "email",
      audience_params: audienceParams,
      audience_echo: input.audience,
      subject,
      body,
      template_type: input.content.template_type,
      marketing: input.marketing,
      guests: input.audience.guests ?? false,
      bcc: input.bcc,
      schedule_at: input.schedule_at,
      recipient_count: recipientCount,
    };
    const { token, expires_in_seconds } = savePlan(plan);

    const result = {
      token,
      expires_in_seconds,
      audience: {
        recipient_count: recipientCount,
        recipient_count_is_estimate: true,
        estimate_note:
          "Count comes from the same audience resolver the send uses (unsubscribed clients already excluded). " +
          "The final send additionally de-duplicates by email address" +
          (input.audience.guests ? " and adds guest registrations" : "") +
          ", so the sent total can differ slightly.",
        sample,
        filters_applied: input.audience,
      },
      content: {
        source: contentSource,
        ...(input.content.template_type ? { template_type: input.content.template_type } : {}),
        subject,
        body_preview: body.length > 500 ? `${body.slice(0, 500)}…` : body,
        merge_tags_used: tagsUsed.map((n) => `*|${n}|*`),
        unknown_merge_tags: unknownTags.map((u) => u.tag),
      },
      classification: input.marketing ? "marketing" : "operational",
      scheduled_for: input.schedule_at ?? null,
      warnings,
      next_step:
        "Show this plan to the operator (count, sample, subject, body gist, classification). Only after their " +
        "explicit confirmation, call comms_send_message again with `token` and `confirmed: true` — and nothing " +
        "else. To change anything instead, call comms_send_message again WITHOUT a token.",
    };
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
    };
  } catch (error) {
    if (error instanceof ZoozaApiError) {
      return errorResult(
        `Could not prepare the message (api-v1 ${error.status}: ${error.humanMessage}). Nothing was sent.`,
      );
    }
    return errorResult(error instanceof Error ? error.message : String(error));
  }
}

function errorResult(text: string) {
  return { isError: true, content: [{ type: "text" as const, text }] };
}
