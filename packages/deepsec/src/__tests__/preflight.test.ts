import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLoadedConfig } from "@deepsec/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyConfiguredModelRoute, assertAgentCredential } from "../preflight.js";

describe("applyConfiguredModelRoute", () => {
  afterEach(() => setLoadedConfig({ projects: [] }));

  it("rehydrates a persisted direct route from its named variable", async () => {
    setLoadedConfig({
      projects: [],
      ai: { mode: "direct", provider: "openai", apiKeyEnv: "MY_OPENAI_KEY" },
    });
    const env = { MY_OPENAI_KEY: "secret" };
    const resolved = await applyConfiguredModelRoute("codex", env);
    expect(resolved?.credentialEnv).toBe("MY_OPENAI_KEY");
    expect(env).toMatchObject({
      OPENAI_API_KEY: "secret",
      OPENAI_BASE_URL: "https://api.openai.com/v1",
    });
  });

  it("rehydrates a keyless self-hosted route without touching credentials", async () => {
    setLoadedConfig({
      projects: [],
      ai: { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1" },
    });
    const env = {};
    const resolved = await applyConfiguredModelRoute("pi", env);
    expect(resolved?.route.baseUrl).toBe("http://gpu-host:8000/v1");
    expect(env).toEqual({});
  });

  it("leaves a local-subscription route entirely to machine-wide agent logins", async () => {
    setLoadedConfig({ projects: [], ai: { mode: "local", provider: "local" } });
    const env = {};
    await expect(applyConfiguredModelRoute("codex", env)).resolves.toBeUndefined();
    await expect(applyConfiguredModelRoute("claude-agent-sdk", env)).resolves.toBeUndefined();
    expect(env).toEqual({});
  });

  it("ignores a persisted route that is incompatible with the requested harness", async () => {
    setLoadedConfig({
      projects: [],
      ai: { mode: "direct", provider: "openai", apiKeyEnv: "MY_OPENAI_KEY" },
    });
    const env = { MY_OPENAI_KEY: "secret" };
    await expect(applyConfiguredModelRoute("claude-agent-sdk", env)).resolves.toBeUndefined();
    expect(env).toEqual({ MY_OPENAI_KEY: "secret" });
  });
});

describe("assertAgentCredential", () => {
  let saved: Record<string, string | undefined>;
  let emptyClaudeHome: string;
  let emptyCodexHome: string;
  let emptyPathDir: string;
  beforeEach(() => {
    saved = {
      ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      MARTIAN_API_KEY: process.env.MARTIAN_API_KEY,
      CLAUDE_HOME: process.env.CLAUDE_HOME,
      CODEX_HOME: process.env.CODEX_HOME,
      PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
      PATH: process.env.PATH,
    };
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.MARTIAN_API_KEY;
    // Point CLAUDE_HOME / CODEX_HOME and PATH at empty tmp dirs so the
    // suite is hermetic — the dev running tests may have a real
    // ~/.codex/auth.json or `claude` on $PATH, which would cause
    // "no token" tests to incorrectly pass.
    emptyClaudeHome = mkdtempSync(join(tmpdir(), "deepsec-claude-home-"));
    emptyCodexHome = mkdtempSync(join(tmpdir(), "deepsec-codex-home-"));
    emptyPathDir = mkdtempSync(join(tmpdir(), "deepsec-empty-path-"));
    process.env.CLAUDE_HOME = emptyClaudeHome;
    process.env.CODEX_HOME = emptyCodexHome;
    process.env.PI_CODING_AGENT_DIR = join(emptyCodexHome, "pi-agent");
    mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
    process.env.PATH = emptyPathDir;
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(emptyClaudeHome, { recursive: true, force: true });
    rmSync(emptyCodexHome, { recursive: true, force: true });
    rmSync(emptyPathDir, { recursive: true, force: true });
    setLoadedConfig({ projects: [] });
  });

  it("passes for claude-agent-sdk when ANTHROPIC_AUTH_TOKEN is set", () => {
    process.env.ANTHROPIC_AUTH_TOKEN = "x";
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
  });

  it("passes for direct Anthropic when ANTHROPIC_API_KEY is set", () => {
    process.env.ANTHROPIC_API_KEY = "x";
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
  });

  it("throws actionable message for claude-agent-sdk when no token and no claude CLI", () => {
    expect(() => assertAgentCredential("claude-agent-sdk")).toThrow(/--agent claude/);
    expect(() => assertAgentCredential("claude-agent-sdk")).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => assertAgentCredential("claude-agent-sdk")).toThrow(/dist\/docs\/model-access\.md/);
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow(/https?:/);
  });

  it("passes for claude-agent-sdk when `claude` is on PATH (subscription mode)", () => {
    writeFileSync(join(emptyPathDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
  });

  it("passes for codex when OPENAI_API_KEY is set", () => {
    process.env.OPENAI_API_KEY = "x";
    expect(() => assertAgentCredential("codex")).not.toThrow();
  });

  it("passes for codex when only an ANTHROPIC bearer token is set", () => {
    process.env.ANTHROPIC_AUTH_TOKEN = "x";
    expect(() => assertAgentCredential("codex")).not.toThrow();
  });

  it("passes for codex when ~/.codex/auth.json exists (subscription mode)", () => {
    writeFileSync(join(emptyCodexHome, "auth.json"), "{}");
    expect(() => assertAgentCredential("codex")).not.toThrow();
  });

  it("does not let claude subscription unlock codex", () => {
    writeFileSync(join(emptyPathDir, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    // No codex auth.json → still throws.
    expect(() => assertAgentCredential("codex")).toThrow(/OPENAI_API_KEY/);
  });

  it("skips the credential check for custom plugin agents", () => {
    // Tests use this so a stub agent registered via plugins[] doesn't
    // require fake ANTHROPIC_AUTH_TOKEN env vars.
    expect(() => assertAgentCredential("stub")).not.toThrow();
    expect(() => assertAgentCredential("anything-else")).not.toThrow();
  });

  it("skips all env-var checks when the configured route is local subscriptions", () => {
    setLoadedConfig({ projects: [], ai: { mode: "local", provider: "local" } });
    // Nothing set anywhere — no env vars, no CLI on PATH, no auth.json.
    expect(() => assertAgentCredential("claude-agent-sdk")).not.toThrow();
    expect(() => assertAgentCredential("codex")).not.toThrow();
    expect(() => assertAgentCredential("pi")).not.toThrow();
  });

  it("passes for pi when a custom --ai-api-key-env is set", () => {
    process.env.MARTIAN_API_KEY = "martian-key";
    expect(() => assertAgentCredential("pi", { aiApiKeyEnv: "MARTIAN_API_KEY" })).not.toThrow();
  });

  it("passes for pi against a keyless self-hosted endpoint", () => {
    expect(() => assertAgentCredential("pi")).toThrow(/--model-auth custom/);
    expect(() =>
      assertAgentCredential("pi", { aiBaseUrl: "http://gpu-host:8000/v1" }),
    ).not.toThrow();
    setLoadedConfig({
      projects: [],
      ai: { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1" },
    });
    expect(() => assertAgentCredential("pi")).not.toThrow();
  });

  it("passes for pi when local Pi auth exists", () => {
    const piHome = process.env.PI_CODING_AGENT_DIR!;
    writeFileSync(join(piHome, "auth.json"), "{}");
    expect(() => assertAgentCredential("pi")).not.toThrow();
  });
});
