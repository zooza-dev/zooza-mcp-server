import type { Request } from "express";
import { config } from "../config.js";
import { zoozaFetch } from "../zooza.js";
import { extractBearer, JwtValidationError, validateJwt } from "./jwt.js";
import { resolveBaseUrl } from "./region.js";
import {
  bootstrapJwtSession,
  buildAuth,
  getSession,
} from "./session-store.js";
import type { RequestAuthContext, ZoozaAuth } from "./types.js";

export class AuthChallengeError extends Error {
  constructor(
    public readonly status: 401 | 403,
    public readonly wwwAuthenticate: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthChallengeError";
  }
}

/** Root protected-resource metadata path — the one /mcp has always advertised. */
export const DEFAULT_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";

const RESOURCE_METADATA_URL = (path: string = DEFAULT_RESOURCE_METADATA_PATH) =>
  new URL(path, config.auth.resourceUrl).toString();

function unauthorizedChallenge(
  error: "invalid_token" | "missing_token",
  description: string,
  metadataPath?: string,
): AuthChallengeError {
  const parts = [`Bearer resource_metadata="${RESOURCE_METADATA_URL(metadataPath)}"`];
  if (error === "invalid_token") {
    parts.push(`error="invalid_token"`, `error_description="${description.replace(/"/g, "'")}"`);
  }
  return new AuthChallengeError(401, parts.join(", "), description);
}

/**
 * Resolve the auth context for an incoming /mcp request. Either returns a
 * fully populated context or throws AuthChallengeError (which the caller
 * translates to a 401/403 with the appropriate WWW-Authenticate header).
 */
export async function resolveAuthContext(
  req: Request,
  // Which protected-resource metadata document the 401 challenge points at. /mcp keeps
  // the root document; /mcp/network passes its path-specific one (RFC 9728 §3.1).
  // `apiKey`: the api-v1 application key this surface sends (bootstrap /v1/user AND every
  // tool call). /mcp omits it (config.zooza.apiKey); /mcp/network passes its own
  // (src/network/api-key.ts, spec ZMCP-20261123-001 §10).
  // `audience`: the `aud` this route accepts when MCP_REQUIRE_AUD is on — its own resource
  // URL. /mcp omits it (config.auth.resourceUrl); /mcp/network passes its resource URL.
  opts: { resourceMetadataPath?: string; apiKey?: string; audience?: string } = {},
): Promise<RequestAuthContext> {
  const metadataPath = opts.resourceMetadataPath;
  const apiKey = opts.apiKey ?? config.zooza.apiKey;
  const bearer = extractBearer(req.header("authorization"));

  // The api-v1 region is resolved from the JWT `region` claim only — there is no
  // server-configured default. A request without a Bearer therefore has no region
  // to route to and is rejected, even when hardcoded-auth dev mode is enabled.
  // Local dev must present a real JWT carrying a `region` claim.
  if (bearer === null) {
    throw unauthorizedChallenge(
      "missing_token",
      "Authorization header with a JWT (carrying a `region` claim) is required.",
      metadataPath,
    );
  }

  // Bearer present — always validate (no silent fallback on JWT failure).
  let claims;
  try {
    claims = await validateJwt(bearer, { audience: opts.audience });
  } catch (err) {
    if (err instanceof JwtValidationError) {
      throw unauthorizedChallenge("invalid_token", err.message, metadataPath);
    }
    throw unauthorizedChallenge(
      "invalid_token",
      err instanceof Error ? err.message : String(err),
      metadataPath,
    );
  }

  // Resolve the region's api-v1 base URL from the token before any outbound
  // call. Missing/malformed/unconfigured region is rejected — routing a request
  // to the wrong installation is worse than failing.
  const baseUrl = resolveBaseUrl(claims.region);
  if (baseUrl === null) {
    throw unauthorizedChallenge(
      "invalid_token",
      claims.region
        ? `No api-v1 base URL configured for region "${claims.region}".`
        : "JWT missing `region` claim.",
      metadataPath,
    );
  }

  // Look up or bootstrap session for this user.
  let session = getSession(claims.sub);
  if (!session) {
    session = await bootstrapJwtSession(claims.sub, async () => {
      // Build a temporary auth with no active company (header gets "0")
      // — api-v1's /v1/user shouldn't need a company to resolve the JWT's sub.
      const bootstrapAuth: ZoozaAuth = {
        mode: "jwt",
        apiKey,
        company: "0",
        bearer,
        baseUrl,
      };
      return zoozaFetch("/user", { query: { widget_type: "unknown" } }, bootstrapAuth);
    });
  }

  const auth = buildAuth(session, bearer, baseUrl, apiKey);
  return { mode: "jwt", auth, session, claims };
}

/**
 * Resource-metadata document per the MCP authorization spec.
 */
export function buildResourceMetadata(
  // Defaults to the configured /mcp resource. /mcp/network passes its own URL.
  resource: string = config.auth.resourceUrl,
): Record<string, unknown> {
  return {
    resource,
    authorization_servers: config.auth.authServerUrl
      ? [config.auth.authServerUrl]
      : [],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp:read", "mcp:write"],
  };
}
