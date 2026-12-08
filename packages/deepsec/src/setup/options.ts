import { defaultCredentialHeaderScheme, type ModelRoute } from "../auth/model-route.js";

export interface ModelRouteCliOptions {
  modelAuth?: "direct" | "custom" | "local";
  aiProvider?: string;
  aiApiKeyEnv?: string;
  aiBaseUrl?: string;
  aiCredentialHeader?: string;
  agent?: string;
}

export function modelRouteFromCli(options: ModelRouteCliOptions): ModelRoute {
  const mode =
    options.modelAuth ?? (options.aiBaseUrl && options.agent === "pi" ? "custom" : "local");
  if (mode !== "direct" && mode !== "custom" && mode !== "local") {
    throw new Error("--model-auth must be direct, custom, or local");
  }
  if (mode === "local") return { mode, provider: "local" };
  const provider =
    options.aiProvider ??
    (options.agent === "claude" || options.agent === "claude-agent-sdk"
      ? "anthropic"
      : options.agent === "codex"
        ? "openai"
        : undefined);
  if (!provider) throw new Error(`--model-auth ${mode} requires --ai-provider`);
  if (mode === "direct") {
    return {
      mode,
      provider,
      apiKeyEnv: options.aiApiKeyEnv,
      baseUrl: options.aiBaseUrl,
    };
  }
  if (!options.aiBaseUrl) throw new Error("--model-auth custom requires --ai-base-url");
  // Keyless endpoints (a local vLLM, llama.cpp, or Ollama server) need neither
  // --ai-api-key-env nor --ai-credential-header. With a key, the header
  // defaults to `authorization: Bearer <key>`.
  const route: ModelRoute = { mode, provider, baseUrl: options.aiBaseUrl };
  if (options.aiApiKeyEnv) route.apiKeyEnv = options.aiApiKeyEnv;
  if (options.aiCredentialHeader) {
    const [name, explicitScheme] = options.aiCredentialHeader.split(":");
    const scheme = explicitScheme ?? defaultCredentialHeaderScheme(name);
    if (scheme !== "bearer" && scheme !== "raw") {
      throw new Error("--ai-credential-header scheme must be bearer or raw");
    }
    route.credentialHeader = { name, scheme };
  }
  return route;
}
