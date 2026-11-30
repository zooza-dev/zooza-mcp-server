import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { NETWORK_CORE_TOOL_NAMES } from "./tool-manifest.js";

// Network counterpart of src/tool-descriptions.test.ts (whose glob only covers
// src/tools/): every network tool input field is described, and the input schemas
// /mcp/network LISTS by default stay inside a budget — they ship in every network
// conversation's system prompt.

const modules = (
  import.meta as unknown as {
    glob: (pattern: string[], opts: { eager: boolean }) => Record<string, Record<string, unknown>>;
  }
).glob(["./tools/*.ts", "!./tools/*.test.ts"], { eager: true });

type RawShape = Record<string, z.ZodTypeAny>;

const SCHEMAS: Record<string, RawShape> = {};
for (const [path, mod] of Object.entries(modules)) {
  const file = path.replace("./tools/", "").replace(/\.ts$/, "");
  for (const [name, value] of Object.entries(mod)) {
    if (!name.endsWith("InputSchema") || !value || typeof value !== "object") continue;
    SCHEMAS[`${file}:${name}`] = value as RawShape;
  }
}

/** zod v3 copies `.describe()` onto Optional/Default wrappers, so the outer description is enough. */
function undescribed(shape: RawShape): string[] {
  return Object.entries(shape)
    .filter(([, s]) => s && typeof s === "object" && !(s as z.ZodTypeAny).description)
    .map(([k]) => k);
}

describe("network tool input schemas — every parameter is described", () => {
  it("discovers the network tool schemas (sanity: glob resolved)", () => {
    expect(Object.keys(SCHEMAS).length).toBeGreaterThanOrEqual(7);
  });
  for (const [name, shape] of Object.entries(SCHEMAS)) {
    it(`${name}: no undescribed fields`, () => {
      expect(undescribed(shape)).toEqual([]);
    });
  }
});

// ─── Schema size budget ───────────────────────────────────────────────────────
// Set 2026-11-23 (ZMCP-20261123-001 slice 1) at ~2 970 chars measured for the exported
// core schemas (whoami, network_find_units, network_get_overview, network_compare_units,
// network_get_unit). get_tool_schema / call_tool declare inline schemas in server.ts and
// are skipped, as in the /mcp test. Promoting a tool into network core must fit here.

const PER_TOOL_SCHEMA_MAX = 4_500;
const NETWORK_CORE_SCHEMA_MAX = 3_500;

const serverSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "server.ts"), "utf8");

function schemaChars(shape: RawShape): number {
  return JSON.stringify(zodToJsonSchema(z.object(shape))).length;
}

function registered(): Array<[string, RawShape]> {
  const re = /registerTool\(\s*"([a-z0-9_]+)",[\s\S]{0,600}?inputSchema:\s*([A-Za-z0-9_]+)\s*,/g;
  const out: Array<[string, RawShape]> = [];
  for (let m = re.exec(serverSrc); m; m = re.exec(serverSrc)) {
    const hit = Object.entries(SCHEMAS).find(([k]) => k.endsWith(`:${m![2]}`));
    if (hit) out.push([m[1], hit[1]]);
  }
  return out;
}

const REGISTERED = registered();

describe("network tool input schemas — size budget", () => {
  it("resolves the registered network tools (sanity: server.ts parse still works)", () => {
    expect(REGISTERED.map(([t]) => t)).toEqual(expect.arrayContaining(["network_get_overview", "network_compare_units"]));
  });

  for (const [tool, shape] of REGISTERED) {
    it(`${tool}: input schema <= ${PER_TOOL_SCHEMA_MAX} chars`, () => {
      expect(schemaChars(shape)).toBeLessThanOrEqual(PER_TOOL_SCHEMA_MAX);
    });
  }

  it(`network core (listed-by-default) input schemas <= ${NETWORK_CORE_SCHEMA_MAX} chars`, () => {
    const core = new Set(NETWORK_CORE_TOOL_NAMES);
    const total = REGISTERED.filter(([t]) => core.has(t)).reduce((sum, [, s]) => sum + schemaChars(s), 0);
    expect(total).toBeLessThanOrEqual(NETWORK_CORE_SCHEMA_MAX);
  });
});
