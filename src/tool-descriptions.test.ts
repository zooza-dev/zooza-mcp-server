import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { CORE_TOOL_NAMES } from "./tool-manifest.js";

// Auto-discover every tool input schema: eagerly import all tool modules and
// collect their `*InputSchema` exports. This means a NEW tool is covered by the
// guard the moment its file lands — nothing to register, nothing to drift.
const modules = (
  import.meta as unknown as {
    glob: (
      pattern: string[],
      opts: { eager: boolean },
    ) => Record<string, Record<string, unknown>>;
  }
).glob(["./tools/*.ts", "!./tools/*.test.ts"], { eager: true });

/** Raw shape = the plain object passed to server.registerTool as inputSchema. */
type RawShape = Record<string, z.ZodTypeAny>;

const SCHEMAS: Record<string, RawShape> = {};
for (const [path, mod] of Object.entries(modules)) {
  if (path.endsWith(".test.ts")) continue;
  const file = path.replace("./tools/", "").replace(/\.ts$/, "");
  for (const [name, value] of Object.entries(mod)) {
    if (!name.endsWith("InputSchema") || !value || typeof value !== "object") continue;
    SCHEMAS[`${file}:${name}`] = value as RawShape;
  }
}

// Zod def wrappers we peel off to find both the description (which may sit on any
// wrapper level, e.g. `.optional().describe()` vs `.describe().optional()`) and
// the core type we descend into.
type Def = { typeName?: string; description?: string; [k: string]: unknown };
function def(schema: z.ZodTypeAny): Def {
  return (schema as unknown as { _def: Def })._def;
}

/** Peel Optional/Nullable/Default/Readonly/Effects/Branded, recording whether a
 *  description was found anywhere in the chain; return the innermost core type. */
function unwrap(schema: z.ZodTypeAny): { described: boolean; core: z.ZodTypeAny } {
  let s = schema;
  let described = false;
  for (;;) {
    const d = def(s);
    if (d.description) described = true;
    switch (d.typeName) {
      case "ZodOptional":
      case "ZodNullable":
      case "ZodReadonly":
      case "ZodDefault":
        s = d.innerType as z.ZodTypeAny;
        break;
      case "ZodEffects":
        s = d.schema as z.ZodTypeAny;
        break;
      case "ZodBranded":
        s = d.type as z.ZodTypeAny;
        break;
      default:
        return { described, core: s };
    }
  }
}

/** A named field must carry a description; a literal (discriminator) is exempt —
 *  its value IS its meaning. After checking the field, descend into any nested
 *  named fields (object keys, array element fields, union branch fields). */
function checkField(schema: z.ZodTypeAny, path: string, missing: string[]): void {
  const { described, core } = unwrap(schema);
  if (!described && def(core).typeName !== "ZodLiteral") missing.push(path);
  descend(core, path, missing);
}

/** Reach the NEXT level of named fields through anonymous containers (array
 *  elements, union branches) without requiring the container itself described. */
function descend(core: z.ZodTypeAny, path: string, missing: string[]): void {
  const d = def(core);
  switch (d.typeName) {
    case "ZodObject": {
      const shape = (d.shape as () => RawShape)();
      for (const [k, child] of Object.entries(shape)) {
        checkField(child, `${path}.${k}`, missing);
      }
      break;
    }
    case "ZodArray":
      descend(unwrap(d.type as z.ZodTypeAny).core, `${path}[]`, missing);
      break;
    case "ZodDiscriminatedUnion":
    case "ZodUnion": {
      const options = d.options as z.ZodTypeAny[];
      options.forEach((opt) => descend(unwrap(opt).core, path, missing));
      break;
    }
    default:
      break;
  }
}

function undescribedFields(name: string, shape: RawShape): string[] {
  const missing: string[] = [];
  for (const [k, schema] of Object.entries(shape)) {
    // Defensive: a raw shape's values are Zod types; skip anything that isn't.
    if (!schema || typeof (schema as { _def?: unknown })._def === "undefined") continue;
    checkField(schema, `${name}.${k}`, missing);
  }
  return missing;
}

describe("tool input schemas — every parameter is described", () => {
  // A parameter with no .describe() forces the LLM to guess its meaning from the
  // field name. Zooza's model is complex and atypical, so that guess is often
  // wrong (a bare `registrations_cap` was misread as make-up capacity and
  // mis-set on 23 live classes — ZMCP-20260722-001). This test makes an
  // undescribed parameter a build failure, at every nesting level.
  it("discovers the tool schemas (sanity: glob resolved)", () => {
    expect(Object.keys(SCHEMAS).length).toBeGreaterThan(20);
  });

  for (const [name, shape] of Object.entries(SCHEMAS)) {
    it(`${name}: no undescribed fields`, () => {
      expect(undescribedFields(name, shape)).toEqual([]);
    });
  }
});

// ─── Schema size budget ───────────────────────────────────────────────────────
//
// The guard above makes a description MANDATORY. On its own that is a one-way
// ratchet: every new field must be described, nothing ever forces an old one to
// be trimmed. Input schemas are serialised into the system prompt of EVERY
// client conversation, used or not — so unchecked growth is a bill every
// operator pays on every message, including the ones on a EUR 20 plan.
//
// Measured 2026-08-26: describing 127 previously-undescribed parameters
// (ZMCP-20260722-001) grew the serialised schema surface from 49 020 to 63 784
// chars — +30 % in one commit.
//
// So the budget sits in the same file as the requirement: add a description,
// and if the tool is at its ceiling, shorten something else. Raising a ceiling
// is allowed — but it is a deliberate edit with a reason, not a silent drift.

const indexSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "index.ts"), "utf8");

/** Serialised size of one tool's input schema — what actually ships on the wire. */
function schemaChars(shape: RawShape): number {
  return JSON.stringify(zodToJsonSchema(z.object(shape))).length;
}

describe("input schemas are self-contained", () => {
  // A zod schema instance reused across fields serialises as {"$ref": "#/properties/x"}
  // for every field after the first. Such a field has no `type` of its own, and
  // Claude's connector directory flags it ("Add a type to these parameters",
  // sessions_find_events 2026-12-29). Build a fresh schema per field instead.
  it("no tool input schema uses $ref", () => {
    const withRef = Object.entries(SCHEMAS)
      .filter(([, shape]) => JSON.stringify(zodToJsonSchema(z.object(shape))).includes('"$ref"'))
      .map(([key]) => key);
    expect(withRef).toEqual([]);
  });
});

/** Ceiling for a tool that has no entry in OVER_BUDGET. */
const PER_TOOL_SCHEMA_MAX = 4_500;

/** Ceiling for the whole registered surface. Headroom over today's 70 819 is
 *  deliberately thin: a new tool should have to earn its place. Raised 66 000 → 71 000
 *  on 2026-08-26 for the trial-inquiry tool wave (+5 tools: bookings_add_lead, labels_mark,
 *  comms_find_replies, todos_add, todos_mark — feature-trial-inquiry-tools; ZMCP-20260805
 *  token-audit baseline updated). */
// Raised 71 000 → 72 300 on 2026-08-27: sessions_update add-mode + classes_find_classes
// with_sessions/sort/sessions_count (ZMCP-20260827-003/004).
// Raised 72 300 → 77 000 on 2026-09-08 for trainers_add_helpers (ZMCP-20260908-001), the
// first tool in the `trainers_` bucket. It costs ~4 400 chars: two nested object arrays
// (assignments + deactivate) whose fields each need their own description. It earns the
// space by collapsing a class-and-session fan-out — N classes x M sessions, previously
// ~20 dual-phase calls through classes_update/sessions_update — into one previewed action.
// The read-path half of the same wave (ZMCP-20260908-002) added no schema fields.
// Raised 77 000 → 79 400 on 2026-09-16 for bookings_copy_booking (ZMCP-20260901-001),
// measured at 2 559 chars after trimming 502 chars of field descriptions that merely
// restated the tool description. Registered surface now measures 79 324 across 35 tools.
// Of this tool's 2 559, 1 359 is dual-phase boilerplate every such tool pays
// (company_id 504, confirmed 462, token 393); ~1 200 is its own.
// Raised 79 400 → 82 500 on 2026-09-21 for sessions_cancel (ZMCP-20260921-001), measured
// at 3 165 chars after trimming 659 chars of field descriptions that restated the tool
// description. Registered surface now measures 82 489 across 37 tools. Of this tool's
// 3 165, 1 359 is dual-phase boilerplate every such tool pays (company_id 504,
// confirmed 462, token 393); ~1 800 is its own — five alternative scopes each need their
// own field, which is the price of the one-entity-per-call guard being expressible in
// the schema rather than only in prose.
// Raised 82 500 → 83 500 on 2026-10-09 for the call_tool dispatcher (ZMCP-20261009-001):
// get_tool_schema 205 + call_tool 368 = 573 chars, measured at 83 414 across 39 tools.
// Since that change not every tool is LISTED: dispatcher-only tools reach the client
// only when get_tool_schema returns them, so this ceiling now guards total catalogue
// bloat, and CORE_SCHEMA_MAX below guards what every conversation actually loads.
// Raised 83 500 → 85 500 on 2026-10-09 for comms_find_messages (issue #21, ~1 300
// chars, dispatch-only so CORE_SCHEMA_MAX is untouched) plus bookings_find's
// place_id / include_extra_fields (~180 net after trims).
// Raised 85 500 → 87 000 on 2026-10-09 for payments_send_invoice (issue #22, ~1 740
// chars incl. the dual-phase token/confirmed fields; dispatch-only).
// Raised 87 000 → 88 000 on 2026-10-09 for payments_find_orders (issue #17, ~1 000
// chars: ten filter fields, company_id 504 of it; dispatch-only). Measured 87 404.
// Raised 88 000 → 90 000 on 2026-10-09 for classes_add_share_link + classes_list_share_links
// (issue #18, ~2 280 chars together: 1 863 of it is company_id x2 + dual-phase token/confirmed
// boilerplate; dispatch-only). Measured 89 685.
// Raised 90 000 → 91 500 on 2026-11-21 for classes_add_billing_period (ZMCP-20261121-001,
// dispatch-only; company_id is ~500 of it). Measured 91 149 with it.
// Raised 91 500 → 92 000 on 2026-11-21 for bookings_copy_booking's `blocks` input
// (ZMCP-20261121-002 phase 2, +241 chars). Phase 1 of the same spec had already absorbed
// its own three fields by trimming the payments/status/target_event_id descriptions;
// `blocks` is one array field whose description is the spec's wording, and there was
// nothing left in the tool to trim without cutting what it teaches. Measured 91 739.
// Raised 92 000 → 93 000 on 2026-11-22 for classes_show_copy_progress (ZMCP-20261122-002,
// dispatch-only, ~1 180 chars, company_id ~500 of it). Measured 92 922.
// Raised 93 000 → 97 100 on 2026-11-22 for classes_copy_class (ZMCP-20261122-001,
// dispatch-only, so CORE_SCHEMA_MAX is untouched), measured at 4 117 chars — inside
// PER_TOOL_SCHEMA_MAX. 1 359 of it is company_id + dual-phase token/confirmed; the
// per-class `classes[]` object is 1 675 (twelve overrides, each the spec's one-line
// meaning) and holiday_decisions 771. registration_fee and exclude_registration_ids were
// already left out of v1 to stay in budget. Measured 97 039.
// Raised 97 100 → 97 500 on 2026-12-29: sessions_find_events' four id filters now carry
// their own union type instead of a `$ref` to course_id (Claude's connector directory
// flags `$ref` fields as untyped). Same accepted input, +367 chars. Measured 97 479.
const TOTAL_SCHEMA_MAX = 97_500;

/** Ceiling for the tools LISTED by default (CORE_TOOL_NAMES) — the input schemas every
 *  client loads each conversation. Set 2026-10-09 at 41 295 measured (17 core tools
 *  with an exported schema; get_skill's inline schema is skipped, as above). Promoting
 *  a tool into core must fit here — demote or trim something first. */
// Raised 41 500 → 41 800 on 2026-11-21: bookings_copy_booking is core, so its `blocks`
// input (+241, see TOTAL_SCHEMA_MAX above) lands here too. Measured 41 636.
// Raised 41 800 → 42 200 on 2026-12-29: the same +367 (sessions_find_events is core).
// Measured 42 167.
const CORE_SCHEMA_MAX = 42_200;

/**
 * Tools already over PER_TOOL_SCHEMA_MAX when the budget landed. Each is held
 * at its measured size, so it can only SHRINK — never grow. Delete the entry
 * once the tool fits the normal ceiling. Trimming these is ZMCP-20260824-003.
 */
const OVER_BUDGET: Record<string, number> = {
  classes_update: 6_842,
  comms_send_message: 5_363,
  classes_commit_class: 5_111,
};

/** tool name → the `*InputSchema` export it registers with. Tools declaring an
 *  inline schema object (get_skill) carry no export to look up and are skipped;
 *  the registered-count assertion below keeps that from hiding a real gap. */
function registeredSchemaExports(): Array<[string, string]> {
  const re = /registerTool\(\s*"([a-z0-9_]+)",[\s\S]{0,600}?inputSchema:\s*([A-Za-z0-9_]+)\s*,/g;
  const found: Array<[string, string]> = [];
  for (let m = re.exec(indexSrc); m; m = re.exec(indexSrc)) found.push([m[1], m[2]]);
  return found;
}

/** Registered tools, resolved to the shape actually serialised for the client. */
const REGISTERED: Array<[string, RawShape]> = registeredSchemaExports().flatMap(
  ([tool, exportName]) => {
    for (const shape of Object.entries(SCHEMAS)) {
      if (shape[0].endsWith(`:${exportName}`)) return [[tool, shape[1]] as [string, RawShape]];
    }
    return [];
  },
);

describe("tool input schemas — size budget", () => {
  it("resolves the registered tools (sanity: index.ts parse still works)", () => {
    expect(REGISTERED.length).toBeGreaterThanOrEqual(25);
  });

  for (const [tool, shape] of REGISTERED) {
    const ceiling = OVER_BUDGET[tool] ?? PER_TOOL_SCHEMA_MAX;
    it(`${tool}: input schema <= ${ceiling} chars`, () => {
      expect(schemaChars(shape)).toBeLessThanOrEqual(ceiling);
    });
  }

  it(`all registered input schemas <= ${TOTAL_SCHEMA_MAX} chars`, () => {
    const total = REGISTERED.reduce((sum, [, shape]) => sum + schemaChars(shape), 0);
    expect(total).toBeLessThanOrEqual(TOTAL_SCHEMA_MAX);
  });

  it(`core (listed-by-default) input schemas <= ${CORE_SCHEMA_MAX} chars`, () => {
    const core = new Set(CORE_TOOL_NAMES);
    const total = REGISTERED.filter(([tool]) => core.has(tool)).reduce(
      (sum, [, shape]) => sum + schemaChars(shape),
      0,
    );
    expect(total).toBeLessThanOrEqual(CORE_SCHEMA_MAX);
  });
});

// Live bug, 2026-11-22: classes_copy_class required target_billing_period_id and
// classes in its REGISTERED schema, so call_tool (which validates against it before
// the handler runs) refused every apply call — they send only { token, confirmed }.
// Unit tests called the handler directly and never saw it. Every dual-phase tool's
// registered schema must accept the bare apply shape.
describe("dual-phase apply calls pass the registered schema", () => {
  const dualPhase = Object.entries(SCHEMAS).filter(([, shape]) => "token" in shape && "confirmed" in shape);
  it("finds the dual-phase tools", () => {
    expect(dualPhase.length).toBeGreaterThan(3);
  });
  for (const [key, shape] of dualPhase) {
    it(`${key} accepts { company_id, token, confirmed: true }`, () => {
      const r = z.object(shape).safeParse({ company_id: 1, token: "tok_x", confirmed: true });
      expect(r.success ? "ok" : r.error.issues.map((i) => i.path.join(".")).join(", ")).toBe("ok");
    });
  }
});
