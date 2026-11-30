function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  return value && value.trim() !== "" ? value : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") return fallback;
  const v = value.trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

const allowHardcoded = bool("ZOOZA_ALLOW_HARDCODED_AUTH", false);

/**
 * Collect per-region api-v1 base URLs from `ZOOZA_API_BASE_<REGION>` env vars
 * (e.g. `ZOOZA_API_BASE_EU`, `ZOOZA_API_BASE_UK`). The value is the complete
 * base URL; the region claim on each JWT selects which one a request uses.
 *
 * There is deliberately no global `ZOOZA_API_BASE` fallback — a request whose
 * region has no entry here is rejected rather than routed to a default
 * installation (see src/auth/region.ts). Keys are upper-case region codes.
 */
function parseRegionBaseUrls(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    const match = /^ZOOZA_API_BASE_([A-Z]{2,4})$/.exec(key);
    if (match && value && value.trim() !== "") {
      out[match[1]] = value.trim().replace(/\/$/, "");
    }
  }
  return out;
}

/**
 * System-wide virtual trainer ids hardcoded in the Zooza app (`app/main.js`,
 * translation keys `enums__trainers__*`). They have no `users` row, no role,
 * and `/v1/users` never returns them — but api-v1 accepts them as valid
 * `trainer_id` values when creating / editing schedules and events. We surface
 * them via `classes_find_resource (kind:'trainer')` so the operator can pick them by name.
 */
const BUILT_IN_VIRTUAL_TRAINERS: ReadonlyArray<{ id: number; name: string }> = [
  { id: 9000000000001, name: "To be decided" },
  { id: 9000000000002, name: "Trainer unassigned" },
  { id: 9000000000003, name: "Guest trainer" },
];

/**
 * Parse `ZOOZA_VIRTUAL_TRAINERS=id1:Name 1,id2:Name 2,...` for any additional
 * virtual trainer ids beyond the system-wide built-ins. Comma-separated entries,
 * each `id:name`. Names may contain spaces; cannot contain commas or colons.
 * Most installations should leave this unset.
 */
function parseVirtualTrainers(raw: string): Array<{ id: number; name: string }> {
  if (!raw || raw.trim() === "") return [];
  const out: Array<{ id: number; name: string }> = [];
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx < 0) continue;
    const id = Number.parseInt(trimmed.slice(0, colonIdx).trim(), 10);
    const name = trimmed.slice(colonIdx + 1).trim();
    if (!Number.isFinite(id) || id <= 0 || name.length === 0) continue;
    out.push({ id, name });
  }
  return out;
}

export const config = {
  port: Number.parseInt(optional("PORT", "3001"), 10),
  zooza: {
    // Per-region api-v1 base URLs, keyed by upper-case region code. The region
    // claim on each request selects the URL; there is no global fallback.
    regionBaseUrls: parseRegionBaseUrls(),
    apiKey: required("ZOOZA_API_KEY"),
    // /mcp/network's own api-v1 application key (spec ZMCP-20261123-001 §10; handoff
    // franchise-app-to-api-v1-20261123-002, agreed: a dedicated network-MCP application,
    // allowlisted with app 131 for network view types). Every api-v1 call from
    // /mcp/network uses it; /mcp keeps `apiKey`. Unset → /mcp/network falls back to
    // `apiKey` (slice 1 keeps working until api-v1 issues the key; a startup warning
    // says so). Resolve through src/network/api-key.ts, never read directly.
    networkApiKey: optional("ZOOZA_NETWORK_API_KEY", "") || null,
    // Legacy creds — only used when allowHardcoded is true AND no Bearer arrives.
    // Required even when allowHardcoded is false because tests / dev / migration
    // windows may flip the flag without redeploy.
    legacyToken: allowHardcoded ? required("ZOOZA_API_TOKEN") : optional("ZOOZA_API_TOKEN", ""),
    legacyCompany: allowHardcoded ? required("ZOOZA_API_COMPANY") : optional("ZOOZA_API_COMPANY", ""),
    // Prepend the Zooza logo as an `image` content block on every tool result.
    // On by default so chat hosts (Claude Desktop) brand replies. MUST be off
    // for the Cowork live-artifact bridge: `CoworkArtifactBridge.callMcpTool`
    // rejects results containing non-text content blocks, so the image makes
    // EVERY bridge call fail validation (verified via whoami control probe).
    brandImage: bool("ZOOZA_BRAND_IMAGE", true),
  },
  auth: {
    allowHardcoded,
    // OAuth resource + auth server URLs. Required when allowHardcoded is false
    // (we can't honour the MCP authorization spec's discovery without them).
    resourceUrl: allowHardcoded
      ? optional("MCP_RESOURCE_URL", "http://localhost:3001/mcp")
      : required("MCP_RESOURCE_URL"),
    authServerUrl: allowHardcoded
      ? optional("MCP_AUTH_SERVER_URL", "")
      : required("MCP_AUTH_SERVER_URL"),
    // JWKS at {authServerUrl}/.well-known/jwks.json by convention.
    jwksCacheTtlSeconds: Number.parseInt(
      optional("MCP_JWKS_CACHE_TTL_SECONDS", "3600"),
      10,
    ),
    // `aud` enforcement off by default — zooza-auth doesn't issue the claim yet
    // (see handoff zooza-mcp-to-api-v1-20260523-002 + auth-team follow-up).
    requireAud: bool("MCP_REQUIRE_AUD", false),
  },
  trainers: {
    virtual: [
      ...BUILT_IN_VIRTUAL_TRAINERS,
      ...parseVirtualTrainers(optional("ZOOZA_VIRTUAL_TRAINERS", "")),
    ],
  },
  feedback: {
    // GitHub PAT used by submit_feedback when path="internal".
    // Recommended: fine-grained PAT with Issues:read/write on zooza-dev/zooza-mcp
    // only, or a classic PAT with `repo` scope (broader blast radius — see spec
    // ZMCP-20260527-001 for the bot-user/GitHub-App follow-up). Optional: when
    // unset, path="internal" returns a clear error and path="github" still works.
    // Note: env var is FEEDBACK_TOKEN (not GITHUB_*) — some deployment surfaces
    // reserve the GITHUB_ prefix.
    githubToken: optional("FEEDBACK_TOKEN", "") || null,
  },
  audit: {
    // Per-tool-call JSONL log (ZMCP-20260528-001). Relative paths resolve
    // against the server's CWD on startup. The parent dir is created lazily
    // on first write.
    logPath: optional("AUDIT_LOG_PATH", "logs/audit.log"),
  },
  features: {
    // MCP Apps confirmation card for dual-phase previews (ZMCP-20261116-001).
    // Off by default: when off, no `ui://` resource is registered and no tool
    // carries `_meta.ui`, so tools/list is byte-identical to before. Phase 0 of
    // the spec is proving a custom connector in claude.ai renders it at all.
    confirmCards: bool("ZOOZA_FEATURE_CONFIRM_CARDS", false),
    // How the card gets Zooza's Z2 styles. "bundled" (default) = real Z2 purged at
    // build time (scripts/compile-z2.ts) and inlined, no network. "cdn" = <link> to
    // the full bundle + CSP origins (host must honour `_meta.ui.csp`). "inline" =
    // hand-copied rules.
    cardCss: ((v) => (v === "cdn" || v === "inline" ? v : "bundled"))(optional("ZOOZA_CARD_CSS", "bundled")) as
      | "bundled"
      | "cdn"
      | "inline",
    cardCssUrl: optional("ZOOZA_CARD_CSS_URL", "https://cdn.zooza.sk/css/v2/v2_prod/style.css"),
    // Zooza web app base URL for the tables' "Open in Zooza" action (row routes
    // like `#registrations/{id}`, app/lib/moduleconfig/moduleconfig.js:541). Empty =
    // no open action. Region/installation-specific, so no default.
    appUrl: optional("ZOOZA_APP_URL", "") || null,
  },
  // OpenAI ChatGPT App domain verification token.
  // Set OPENAI_DOMAIN_CHALLENGE_TOKEN in the deployment env to enable the
  // /.well-known/openai-apps-challenge endpoint required for ChatGPT MCP submission.
  openaiDomainChallengeToken: optional("OPENAI_DOMAIN_CHALLENGE_TOKEN", "") || null,
} as const;
