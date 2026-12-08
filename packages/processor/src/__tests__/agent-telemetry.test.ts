import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildClaudeEnv } from "../agents/claude-agent-sdk.js";
import { buildCodexInvocation } from "../agents/codex-sdk.js";

// Enterprise guarantee: the agent runtimes talk only to the configured model
// endpoint. These pin the switches that turn off their own telemetry.

describe("Claude Code child environment", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("disables telemetry, error reporting, and update checks even if the host env re-enables them", () => {
    vi.stubEnv("DISABLE_TELEMETRY", "0");
    vi.stubEnv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "");
    const env = buildClaudeEnv();
    expect(env).toMatchObject({
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_ERROR_REPORTING: "1",
      DISABLE_AUTOUPDATER: "1",
    });
  });
});

describe("Codex invocation config", () => {
  const created: string[] = [];

  beforeEach(() => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "deepsec-codex-telemetry-"));
    created.push(home);
    vi.stubEnv("CODEX_HOME", home);
    vi.stubEnv("OPENAI_API_KEY", "sk-test");
    vi.stubEnv("OPENAI_BASE_URL", "http://gpu-host:8000/v1");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("turns off analytics, feedback, update checks, and every OTEL exporter", () => {
    const invocation = buildCodexInvocation(undefined);
    created.push(invocation.codexHome);
    const config = invocation.options.config as Record<string, any>;
    expect(config.analytics).toEqual({ enabled: false });
    expect(config.feedback).toEqual({ enabled: false });
    expect(config.check_for_update_on_startup).toBe(false);
    expect(config.otel).toEqual({
      exporter: "none",
      trace_exporter: "none",
      metrics_exporter: "none",
    });
    const provider = config.model_providers[config.model_provider];
    expect(provider.base_url).toBe("http://gpu-host:8000/v1");
    expect(provider.http_headers).toBeUndefined();
  });
});
