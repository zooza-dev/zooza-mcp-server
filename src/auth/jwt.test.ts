import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { Request } from "express";
import { config } from "../config.js";
import { networkResourceUrl } from "../network/server.js";
import { validateJwt } from "./jwt.js";

// Per-surface audience (spec ZMCP-20261123-001, Open Question 3): with MCP_REQUIRE_AUD on,
// /mcp accepts aud = config.auth.resourceUrl and /mcp/network aud = its own resource URL.

const auth = config.auth as { requireAud: boolean; authServerUrl: string };
const ISSUER = "https://auth.example";

async function setup() {
  auth.authServerUrl = ISSUER;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256" };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const sign = (aud: string) =>
    new SignJWT({ scope: "mcp:read", region: "eu" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(ISSUER)
      .setSubject("42")
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
  return { keys, sign };
}

afterEach(() => {
  auth.requireAud = false;
  auth.authServerUrl = "";
  vi.doUnmock("./jwt.js");
  vi.resetModules();
});

describe("validateJwt audience per route", () => {
  it("MCP_REQUIRE_AUD on: /mcp takes its resource, /mcp/network takes its own, not each other's", async () => {
    auth.requireAud = true;
    const { keys, sign } = await setup();
    const mcpToken = await sign(config.auth.resourceUrl);
    const netToken = await sign(networkResourceUrl());

    await expect(validateJwt(mcpToken, { keys })).resolves.toMatchObject({ sub: "42" });
    await expect(validateJwt(netToken, { keys, audience: networkResourceUrl() })).resolves.toMatchObject({ sub: "42" });
    await expect(validateJwt(netToken, { keys })).rejects.toMatchObject({ code: "invalid_token" });
    await expect(validateJwt(mcpToken, { keys, audience: networkResourceUrl() })).rejects.toMatchObject({
      code: "invalid_token",
    });
  });

  it("MCP_REQUIRE_AUD off: aud is not checked on either route", async () => {
    const { keys, sign } = await setup();
    await expect(validateJwt(await sign("https://elsewhere"), { keys, audience: networkResourceUrl() })).resolves.toBeTruthy();
  });
});

describe("resolveAuthContext passes the route's audience to validateJwt", () => {
  it("/mcp → default (undefined), /mcp/network → its resource URL", async () => {
    vi.resetModules();
    const validate = vi.fn(async () => {
      throw new Error("stop");
    });
    vi.doMock("./jwt.js", async (orig) => ({ ...(await orig<typeof import("./jwt.js")>()), validateJwt: validate }));
    const { resolveAuthContext } = await import("./middleware.js");
    const req = { header: () => "Bearer t" } as unknown as Request;

    await expect(resolveAuthContext(req)).rejects.toThrow();
    await expect(resolveAuthContext(req, { audience: "https://mcp.example/mcp/network" })).rejects.toThrow();
    expect(validate.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      { audience: undefined },
      { audience: "https://mcp.example/mcp/network" },
    ]);
  });
});
