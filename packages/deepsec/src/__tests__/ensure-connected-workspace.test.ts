import { describe, expect, it, vi } from "vitest";
import { ensureConnectedWorkspace } from "../auth/ensure-connected-workspace.js";
import type { ResolvedModelRoute } from "../auth/model-route.js";

const route = { mode: "direct", provider: "openai", apiKeyEnv: "OPENAI_API_KEY" } as const;

function resolved(): ResolvedModelRoute {
  return {
    route,
    credentialEnv: "OPENAI_API_KEY",
    credential: "secret",
    environment: { OPENAI_API_KEY: "secret" },
    authHeader: { name: "authorization", value: "Bearer secret" },
  };
}

describe("ensureConnectedWorkspace", () => {
  it("verifies model access and returns an auditable checkpoint", async () => {
    const verifyModelRoute = vi.fn(async () => undefined);
    const result = await ensureConnectedWorkspace({
      modelRoute: route,
      agentTypes: ["codex"],
      env: {},
      dependencies: {
        resolveRoute: async () => resolved(),
        verifyModelRoute,
        now: () => new Date("2026-01-01T00:00:00Z"),
      },
    });
    expect(result.modelRouteVerified).toBe(true);
    expect(verifyModelRoute).toHaveBeenCalledOnce();
  });

  it("short-circuits fresh matching verification while still resolving credentials", async () => {
    const verifyModelRoute = vi.fn(async () => undefined);
    const resolveRoute = vi.fn(async () => resolved());
    const previous = {
      route,
      agentTypes: ["codex"],
      modelVerifiedAt: "2026-01-01T00:00:00Z",
    };
    await ensureConnectedWorkspace({
      modelRoute: route,
      agentTypes: ["codex"],
      env: {},
      previous,
      dependencies: {
        resolveRoute,
        verifyModelRoute,
        now: () => new Date("2026-01-01T01:00:00Z"),
      },
    });
    expect(resolveRoute).toHaveBeenCalledOnce();
    expect(verifyModelRoute).not.toHaveBeenCalled();
  });

  it("skips credential resolution and verification for a local route", async () => {
    const resolveRoute = vi.fn(async () => resolved());
    const verifyModelRoute = vi.fn(async () => undefined);
    const localRoute = { mode: "local", provider: "local" } as const;
    const env: NodeJS.ProcessEnv = {};
    const result = await ensureConnectedWorkspace({
      modelRoute: localRoute,
      agentTypes: ["claude-agent-sdk"],
      env,
      dependencies: {
        resolveRoute,
        verifyModelRoute,
        now: () => new Date("2026-01-01T00:00:00Z"),
      },
    });
    expect(resolveRoute).not.toHaveBeenCalled();
    expect(verifyModelRoute).not.toHaveBeenCalled();
    expect(result.modelAuth).toEqual(localRoute);
    expect(result.modelRouteVerified).toBe(false);
    expect(result.verification.route).toEqual(localRoute);
    // No model credential env vars were injected.
    expect(env).toEqual({});
  });
});
