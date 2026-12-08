import { describe, expect, it } from "vitest";
import {
  applyResolvedModelRoute,
  resolveModelRoute,
  verifyModelRouteWithFetch,
} from "../auth/model-route.js";

describe("resolveModelRoute", () => {
  it("refuses to resolve a local-subscription route to a credential", async () => {
    await expect(
      resolveModelRoute({ mode: "local", provider: "local" }, { agentType: "codex", env: {} }),
    ).rejects.toThrow(/machine-wide agent logins/);
  });

  it("still rejects an explicitly selected route that is incompatible with the harness", async () => {
    await expect(
      resolveModelRoute(
        { mode: "direct", provider: "openai" },
        { agentType: "claude-agent-sdk", env: { OPENAI_API_KEY: "secret" } },
      ),
    ).rejects.toThrow(/not compatible with --agent claude/);
  });

  it("supports a provider-specific raw custom header", async () => {
    const resolved = await resolveModelRoute(
      {
        mode: "custom",
        provider: "martian",
        apiKeyEnv: "MARTIAN_KEY",
        baseUrl: "https://api.martian.example/v1",
        credentialHeader: { name: "X-Api-Key", scheme: "raw" },
      },
      { agentType: "pi", env: { MARTIAN_KEY: "secret" } },
    );
    expect(resolved.authHeader).toEqual({ name: "x-api-key", value: "secret" });
  });

  it("uses x-api-key for direct Anthropic credentials", async () => {
    const resolved = await resolveModelRoute(
      { mode: "direct", provider: "anthropic" },
      { agentType: "claude-agent-sdk", env: { ANTHROPIC_API_KEY: "sk-ant" } },
    );
    expect(resolved.environment.ANTHROPIC_API_KEY).toBe("sk-ant");
    expect(resolved.credentialEnv).toBe("ANTHROPIC_API_KEY");
    expect(resolved.authHeader).toEqual({ name: "x-api-key", value: "sk-ant" });
  });

  it("removes a stale bearer token for direct Anthropic", async () => {
    const env = {
      ANTHROPIC_API_KEY: "sk-ant",
      ANTHROPIC_AUTH_TOKEN: "stale-token",
      ANTHROPIC_BASE_URL: "https://proxy.example",
    };
    const resolved = await resolveModelRoute(
      { mode: "direct", provider: "anthropic" },
      { agentType: "claude-agent-sdk", env },
    );
    applyResolvedModelRoute(resolved, env);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBe("https://api.anthropic.com");
  });

  it("resolves a keyless self-hosted endpoint over plain http", async () => {
    const env: NodeJS.ProcessEnv = { OPENAI_API_KEY: "ambient" };
    const resolved = await resolveModelRoute(
      { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1" },
      { agentType: "pi", env },
    );
    expect(resolved.credential).toBeUndefined();
    expect(resolved.authHeader).toBeUndefined();
    expect(resolved.environment).toEqual({});
  });

  it("defaults a keyed custom route to an Authorization bearer header", async () => {
    const resolved = await resolveModelRoute(
      { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1", apiKeyEnv: "K" },
      { agentType: "pi", env: { K: "tok" } },
    );
    expect(resolved.authHeader).toEqual({ name: "authorization", value: "Bearer tok" });
  });

  it("verifies a self-hosted route against <baseUrl>/models without sending credentials", async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const resolved = await resolveModelRoute(
      { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1/" },
      { agentType: "pi", env: {} },
    );
    await verifyModelRouteWithFetch(resolved, fetchImpl);
    expect(calls).toEqual([{ url: "http://gpu-host:8000/v1/models", headers: {} }]);
  });

  it("rejects non-http custom endpoints and embedded credentials", async () => {
    await expect(
      resolveModelRoute(
        { mode: "custom", provider: "x", baseUrl: "ftp://provider.example" },
        { agentType: "pi", env: {} },
      ),
    ).rejects.toThrow(/http or https/);
    await expect(
      resolveModelRoute(
        { mode: "custom", provider: "x", baseUrl: "http://user:pw@provider.example" },
        { agentType: "pi", env: {} },
      ),
    ).rejects.toThrow(/must not contain credentials/);
  });
});
