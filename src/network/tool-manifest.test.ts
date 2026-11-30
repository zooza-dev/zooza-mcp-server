import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { TOOL_NAMES } from "../tool-manifest.js";
import { runCallTool, runGetToolSchema } from "../tools/dispatcher.js";
import { isNetworkListed, networkDispatchOnlyToolNames, networkListedToolNames, parseNetworkToolsetsParam } from "./listing.js";
import { NETWORK_DISPATCH_SCOPE } from "./server.js";
import { NETWORK_CORE_TOOL_NAMES, NETWORK_SHARED_TOOL_NAMES, NETWORK_TOOL_NAMES } from "./tool-manifest.js";

const here = dirname(fileURLToPath(import.meta.url));
const networkSrc = readFileSync(join(here, "server.ts"), "utf8");
const indexSrc = readFileSync(join(here, "..", "index.ts"), "utf8");

/** Same parse as src/tool-manifest.test.ts: the first string literal after registerTool(. */
function registered(src: string): string[] {
  const names = new Set<string>();
  const re = /server\.registerTool\(\s*"([a-z0-9_]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) names.add(m[1]);
  return [...names].sort();
}

describe("network tool manifest", () => {
  it("lists exactly the tools registered in src/network/server.ts (no drift)", () => {
    // If this fails: a tool was added/removed/renamed in network/server.ts without
    // updating NETWORK_TOOL_NAMES — the network whoami canary would lie.
    expect([...NETWORK_TOOL_NAMES].sort()).toEqual(registered(networkSrc));
  });

  it("every network CORE tool is registered, and the dispatcher is core", () => {
    for (const name of NETWORK_CORE_TOOL_NAMES) expect(NETWORK_TOOL_NAMES).toContain(name);
    expect(NETWORK_CORE_TOOL_NAMES).toContain("call_tool");
    expect(NETWORK_CORE_TOOL_NAMES).toContain("get_tool_schema");
    expect(NETWORK_CORE_TOOL_NAMES).toContain("whoami");
  });

  it("shared tools are registered on BOTH surfaces", () => {
    for (const name of NETWORK_SHARED_TOOL_NAMES) {
      expect(NETWORK_TOOL_NAMES).toContain(name);
      expect(TOOL_NAMES).toContain(name);
    }
  });
});

describe("bucket ↔ endpoint rule (taxonomy Amendment 5)", () => {
  it("no network_ tool is registered on /mcp", () => {
    expect(registered(indexSrc).filter((n) => n.startsWith("network_"))).toEqual([]);
    expect(TOOL_NAMES.filter((n) => n.startsWith("network_"))).toEqual([]);
  });

  it("/mcp/network registers only network_ tools plus the shared exceptions", () => {
    const shared = new Set(NETWORK_SHARED_TOOL_NAMES);
    const offenders = registered(networkSrc).filter((n) => !n.startsWith("network_") && !shared.has(n));
    expect(offenders).toEqual([]);
  });

  it("the shared exceptions are exactly whoami, submit_feedback, get_tool_schema, call_tool", () => {
    expect([...NETWORK_SHARED_TOOL_NAMES].sort()).toEqual(["call_tool", "get_tool_schema", "submit_feedback", "whoami"]);
  });
});

describe("network listing", () => {
  it("lists exactly the core by default; the rest are dispatch-only", () => {
    const def = parseNetworkToolsetsParam(undefined);
    expect(networkListedToolNames(def).sort()).toEqual([...NETWORK_CORE_TOOL_NAMES].sort());
    expect([...networkListedToolNames(def), ...networkDispatchOnlyToolNames(def)].sort()).toEqual(
      [...NETWORK_TOOL_NAMES].sort(),
    );
  });

  it("?toolsets=all lists everything; unit bucket names are ignored", () => {
    expect(networkDispatchOnlyToolNames(parseNetworkToolsetsParam("all"))).toEqual([]);
    expect(isNetworkListed("network_list_product_codes", parseNetworkToolsetsParam("classes,network"))).toBe(false);
  });
});

describe("network dispatcher", () => {
  type Handler = (args: unknown, extra: unknown) => Promise<{ isError?: boolean; content: Array<{ type: "text"; text: string }> }>;
  function fakeTool(handler: Handler): RegisteredTool {
    return {
      title: "List the companies in your network",
      description: "d",
      inputSchema: z.object({ query: z.string().optional().describe("q") }),
      annotations: { readOnlyHint: true },
      handler,
      enabled: true,
    } as unknown as RegisteredTool;
  }

  it("rejects a /mcp (unit) tool by name, without running anything", async () => {
    const inner = vi.fn<Handler>(async () => ({ content: [{ type: "text", text: "ok" }] }));
    const handles = new Map([["network_find_units", fakeTool(inner)]]);
    const call = await runCallTool({ name: "bookings_find", arguments: {} }, handles, undefined, NETWORK_DISPATCH_SCOPE);
    expect(call.isError).toBe(true);
    expect(call.content[0].text).toContain("not available on this connector");
    expect(call.content[0].text).toContain("regular Zooza connector");
    const schema = await runGetToolSchema({ name: "classes_update" }, handles, NETWORK_DISPATCH_SCOPE);
    expect(schema.isError).toBe(true);
    expect(inner).not.toHaveBeenCalled();
  });

  it("still dispatches a network tool", async () => {
    const inner = vi.fn<Handler>(async () => ({ content: [{ type: "text", text: "ok" }] }));
    const handles = new Map([["network_find_units", fakeTool(inner)]]);
    const res = await runCallTool({ name: "network_find_units", arguments: { query: "ba" } }, handles, undefined, NETWORK_DISPATCH_SCOPE);
    expect(res.isError).toBeUndefined();
    expect(inner).toHaveBeenCalledWith({ query: "ba" }, undefined);
  });

  it("does not treat shared tools as foreign", () => {
    for (const name of NETWORK_SHARED_TOOL_NAMES) expect(NETWORK_DISPATCH_SCOPE.foreign?.has(name)).toBe(false);
  });
});

describe("Dashboards slice tools (ZMCP-20261123-001 §10)", () => {
  const SLICE = ["network_add_chart_to_dashboard", "network_list_dashboards", "network_preview_chart"];

  it("are in the manifest, registered on /mcp/network only, and dispatch-only", () => {
    for (const name of SLICE) {
      expect(NETWORK_TOOL_NAMES).toContain(name);
      expect(registered(networkSrc)).toContain(name);
      expect(registered(indexSrc)).not.toContain(name);
      expect(NETWORK_CORE_TOOL_NAMES).not.toContain(name);
    }
    expect(networkDispatchOnlyToolNames(parseNetworkToolsetsParam(undefined))).toEqual(expect.arrayContaining(SLICE));
  });

  it("the routing tree names every slice tool and no longer says charts are unavailable", () => {
    const instructions = readFileSync(join(here, "instructions.ts"), "utf8");
    for (const name of SLICE) expect(instructions).toContain(name);
    expect(instructions).not.toContain("charts are not available yet");
    expect(instructions).toMatch(/never build a chart, artifact or trend by combining report-tool results/);
  });
});
