import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SERVER_VERSION } from "../tool-manifest.js";
import {
  buildServerCard,
  buildSkillsIndex,
  loadPublicSkills,
  PUBLIC_SKILL_NAMES,
  registerDiscoveryRoutes,
  SERVER_CARD_MEDIA_TYPE,
  SERVER_CARD_NAME,
  SERVER_CARD_PATH,
  SERVER_DESCRIPTION,
  SKILLS_INDEX_PATH,
} from "./discovery.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverJson = JSON.parse(readFileSync(join(root, "server.json"), "utf8")) as Record<string, unknown>;

describe("server card (SEP-2127)", () => {
  const card = buildServerCard("https://mcp.example/mcp");

  it("carries the build version, the registry name and one streamable-http remote", () => {
    expect(card.version).toBe(SERVER_VERSION);
    expect(card.name).toBe(SERVER_CARD_NAME);
    expect(card.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(card.remotes).toEqual([{ type: "streamable-http", url: "https://mcp.example/mcp" }]);
    expect(card.$schema).toBe("https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
  });

  it("keeps the description within the 100-character limit", () => {
    expect(SERVER_DESCRIPTION.length).toBeGreaterThan(0);
    expect(SERVER_DESCRIPTION.length).toBeLessThanOrEqual(100);
  });
});

describe("server.json (MCP Registry entry)", () => {
  // If this fails after a version bump: set server.json "version" to package.json's.
  // A stale server.json is how the registry sat on 0.2.0 for six months.
  it("matches the build version, name and description of the server card", () => {
    expect(serverJson.version).toBe(SERVER_VERSION);
    expect(serverJson.name).toBe(SERVER_CARD_NAME);
    expect(serverJson.description).toBe(SERVER_DESCRIPTION);
  });
});

describe("Claude plugin manifest (plugin/.claude-plugin/plugin.json)", () => {
  const manifest = JSON.parse(
    readFileSync(join(root, "plugin", ".claude-plugin", "plugin.json"), "utf8"),
  ) as Record<string, unknown>;
  const example = JSON.parse(readFileSync(join(root, "plugin", ".mcp.json.example"), "utf8")) as {
    mcpServers: { zooza: { url: string } };
  };

  // Claude's plugin directory wants the version raised with every release.
  it("carries the build version", () => {
    expect(manifest.version).toBe(SERVER_VERSION);
  });

  it("has the listing URLs Claude's plugin directory reads", () => {
    for (const key of ["documentationUrl", "supportUrl", "privacyPolicyUrl", "termsOfServiceUrl"]) {
      expect(manifest[key]).toMatch(/^https:\/\//);
    }
  });

  // Full playbooks, never stubs that fetch instructions with get_skill: Anthropic's
  // directory refuses a plugin that loads its instructions from a server. Regenerate
  // with `npx tsx scripts/sync-plugin-skills.ts` after editing skills/<name>.md.
  it("ships each public skill as the full playbook from skills/", async () => {
    const { pluginSkillText } = await import("../../scripts/sync-plugin-skills.js");
    for (const name of PUBLIC_SKILL_NAMES) {
      const shipped = readFileSync(join(root, "plugin", "skills", name, "SKILL.md"), "utf8");
      expect(shipped).toBe(pluginSkillText(name));
      expect(shipped).not.toContain("get_skill");
    }
  });

  // sync-public.yml and plugin-release.yml ship .mcp.json from this example.
  it("ships the production MCP server", () => {
    expect(example.mcpServers.zooza.url).toBe("https://mcp.zooza.app/mcp");
  });
});

describe("agent skills index (Agent Skills Discovery RFC v0.2.0)", () => {
  const skills = loadPublicSkills();

  it("publishes exactly the skills the plugin ships", () => {
    const pluginSkills = readdirSync(join(root, "plugin", "skills"), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    expect([...PUBLIC_SKILL_NAMES].sort()).toEqual(pluginSkills);
  });

  it("lists valid names, descriptions and sha256 digests of the served bytes", () => {
    const index = buildSkillsIndex(skills) as { skills: Array<Record<string, string>> };
    expect(index.skills).toHaveLength(PUBLIC_SKILL_NAMES.length);
    for (const entry of index.skills) {
      expect(entry.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(entry.name.length).toBeLessThanOrEqual(64);
      expect(entry.type).toBe("skill-md");
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeLessThanOrEqual(1024);
      expect(entry.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
    }
  });
});

describe("discovery routes", () => {
  let base = "";
  let close: () => void = () => {};

  beforeAll(async () => {
    const app = express();
    registerDiscoveryRoutes(app);
    const server = app.listen(0);
    await new Promise<void>((r) => server.once("listening", () => r()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => server.close();
  });
  afterAll(() => close());

  it("serves the card with its media type and cache headers, and 304s on a matching ETag", async () => {
    const res = await fetch(base + SERVER_CARD_PATH);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain(SERVER_CARD_MEDIA_TYPE);
    expect(res.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(((await res.json()) as { version: string }).version).toBe(SERVER_VERSION);
    const etag = res.headers.get("etag");
    expect(etag).toBeTruthy();
    // Not fetch(): WHATWG fetch adds `Cache-Control: no-cache` to a conditional
    // request, which rightly disables the 304. A crawler's plain GET does not.
    const status = await new Promise<number | undefined>((done, fail) => {
      get(base + SERVER_CARD_PATH, { headers: { "If-None-Match": etag ?? "" } }, (r) => {
        r.resume();
        done(r.statusCode);
      }).on("error", fail);
    });
    expect(status).toBe(304);
  });

  it("serves each indexed skill at its url, with bytes matching the digest", async () => {
    const index = (await (await fetch(base + SKILLS_INDEX_PATH)).json()) as {
      skills: Array<{ url: string; digest: string }>;
    };
    for (const entry of index.skills) {
      const res = await fetch(base + entry.url);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/markdown");
      const bytes = Buffer.from(await res.arrayBuffer());
      expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(entry.digest);
    }
  });

  it("404s a skill that is not public", async () => {
    const res = await fetch(base + "/.well-known/agent-skills/report-page-new/SKILL.md");
    expect(res.status).toBe(404);
  });
});
