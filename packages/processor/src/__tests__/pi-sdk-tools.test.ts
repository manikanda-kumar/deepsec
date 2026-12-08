import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureProviderOverrides,
  createPiReadOnlyToolDefinitions,
  resolvePiModelWithCustomEndpoint,
} from "../agents/pi-sdk.js";

/**
 * Registry backed by a fresh ModelRuntime with no persisted auth and no
 * models.json — only pi's built-in provider catalogs. Replaces the
 * pre-0.81 `ModelRegistry.inMemory(AuthStorage.inMemory())`.
 */
async function freshRegistry(): Promise<ModelRegistry> {
  const tmp = mkdtempSync(path.join(tmpdir(), "deepsec-pi-auth-"));
  const runtime = await ModelRuntime.create({
    authPath: path.join(tmp, "auth.json"),
    modelsPath: null,
  });
  return new ModelRegistry(runtime);
}

describe("Pi read-only tools", () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "deepsec-pi-root-"));
    outside = path.join(mkdtempSync(path.join(tmpdir(), "deepsec-pi-outside-")), "secret.txt");
    writeFileSync(path.join(root, "inside.ts"), "export const ok = true;\n");
    writeFileSync(outside, "do not read me\n");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(path.dirname(outside), { recursive: true, force: true });
  });

  function tool(name: string) {
    const found = createPiReadOnlyToolDefinitions(root).find((t) => t.name === name);
    if (!found) throw new Error(`missing tool ${name}`);
    return found as any;
  }

  it("allows reads inside the project root", async () => {
    const result = await tool("read").execute("read-1", { path: "inside.ts" });
    expect(result.content[0].text).toContain("export const ok");
  });

  it("rejects reads outside the project root", async () => {
    await expect(tool("read").execute("read-1", { path: outside })).rejects.toThrow(
      /Path escapes project root/,
    );
  });

  it("implements find without relying on external fd downloads", async () => {
    const result = await tool("find").execute("find-1", { pattern: "*.ts" });
    expect(result.content[0].text).toContain("inside.ts");
  });
});

describe("Pi model resolution", () => {
  const KEYS = [
    "OPENAI_API_KEY",
    "OPENAI_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "ACME_MODEL_KEY",
  ] as const;
  const originalEnv = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    for (const key of KEYS) {
      const value = originalEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.fetch = originalFetch;
  });

  function failOnFetch(): () => boolean {
    let called = false;
    globalThis.fetch = async () => {
      called = true;
      return new Response("{}", { status: 200 });
    };
    return () => called;
  }

  it("registers an unknown model on a self-hosted base URL as an OpenAI chat-completions model", async () => {
    const fetched = failOnFetch();
    const registry = await freshRegistry();
    const cfg = { aiProvider: "local", aiBaseUrl: "http://gpu-host:8000/v1" };
    configureProviderOverrides(registry, cfg);
    const model = await resolvePiModelWithCustomEndpoint(registry, "local/glm-5.3-flash", cfg);

    expect(model.provider).toBe("local");
    expect(model.id).toBe("glm-5.3-flash");
    expect(model.baseUrl).toBe("http://gpu-host:8000/v1");
    expect(model.api).toBe("openai-completions");
    expect(model.compat).toMatchObject({
      supportsDeveloperRole: false,
      supportsReasoningEffort: false,
      maxTokensField: "max_tokens",
    });
    // Keyless servers still resolve: pi needs some credential to send.
    expect(registry.hasConfiguredAuth(model)).toBe(true);
    expect(fetched()).toBe(false);
  });

  it("uses the slug prefix as the provider when --ai-provider is absent", async () => {
    const registry = await freshRegistry();
    const model = await resolvePiModelWithCustomEndpoint(registry, "vllm/my-model", {
      aiBaseUrl: "http://localhost:8000/v1",
    });
    expect(`${model.provider}/${model.id}`).toBe("vllm/my-model");
    expect(model.baseUrl).toBe("http://localhost:8000/v1");
  });

  it("keeps the catalog definition for a known model behind a custom base URL", async () => {
    const registry = await freshRegistry();
    const cfg = { aiProvider: "openai", aiBaseUrl: "https://proxy.internal/v1" };
    configureProviderOverrides(registry, cfg);
    const model = await resolvePiModelWithCustomEndpoint(registry, "openai/gpt-5.5", cfg);
    expect(model.provider).toBe("openai");
    expect(model.api).not.toBe("openai-completions");
    expect(model.baseUrl).toBe("https://proxy.internal/v1");
  });

  it("rejects an unknown model without a custom base URL instead of guessing an endpoint", async () => {
    const fetched = failOnFetch();
    const registry = await freshRegistry();
    await expect(
      resolvePiModelWithCustomEndpoint(registry, "acme/nonexistent-model-1", {
        aiProvider: "acme",
      }),
    ).rejects.toThrow(/Pi model not found: acme\/nonexistent-model-1/);
    expect(fetched()).toBe(false);
  });

  it("configures a persisted custom provider base URL and credential header", async () => {
    process.env.ACME_MODEL_KEY = "secret";
    const registry = await freshRegistry();
    configureProviderOverrides(registry, {
      aiProvider: "acme",
      aiBaseUrl: "https://models.acme.test/v1",
      aiApiKeyEnv: "ACME_MODEL_KEY",
      aiCredentialHeader: { name: "x-api-key", scheme: "raw" },
    });
    expect(registry.getRegisteredProviderConfig("acme")).toMatchObject({
      baseUrl: "https://models.acme.test/v1",
      headers: { "x-api-key": "secret" },
    });
  });
});
