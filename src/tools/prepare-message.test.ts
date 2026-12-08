import { describe, expect, it } from "vitest";
import type { ZoozaAuth } from "../auth/types.js";
import {
  fetchEmailTemplates,
  fetchValidTemplateTypes,
  projectTemplates,
  type RawEmailTemplate,
} from "./list-message-templates.js";
import {
  buildAudienceParams,
  pickTemplateContent,
  extractMergeTags,
  findUnknownTags,
  hasTargeting,
  prepareMessageInputSchema,
} from "./prepare-message.js";

describe("hasTargeting", () => {
  it("accepts any single targeting field", () => {
    expect(hasTargeting({ course_id: 1 })).toBe(true);
    expect(hasTargeting({ labels: [3] })).toBe(true);
  });

  it("rejects empty audiences and modifier-only audiences", () => {
    expect(hasTargeting({})).toBe(false);
    expect(hasTargeting({ guests: true, inactive_only: true })).toBe(false);
    expect(hasTargeting({ labels: [] })).toBe(false);
    expect(hasTargeting({ exclude: [5] })).toBe(false);
  });

  it("treats whole_company:true as targeting but not whole_company:false", () => {
    expect(hasTargeting({ whole_company: true })).toBe(true);
    expect(hasTargeting({ whole_company: false })).toBe(false);
    // active_only alone is a modifier, never a target on its own
    expect(hasTargeting({ active_only: false })).toBe(false);
  });
});

describe("buildAudienceParams", () => {
  it("maps ids straight through and pipe-joins arrays", () => {
    expect(
      buildAudienceParams({
        course_id: 211,
        labels: [1, 2],
        exclude: [9, 10],
        inactive_only: true,
        guests: true, // not a query param — handled via message_jobs params at commit
      }),
    ).toEqual({
      course_id: 211,
      labels: "1|2",
      exclude: "9|10",
      inactive_customers: 1,
    });
  });

  it("omits absent fields entirely", () => {
    expect(buildAudienceParams({ schedule_id: 482 })).toEqual({ schedule_id: 482 });
  });

  it("pipe-joins a registration_id list, passes a single id through as scalar", () => {
    expect(buildAudienceParams({ registration_id: [51127, 51125] })).toEqual({
      registration_id: "51127|51125",
    });
    expect(buildAudienceParams({ registration_id: 51127 })).toEqual({ registration_id: 51127 });
  });

  it("maps whole_company to a no-id broadcast: distinct always, status only when active", () => {
    // default (active_only omitted) → active bookings only
    expect(buildAudienceParams({ whole_company: true })).toEqual({
      distinct: 1,
      status: "registered",
    });
    // active_only:true → same, explicit
    expect(buildAudienceParams({ whole_company: true, active_only: true })).toEqual({
      distinct: 1,
      status: "registered",
    });
    // active_only:false → literally everyone, no status filter
    expect(buildAudienceParams({ whole_company: true, active_only: false })).toEqual({
      distinct: 1,
    });
  });
});

describe("merge tag validation", () => {
  it("extracts unique tag names from subject+body text", () => {
    expect(
      extractMergeTags("Hi *|FIRST_NAME|*, course *|COURSE_NAME|* — bye *|FIRST_NAME|*"),
    ).toEqual(["FIRST_NAME", "COURSE_NAME"]);
  });

  it("flags unknown tags and suggests the contained valid name", () => {
    const unknown = findUnknownTags(["CLIENT_FIRST_NAME", "FIRST_NAME"]);
    expect(unknown).toEqual([
      { tag: "*|CLIENT_FIRST_NAME|*", suggestion: "*|FIRST_NAME|*" },
    ]);
  });

  it("flags unknown tags without suggestion when nothing matches", () => {
    const unknown = findUnknownTags(["TOTALLY_BOGUS_XYZ"]);
    expect(unknown).toEqual([{ tag: "*|TOTALLY_BOGUS_XYZ|*" }]);
  });
});

describe("projectTemplates", () => {
  const RECORDS: RawEmailTemplate[] = [
    {
      id: 1,
      company_id: 7,
      type: "registration_cancellation",
      name: null,
      hour: null,
      subject: "Cancelled",
      body: "<p>cancelled</p>",
      classification: "system_default",
    },
    {
      id: 55,
      company_id: 7,
      type: "retention_notification",
      name: "Our retention mail",
      hour: null,
      subject: "Stay with us",
      body: "<p>custom</p>",
      classification: "customised_default",
    },
    {
      id: 56,
      company_id: 7,
      type: "retention_notification",
      name: "Spring offer",
      hour: null,
      subject: "Spring",
      body: "<p>variant</p>",
      classification: "variant",
    },
  ];

  it("strips body unless asked and never leaks id/company_id", () => {
    const { templates } = projectTemplates(RECORDS, {});
    expect(templates[0]).toEqual({
      type: "registration_cancellation",
      name: null,
      subject: "Cancelled",
      classification: "system_default",
      hour: null,
    });
    expect(templates[0]).not.toHaveProperty("id");
    expect(templates[0]).not.toHaveProperty("body");
  });

  it("filters by source and includes body on request", () => {
    const { templates } = projectTemplates(RECORDS, { source: "customized", includeBody: true });
    expect(templates).toHaveLength(1);
    expect(templates[0].type).toBe("retention_notification");
    expect(templates[0].body).toBe("<p>custom</p>");
  });

  it("maps source to classification: default, customized and variant are separate groups", () => {
    const types = (source: "default" | "customized" | "variant") =>
      projectTemplates(RECORDS, { source }).templates.map((t) => t.name ?? t.type);
    expect(types("default")).toEqual(["registration_cancellation"]);
    expect(types("customized")).toEqual(["Our retention mail"]);
    expect(types("variant")).toEqual(["Spring offer"]);
    expect(projectTemplates(RECORDS, { source: "all" }).templates).toHaveLength(3);
  });

  it("derives valid types from the live records (never hardcoded)", () => {
    const { validTypes } = projectTemplates(RECORDS, { type: "nope" });
    expect(validTypes).toEqual(["registration_cancellation", "retention_notification"]);
  });
});

describe("audience.billing_period_id", () => {
  it("maps to a scalar param", () => {
    expect(buildAudienceParams({ billing_period_id: 371 })).toEqual({ billing_period_id: 371 });
  });
  it("counts as targeting", () => {
    expect(hasTargeting({ billing_period_id: 1 })).toBe(true);
  });
  it("rejects arrays and strings", () => {
    const s = prepareMessageInputSchema.audience;
    expect(s.safeParse({ billing_period_id: [371, 433] }).success).toBe(false);
    expect(s.safeParse({ billing_period_id: "371|433" }).success).toBe(false);
    expect(s.safeParse({ billing_period_id: 371 }).success).toBe(true);
  });
});

function tpl(over: Partial<RawEmailTemplate>): RawEmailTemplate {
  return {
    id: 0,
    company_id: 7,
    type: "registration_cancellation",
    name: null,
    hour: null,
    subject: "Cancelled",
    body: "<p>cancelled</p>",
    classification: "system_default",
    ...over,
  };
}

describe("fetchEmailTemplates (handoff api-v1-to-zooza-mcp-20261208-001)", () => {
  const auth = {} as ZoozaAuth;
  const fetcherFor = (pages: unknown[]) => {
    const calls: Array<Record<string, unknown> | undefined> = [];
    const fetcher = async <T>(_p: string, init: { query?: Record<string, unknown> }) => {
      calls.push(init.query);
      return pages[calls.length - 1] as T;
    };
    return { fetcher, calls };
  };

  it("accepts today's bare array in one call", async () => {
    const { fetcher, calls } = fetcherFor([[tpl({}), tpl({ type: "b" })]]);
    expect(await fetchEmailTemplates(auth, fetcher)).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });

  it("reads rows from the envelope's data", async () => {
    const { fetcher } = fetcherFor([{ total: 1, page: 0, page_size: 500, settings: {}, data: [tpl({})] }]);
    const rows = await fetchEmailTemplates(auth, fetcher);
    expect(rows.map((r) => r.type)).toEqual(["registration_cancellation"]);
  });

  it("follows pages until rows reach total", async () => {
    const { fetcher, calls } = fetcherFor([
      { total: 3, page: 0, data: [tpl({ type: "a" }), tpl({ type: "b" })] },
      { total: 3, page: 1, data: [tpl({ type: "c" })] },
    ]);
    const rows = await fetchEmailTemplates(auth, fetcher);
    expect(rows.map((r) => r.type)).toEqual(["a", "b", "c"]);
    expect(calls.map((q) => q?.page)).toEqual([0, 1]);
  });

  it("stops on an empty page rather than looping on a short total", async () => {
    const { fetcher, calls } = fetcherFor([{ total: 9, data: [tpl({})] }, { total: 9, data: [] }]);
    expect(await fetchEmailTemplates(auth, fetcher)).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });

  it("passes type and classification filters on every page", async () => {
    const { fetcher, calls } = fetcherFor([
      { total: 2, data: [tpl({})] },
      { total: 2, data: [tpl({ classification: "variant" })] },
    ]);
    await fetchEmailTemplates(auth, fetcher, { type: "registration_cancellation" });
    expect(calls).toEqual([
      { type: "registration_cancellation", page: 0, page_size: 500 },
      { type: "registration_cancellation", page: 1, page_size: 500 },
    ]);
  });

  it("valid types come from one default row per type; sendableOnly drops read-only emails", async () => {
    const rows = { total: 2, data: [tpl({ type: "login", editable: false }), tpl({ type: "lead_done" })] };
    const all = fetcherFor([rows]);
    expect(await fetchValidTemplateTypes(auth, {}, all.fetcher)).toEqual(["login", "lead_done"]);
    expect(all.calls[0]?.classification).toBe("system_default|customised_default");
    const sendable = fetcherFor([rows]);
    expect(await fetchValidTemplateTypes(auth, { sendableOnly: true }, sendable.fetcher)).toEqual(["lead_done"]);
  });

  it("returns an empty list for an empty or odd response", async () => {
    expect(await fetchEmailTemplates(auth, fetcherFor([null]).fetcher)).toEqual([]);
    expect(await fetchEmailTemplates(auth, fetcherFor([{ total: 0, data: [] }]).fetcher)).toEqual([]);
  });
});

describe("pickTemplateContent", () => {
  it("returns the first row of the type", () => {
    const records = [tpl({ subject: "Default" }), tpl({ subject: "Variant", name: "v" })];
    expect(pickTemplateContent(records, "registration_cancellation")).toEqual({
      subject: "Default",
      body: "<p>cancelled</p>",
    });
  });

  it("refuses a read-only Zooza email and keeps it out of the valid-types hint", () => {
    const records = [tpl({ type: "login_link", editable: false, locked_by: "system" }), tpl({})];
    const ro = pickTemplateContent(records, "login_link");
    expect(ro).toHaveProperty("error");
    expect((ro as { error: string }).error).toMatch(/read-only/);
    const missing = pickTemplateContent(records, "nope") as { error: string };
    expect(missing.error).toContain("registration_cancellation");
    expect(missing.error).not.toContain("login_link");
  });

  it("uses the server-built hint when the type is unknown", () => {
    const r = pickTemplateContent([], "nope", ["lead_done", "waitlist_done"]) as { error: string };
    expect(r.error).toContain("Valid types for this company: lead_done, waitlist_done.");
  });

  it("treats a null or blank subject/body as no content", () => {
    expect(pickTemplateContent([tpl({ type: "user_template", subject: null, body: null })], "user_template")).toHaveProperty("error");
    expect(pickTemplateContent([tpl({ body: "  " })], "registration_cancellation")).toHaveProperty("error");
  });

  it("treats an absent editable flag as editable (today's API)", () => {
    expect(pickTemplateContent([tpl({})], "registration_cancellation")).not.toHaveProperty("error");
  });
});

describe("projectTemplates read-only marker", () => {
  it("marks editable:false rows and leaves others unmarked", () => {
    const { templates } = projectTemplates([tpl({ editable: false }), tpl({ type: "b" })], {});
    expect(templates[0].read_only).toBe(true);
    expect(templates[1]).not.toHaveProperty("read_only");
  });
});
