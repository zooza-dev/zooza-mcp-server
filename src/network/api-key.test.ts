import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAuth } from "../auth/session-store.js";
import type { ZoozaAuth } from "../auth/types.js";
import { config } from "../config.js";
import { isNetworkKeyFallback, networkApiKey, networkApiKeyWarning } from "./api-key.js";
import { probeHeadship } from "./headship.js";

const SESSION = { sub: "42", companies: [{ id: 1, name: "HQ" }] };
const zooza = config.zooza as { networkApiKey: string | null };

function auth(apiKey: string): ZoozaAuth {
  return { mode: "jwt", apiKey, company: "0", bearer: "b", baseUrl: "http://test-eu/v1" };
}

afterEach(() => {
  zooza.networkApiKey = null;
  vi.unstubAllGlobals();
});

describe("network api key", () => {
  it("uses ZOOZA_NETWORK_API_KEY when set", () => {
    zooza.networkApiKey = " net-key ";
    expect(isNetworkKeyFallback()).toBe(false);
    expect(networkApiKey()).toBe("net-key");
    expect(networkApiKeyWarning()).toBeNull();
  });

  it("unset/blank → falls back to ZOOZA_API_KEY and warns at startup", () => {
    expect(isNetworkKeyFallback()).toBe(true);
    expect(networkApiKey()).toBe("test-key");
    expect(networkApiKeyWarning()).toMatch(/ZOOZA_NETWORK_API_KEY/);
    zooza.networkApiKey = "  ";
    expect(isNetworkKeyFallback()).toBe(true);
  });
});

describe("key selection per endpoint", () => {
  it("buildAuth defaults to the /mcp key, takes the surface key when given", () => {
    expect(buildAuth(SESSION, "b", "http://x").apiKey).toBe("test-key");
    expect(buildAuth(SESSION, "b", "http://x", "net-key").apiKey).toBe("net-key");
  });

  it("an api-v1 call made with the network auth sends X-ZOOZA-API-KEY = network key", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ id: null, is_head: false }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await probeHeadship(auth("net-key"), 1);
    await probeHeadship(auth("test-key"), 1);
    const headers = fetchMock.mock.calls.map(([, init]) => (init.headers as Record<string, string>)["X-ZOOZA-API-KEY"]);
    expect(headers).toEqual(["net-key", "test-key"]);
  });
});
