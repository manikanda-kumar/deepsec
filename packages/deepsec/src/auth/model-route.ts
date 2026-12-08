export type ModelAuthMode = "direct" | "custom" | "local";
export type CredentialHeaderScheme = "bearer" | "raw";

export interface ModelRoute {
  mode: ModelAuthMode;
  provider: string;
  apiKeyEnv?: string;
  baseUrl?: string;
  /** Custom routes only. Defaults to `authorization: Bearer` when apiKeyEnv is set. Contains no secret. */
  credentialHeader?: { name: string; scheme: CredentialHeaderScheme };
  /** Backward-compatible flat spelling used by early config scaffolds. */
  authHeader?: string;
  authScheme?: CredentialHeaderScheme;
}

export interface ResolvedModelRoute {
  route: ModelRoute;
  /** Absent for keyless custom endpoints, such as a local vLLM or llama.cpp server. */
  credentialEnv?: string;
  /** Host-side only. Never serialize this result into setup state. */
  credential?: string;
  environment: Record<string, string>;
  /** The header that carries the credential, when there is one. */
  authHeader?: { name: string; value: string };
}

export interface ResolveModelRouteOptions {
  agentType: string;
  env?: NodeJS.ProcessEnv;
}

const DEFAULTS: Record<string, { env: string; baseUrl: string }> = {
  anthropic: {
    env: "ANTHROPIC_API_KEY",
    baseUrl: "https://api.anthropic.com",
  },
  openai: {
    env: "OPENAI_API_KEY",
    baseUrl: "https://api.openai.com/v1",
  },
};

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function checkedUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL`);
  }
  // Plain http is allowed: self-hosted model servers on a private network
  // usually run without TLS.
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`${label} must use http or https`);
  }
  if (url.username || url.password) throw new Error(`${label} must not contain credentials`);
  return url;
}

export function modelRouteCompatibilityError(
  route: ModelRoute,
  agentType: string,
): string | undefined {
  if (route.mode === "custom" && agentType !== "pi") {
    return `Custom model routes require --agent pi (received ${agentType})`;
  }
  if (route.mode === "direct" && route.provider === "anthropic" && agentType === "codex") {
    return "Direct Anthropic credentials are not compatible with --agent codex";
  }
  if (route.mode === "direct" && route.provider === "openai" && agentType === "claude-agent-sdk") {
    return "Direct OpenAI credentials are not compatible with --agent claude";
  }
  return undefined;
}

function assertCompatible(route: ModelRoute, agentType: string): void {
  const error = modelRouteCompatibilityError(route, agentType);
  if (error) throw new Error(error);
}

export function defaultCredentialHeaderScheme(name: string): CredentialHeaderScheme {
  return name.toLowerCase() === "authorization" ? "bearer" : "raw";
}

function headerValue(scheme: CredentialHeaderScheme, credential: string): string {
  return scheme === "bearer" ? `Bearer ${credential}` : credential;
}

export async function resolveModelRoute(
  route: ModelRoute,
  options: ResolveModelRouteOptions,
): Promise<ResolvedModelRoute> {
  const env = options.env ?? process.env;
  assertCompatible(route, options.agentType);

  if (route.mode === "local") {
    // Local subscriptions delegate auth to the machine-wide claude/codex/pi
    // login. There is no env var to read, so this route can never be
    // resolved — callers must short-circuit before here.
    throw new Error(
      "Local-subscription model routes rely on machine-wide agent logins and have no credential to resolve",
    );
  }

  if (route.mode === "direct") {
    const defaults = DEFAULTS[route.provider];
    if (!defaults) throw new Error(`Unsupported direct model provider: ${route.provider}`);
    const credentialEnv = route.apiKeyEnv ?? defaults.env;
    const credential = env[credentialEnv];
    if (!credential) throw new Error(`Selected ${route.provider} route requires ${credentialEnv}`);
    const baseUrl = route.baseUrl ?? defaults.baseUrl;
    checkedUrl(baseUrl, "AI base URL");
    const isAnthropic = route.provider === "anthropic";
    return {
      route: { ...route, apiKeyEnv: credentialEnv, baseUrl },
      credentialEnv,
      credential,
      environment: isAnthropic
        ? { ANTHROPIC_API_KEY: credential, ANTHROPIC_BASE_URL: baseUrl }
        : { OPENAI_API_KEY: credential, OPENAI_BASE_URL: baseUrl },
      authHeader: isAnthropic
        ? { name: "x-api-key", value: credential }
        : { name: "authorization", value: `Bearer ${credential}` },
    };
  }

  if (!route.baseUrl) throw new Error("Custom model routes require a baseUrl");
  checkedUrl(route.baseUrl, "Custom AI base URL");
  const credentialEnv = route.apiKeyEnv;
  if (!credentialEnv) return { route, environment: {} };
  if (!ENV_NAME.test(credentialEnv)) {
    throw new Error("Custom model routes require a valid apiKeyEnv");
  }
  const credentialHeader = customCredentialHeader(route);
  if (!/^[A-Za-z0-9-]+$/.test(credentialHeader.name)) {
    throw new Error("Custom model routes require a valid credentialHeader name");
  }
  const credential = env[credentialEnv];
  if (!credential) throw new Error(`Selected custom route requires ${credentialEnv}`);
  return {
    route,
    credentialEnv,
    credential,
    environment: { [credentialEnv]: credential },
    authHeader: {
      name: credentialHeader.name.toLowerCase(),
      value: headerValue(credentialHeader.scheme, credential),
    },
  };
}

/** The header a custom route sends its credential in. */
export function customCredentialHeader(route: ModelRoute): {
  name: string;
  scheme: CredentialHeaderScheme;
} {
  if (route.credentialHeader) return route.credentialHeader;
  if (route.authHeader) {
    return {
      name: route.authHeader,
      scheme: route.authScheme ?? defaultCredentialHeaderScheme(route.authHeader),
    };
  }
  return { name: "authorization", scheme: "bearer" };
}

export function applyResolvedModelRoute(
  resolved: ResolvedModelRoute,
  env: NodeJS.ProcessEnv = process.env,
): void {
  // Claude's direct API-key mode and bearer-token mode are mutually
  // exclusive. Drop an ambient bearer token so Claude Code cannot prefer it
  // over an explicitly selected direct route.
  if (resolved.route.mode === "direct" && resolved.route.provider === "anthropic") {
    delete env.ANTHROPIC_AUTH_TOKEN;
  }
  for (const [name, value] of Object.entries(resolved.environment)) env[name] = value;
}

export type ModelRouteVerifier = (route: ResolvedModelRoute) => Promise<void>;

function modelsEndpoint(route: ResolvedModelRoute): URL {
  if (route.route.provider === "anthropic")
    return new URL("/v1/models?limit=1", route.route.baseUrl);
  const base = new URL(route.route.baseUrl!);
  base.pathname = `${base.pathname.replace(/\/$/, "")}/models`;
  base.search = "";
  return base;
}

/** Cheap capability request (`GET <baseUrl>/models`) used by onboarding. */
export async function verifyModelRouteWithFetch(
  route: ResolvedModelRoute,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const endpoint = modelsEndpoint(route);
  const headers: Record<string, string> = route.authHeader
    ? { [route.authHeader.name]: route.authHeader.value }
    : {};
  if (route.route.provider === "anthropic") headers["anthropic-version"] = "2023-06-01";
  let response: Response;
  try {
    response = await fetchImpl(endpoint, {
      method: "GET",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error: any) {
    throw new Error(`Model route verification failed: ${error?.message ?? error}`);
  }
  if (!response.ok) {
    throw new Error(`Model route verification failed with HTTP ${response.status}`);
  }
}

/** Verification is injected so unit tests and provider adapters remain hermetic. */
export async function verifyModelRoute(
  route: ResolvedModelRoute,
  verifier: ModelRouteVerifier,
): Promise<void> {
  await verifier(route);
}
