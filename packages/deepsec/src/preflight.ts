// Preflight checks run before we construct agent SDKs.
//
// When env vars are missing, the failure otherwise surfaces deep in
// upstream code ("API key not found" with no hint about where to set it),
// so we trade a few lines for a clear message up front.

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { getConfig } from "@deepsec/core";
import {
  applyResolvedModelRoute,
  type ModelRoute,
  modelRouteCompatibilityError,
  type ResolvedModelRoute,
  resolveModelRoute,
} from "./auth/model-route.js";

const SETUP_DOC = "node_modules/deepsec/dist/docs/model-access.md";

/**
 * Expand only the explicitly selected model route.
 */
export async function applySelectedModelRoute(
  route: ModelRoute,
  agentType: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedModelRoute> {
  const resolved = await resolveModelRoute(route, { agentType, env });
  applyResolvedModelRoute(resolved, env);
  return resolved;
}

/** Rehydrate the non-secret model route persisted by one-shot setup. */
export async function applyConfiguredModelRoute(
  agentType: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedModelRoute | undefined> {
  const route = getConfig()?.ai as ModelRoute | undefined;
  if (!route) return undefined;
  // A persisted route is a default, not an explicit command-line request.
  // Preserve the pre-onboarding behavior for cross-agent invocations by
  // falling back to that harness's normal credential discovery.
  if (modelRouteCompatibilityError(route, agentType)) return undefined;
  // Local model auth comes from the machine-wide claude/codex/pi login.
  if (route.mode === "local") return undefined;
  return applySelectedModelRoute(route, agentType, env);
}

function isCodex(agentType: string | undefined): boolean {
  return agentType === "codex";
}

function isPi(agentType: string | undefined): boolean {
  return agentType === "pi";
}

/**
 * Walk `$PATH` looking for a binary. Used as a positive signal that an
 * agent CLI (`claude`, `codex`) is set up on this host — if it's
 * installed, the user almost certainly logged in too, and the SDK will
 * use whatever auth that CLI manages (Keychain on macOS, file on Linux,
 * OAuth token env var, etc.). If they happen to be installed but not
 * logged in, the SDK errors clearly at first call — better than us
 * pre-blocking with a verbose pile of options.
 *
 * Synchronous PATH walk is cheap enough for preflight; using `execSync`
 * would also work but adds a fork.
 */
function whichSync(bin: string): boolean {
  const pathEnv = process.env.PATH || "";
  const sep = process.platform === "win32" ? ";" : ":";
  for (const dir of pathEnv.split(sep)) {
    if (!dir) continue;
    if (existsSync(join(dir, bin))) return true;
    if (process.platform === "win32") {
      if (existsSync(join(dir, `${bin}.exe`))) return true;
      if (existsSync(join(dir, `${bin}.cmd`))) return true;
    }
  }
  return false;
}

/**
 * "Likely to just work" signal for the Claude subscription path. The
 * Claude Agent SDK spawns the `claude` CLI as a subprocess; if that
 * binary is on PATH the SDK can use whatever auth it manages (Keychain
 * on macOS, ~/.claude/.credentials.json on Linux, CLAUDE_CODE_OAUTH_TOKEN
 * env var). We don't try to verify the user is actually logged in — if
 * not, the SDK's own error at first call is clearer than ours.
 */
function hasLocalClaudeAgent(): boolean {
  return whichSync("claude");
}

/**
 * Same idea for Codex, but stricter: codex-sdk.ts mirrors the user's
 * `auth.json` into a per-invocation tempdir, so we need that file to
 * actually exist. `which codex` alone isn't enough — a logged-out
 * codex CLI would fall through to API-key mode without a key and 401. Honors `CODEX_HOME`.
 */
function hasLocalCodexAgent(): boolean {
  const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
  return existsSync(join(codexHome, "auth.json"));
}

function hasLocalPiAgent(): boolean {
  const piHome = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  return existsSync(join(piHome, "auth.json"));
}

// Built-in backends we know how to credential-check. Agents registered
// via plugins (deepsec.config.ts → plugins: [{ agents: [...] }]) handle
// their own credential resolution, so we skip the check for anything
// other than these.
const KNOWN_BACKENDS = new Set<string>(["claude-agent-sdk", "codex", "pi"]);

/**
 * Verify this host has an AI credential the chosen agent can use. Throws
 * with a concrete pointer at .env.local when it doesn't.
 *
 * Skipped for plugin-supplied agents (`agentType` not in `KNOWN_BACKENDS`):
 * those backends own their credential story. Tests use this to plug in a
 * stub agent without setting fake env vars.
 */
export function assertAgentCredential(
  agentType: string | undefined,
  options: { aiApiKeyEnv?: string; aiBaseUrl?: string; modelRoute?: ModelRoute } = {},
): void {
  if (agentType !== undefined && !KNOWN_BACKENDS.has(agentType)) return;

  // A local-subscription route is the user saying "claude/codex are set up
  // machine-wide": skip the env-var checks and let the agent SDK error
  // clearly at first call if the login is actually missing.
  const selectedRoute = options.modelRoute ?? (getConfig()?.ai as ModelRoute | undefined);
  if (selectedRoute?.mode === "local") return;
  // A keyless custom route (self-hosted server without auth) needs no credential.
  if (selectedRoute?.mode === "custom" && !selectedRoute.apiKeyEnv && agentType === "pi") return;
  if (isPi(agentType) && options.aiBaseUrl && !options.aiApiKeyEnv) return;

  const anthropic = process.env.ANTHROPIC_AUTH_TOKEN;
  const anthropicApi = process.env.ANTHROPIC_API_KEY;
  const openai = process.env.OPENAI_API_KEY;
  const custom = options.aiApiKeyEnv ? process.env[options.aiApiKeyEnv] : undefined;

  // A selected route has already made precedence explicit.
  if (options.modelRoute) {
    const keyEnv =
      options.modelRoute.apiKeyEnv ??
      (options.modelRoute.provider === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY");
    if (process.env[keyEnv]) return;
    throw new Error(`Selected ${options.modelRoute.provider} model route requires ${keyEnv}`);
  }

  if (isCodex(agentType)) {
    if (openai || anthropic) return;
    if (hasLocalCodexAgent()) return;
    throw new Error(
      `Missing AI credentials for --agent codex.\n` +
        `\n` +
        `  Add to .env.local:    OPENAI_API_KEY=…   (or run \`codex login\`)\n` +
        `  Setup: ${SETUP_DOC}`,
    );
  }

  if (isPi(agentType)) {
    if (custom || anthropic || anthropicApi || openai || hasLocalPiAgent()) return;
    const customHint = options.aiApiKeyEnv
      ? `, or set ${options.aiApiKeyEnv}=… for the selected --ai-api-key-env`
      : "";
    throw new Error(
      `Missing AI credentials for --agent pi.\n` +
        `\n` +
        `  Add to .env.local:    OPENAI_API_KEY=…${customHint}\n` +
        `  Or select a self-hosted endpoint: --model-auth custom --ai-base-url <url>\n` +
        `  Setup: ${SETUP_DOC}`,
    );
  }

  if (anthropic || anthropicApi) return;
  if (hasLocalClaudeAgent()) return;
  const displayAgent =
    agentType === "claude-agent-sdk" || agentType === undefined ? "claude" : agentType;
  throw new Error(
    `Missing AI credentials for --agent ${displayAgent}.\n` +
      `\n` +
      `  Add to .env.local:    ANTHROPIC_API_KEY=…   (or run \`claude login\`)\n` +
      `  Setup: ${SETUP_DOC}`,
  );
}
