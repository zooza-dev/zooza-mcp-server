import type express from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

import { AuthChallengeError, resolveAuthContext } from "../auth/middleware.js";
import type { RequestAuthContext } from "../auth/types.js";
import type { ToolListing } from "../tool-listing.js";

// The body of an MCP route (`app.all("/mcp", …)`), shared by every surface (spec
// ZMCP-20261123-001 §1). Moved out of index.ts unchanged: discovery guest context,
// auth resolution + challenge, Accept-header shim, per-request server + transport.
// A surface differs only in which McpServer it builds and how it reads `?toolsets=`.

export type CreateServer = (ctx: RequestAuthContext, listing: ToolListing, hide: boolean) => McpServer;

export interface McpRouteOptions {
  /** Builds the surface's McpServer for one request. `hide` is true only when the
   *  request IS a tools/list (the SDK rejects tools/call on a disabled tool). */
  createServer: CreateServer;
  /** Reads the request's tool listing (normally from `?toolsets=`). */
  parseListing: (req: express.Request) => ToolListing;
  /** Protected-resource metadata path the 401 challenge points at. Omit for the root. */
  resourceMetadataPath?: string;
  /** api-v1 application key for this surface (read per request). Omit for /mcp's
   *  default key; /mcp/network passes its own (spec ZMCP-20261123-001 §10). */
  apiKey?: () => string;
  /** Accepted JWT `aud` (with MCP_REQUIRE_AUD on) = this surface's resource URL. Omit
   *  for /mcp (config.auth.resourceUrl); /mcp/network passes its own. */
  audience?: () => string;
  /** Serve `initialize` / `tools/list` without a JWT (default true). /mcp keeps it for
   *  directory listing. /mcp/network turns it off: a 401 on the very first request is
   *  what makes Claude start OAuth when the connector is added — with anonymous
   *  discovery the connector "connects" without a token and every tool call 401s. */
  anonymousDiscovery?: boolean;
}

export function sendChallenge(res: express.Response, err: AuthChallengeError): void {
  if (res.headersSent) return;
  res.set("WWW-Authenticate", err.wwwAuthenticate);
  res.status(err.status).json({
    jsonrpc: "2.0",
    error: { code: err.status === 401 ? -32001 : -32003, message: err.message },
    id: null,
  });
}

// Guest context for unauthenticated discovery requests (initialize, tools/list).
// Tool handlers are never invoked during discovery — the MCP SDK only reads
// the registered tool metadata. hasScope(null, ...) returns true (legacy bypass)
// so scopeGuard doesn't block, but no actual Zooza API calls are made.
export const GUEST_CTX: RequestAuthContext = {
  mode: "legacy",
  auth: { mode: "legacy", apiKey: "", company: "", legacyToken: "", baseUrl: "" },
  session: { sub: "guest", companies: [] },
  claims: null,
};

// Methods that are safe to serve without a JWT — they only return server
// metadata and the tool catalogue, never any Zooza account data.
export const DISCOVERY_METHODS = new Set(["initialize", "tools/list"]);

export function createMcpRouteHandler(opts: McpRouteOptions) {
  return async (req: express.Request, res: express.Response): Promise<void> => {
    const isDiscovery = (opts.anonymousDiscovery ?? true) && DISCOVERY_METHODS.has(req.body?.method);

    let ctx: RequestAuthContext;
    if (isDiscovery) {
      ctx = GUEST_CTX;
    } else {
      try {
        ctx = await resolveAuthContext(req, {
          resourceMetadataPath: opts.resourceMetadataPath,
          apiKey: opts.apiKey?.(),
          audience: opts.audience?.(),
        });
      } catch (error) {
        if (error instanceof AuthChallengeError) {
          sendChallenge(res, error);
          return;
        }
        console.error("MCP auth resolution failed:", error);
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: "2.0",
            error: { code: -32603, message: "Auth resolution failed" },
            id: null,
          });
        }
        return;
      }
    }

    try {
      // Interop shim for JSON-only MCP clients (e.g. Grok/xAI). The Streamable
      // HTTP transport hard-requires the Accept header to list BOTH
      // application/json and text/event-stream, else it 406s every JSON-RPC
      // call — including tools/list — so the client "connects" but sees no
      // tools. Clients that don't speak SSE send `Accept: application/json`
      // only. For those we (a) pad the Accept header so the transport's gate
      // passes, and (b) force a buffered JSON response (enableJsonResponse) so
      // they get a body they can actually parse instead of an SSE stream.
      // SSE-capable clients (Claude) are untouched and keep streaming.
      //
      // The SDK converts the Node request to a Web Request via Hono's
      // getRequestListener, which rebuilds headers from `req.rawHeaders` (the
      // raw [k,v,k,v,…] array) and IGNORES the parsed `req.headers` object — so
      // the shim must patch rawHeaders. new Headers([...pairs]) folds duplicate
      // keys with ", ", so appending an Accept pair yields the combined value.
      const clientAcceptsSSE = (req.headers.accept ?? "").includes("text/event-stream");
      if (!clientAcceptsSSE) {
        req.headers.accept = "application/json, text/event-stream";
        const raw = req.rawHeaders;
        let patched = false;
        for (let i = 0; i < raw.length; i += 2) {
          if (raw[i].toLowerCase() === "accept") {
            raw[i + 1] = "application/json, text/event-stream";
            patched = true;
            break;
          }
        }
        if (!patched) {
          raw.push("Accept", "application/json, text/event-stream");
        }
      }

      const server = opts.createServer(
        ctx,
        opts.parseListing(req),
        req.body?.method === "tools/list",
      );
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: !clientAcceptsSSE,
      });
      res.on("close", () => {
        transport.close().catch(() => {});
        server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error("MCP request failed:", error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  };
}
