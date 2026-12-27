import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Express } from "express";
import { config } from "../config.js";
import { parseFrontmatter, SKILLS_DIR } from "../skills.js";
import { SERVER_VERSION } from "../tool-manifest.js";
import { iconOrigin } from "./icons.js";

// Public discovery documents, so agents find the server without a human pasting
// the URL (handoff zooza_platform-to-zooza-mcp-20261222-005):
//
// - MCP Server Card (SEP-2127) at GET /mcp/server-card, the path SEP-2127 reserves
//   (`<streamable-http-url>/server-card`). Wire format: the `ServerCard` interface in
//   github.com/modelcontextprotocol/experimental-ext-server-card/blob/main/schema.ts.
//   Only /mcp gets a card; /mcp/network is the Network HQ surface, not a public
//   discovery target.
// - Agent Skills index (Agent Skills Discovery RFC v0.2.0, Cloudflare) at
//   GET /.well-known/agent-skills/index.json, listing PUBLIC_SKILL_NAMES only.
//
// Every route is unauthenticated and carries no secret. The global CORS middleware
// in index.ts sends `Access-Control-Allow-Origin: *`.

/** Registry name, shared with server.json (the MCP Registry entry). */
export const SERVER_CARD_NAME = "app.zooza/mcp-server";

/** ≤100 chars (SEP-2127 `description` maxLength). Shared with server.json. */
export const SERVER_DESCRIPTION =
  "Run an activity brand from AI chat: classes, bookings, attendance, payments and client messages.";

export const SERVER_CARD_PATH = "/mcp/server-card";
export const SERVER_CARD_MEDIA_TYPE = "application/mcp-server-card+json";
export const SKILLS_INDEX_PATH = "/.well-known/agent-skills/index.json";

const SERVER_CARD_SCHEMA = "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json";
const SKILLS_INDEX_SCHEMA = "https://schemas.agentskills.io/discovery/0.2.0/schema.json";
const CACHE_CONTROL = "public, max-age=3600";

/** The skills the Claude plugin ships (plugin/skills/). Only these go public; the
 *  rest of skills/ is internal authoring flows or drafts. discovery.test.ts keeps
 *  this list equal to plugin/skills/. The served file is the full playbook from
 *  skills/{name}.md (the plugin carries a stub that loads it via get_skill). */
export const PUBLIC_SKILL_NAMES: readonly string[] = [
  "business-model-validator",
  "class-management",
  "feedback-nudge",
  "negotiate-terminology",
];

export function buildServerCard(mcpUrl: string = config.auth.resourceUrl): Record<string, unknown> {
  const origin = iconOrigin();
  return {
    $schema: SERVER_CARD_SCHEMA,
    name: SERVER_CARD_NAME,
    version: SERVER_VERSION,
    title: "Zooza",
    description: SERVER_DESCRIPTION,
    websiteUrl: "https://zooza.dev",
    repository: { url: "https://github.com/zooza-dev/zooza-mcp-server", source: "github" },
    ...(origin ? { icons: [{ src: `${origin}/icon.png`, mimeType: "image/png", sizes: ["256x256"] }] } : {}),
    remotes: [{ type: "streamable-http", url: mcpUrl }],
  };
}

export interface PublicSkill {
  name: string;
  description: string;
  /** Raw bytes served at the skill's URL — the digest is computed over exactly these. */
  bytes: Buffer;
  digest: string;
}

export function loadPublicSkills(dir: string = SKILLS_DIR): PublicSkill[] {
  return PUBLIC_SKILL_NAMES.map((name) => {
    const bytes = readFileSync(resolve(dir, `${name}.md`));
    const { meta } = parseFrontmatter(bytes.toString("utf-8"));
    return {
      name,
      description: meta.description ?? "",
      bytes,
      digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`,
    };
  });
}

export function skillUrl(name: string): string {
  return `/.well-known/agent-skills/${name}/SKILL.md`;
}

export function buildSkillsIndex(skills: PublicSkill[]): Record<string, unknown> {
  return {
    $schema: SKILLS_INDEX_SCHEMA,
    skills: skills.map((s) => ({
      name: s.name,
      type: "skill-md",
      description: s.description,
      url: skillUrl(s.name),
      digest: s.digest,
    })),
  };
}

function strongEtag(body: string | Buffer): string {
  return `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
}

/** Registers the discovery routes. Bodies are built once: they only change with a
 *  deploy. Express answers HEAD from these GET routes, and with an ETag set it
 *  returns 304 for a matching If-None-Match (res.send checks req.fresh). */
export function registerDiscoveryRoutes(app: Express, skills: PublicSkill[] = loadPublicSkills()): void {
  const card = JSON.stringify(buildServerCard());
  const cardEtag = strongEtag(card);
  app.get(SERVER_CARD_PATH, (_req, res) => {
    res.type(SERVER_CARD_MEDIA_TYPE).set({ "Cache-Control": CACHE_CONTROL, ETag: cardEtag }).send(card);
  });

  const index = JSON.stringify(buildSkillsIndex(skills));
  const indexEtag = strongEtag(index);
  app.get(SKILLS_INDEX_PATH, (_req, res) => {
    res.type("application/json").set({ "Cache-Control": CACHE_CONTROL, ETag: indexEtag }).send(index);
  });

  const byName = new Map(skills.map((s) => [s.name, s]));
  app.get("/.well-known/agent-skills/:name/SKILL.md", (req, res) => {
    const skill = byName.get(req.params.name);
    if (!skill) {
      res.status(404).type("text/plain").send("Not found");
      return;
    }
    res
      .type("text/markdown; charset=utf-8")
      .set({ "Cache-Control": CACHE_CONTROL, ETag: `"${skill.digest.slice(7, 39)}"` })
      .send(skill.bytes);
  });
}
