import {
  applyResolvedModelRoute,
  type ModelRoute,
  type ModelRouteVerifier,
  type ResolvedModelRoute,
  resolveModelRoute,
  verifyModelRouteWithFetch,
} from "./model-route.js";

export interface ConnectionVerificationCheckpoint {
  route: ModelRoute;
  agentTypes: string[];
  modelVerifiedAt: string;
}

export interface LoginResult {
  modelAuth: ModelRoute;
  agentTypes: string[];
  modelRouteVerified: boolean;
  verification: ConnectionVerificationCheckpoint;
}

export interface EnsureConnectedWorkspaceDependencies {
  resolveRoute?: typeof resolveModelRoute;
  verifyModelRoute?: ModelRouteVerifier;
  now?: () => Date;
}

export interface EnsureConnectedWorkspaceOptions {
  modelRoute: ModelRoute;
  agentTypes: string[];
  env?: NodeJS.ProcessEnv;
  previous?: ConnectionVerificationCheckpoint;
  verificationTtlMs?: number;
  dependencies?: EnsureConnectedWorkspaceDependencies;
}

function sameRoute(left: ModelRoute, right: ModelRoute): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function fresh(at: string, now: Date, ttl: number): boolean {
  const timestamp = Date.parse(at);
  return (
    Number.isFinite(timestamp) && now.getTime() - timestamp >= 0 && now.getTime() - timestamp < ttl
  );
}

function canReuseModel(
  previous: ConnectionVerificationCheckpoint | undefined,
  route: ModelRoute,
  agents: string[],
  now: Date,
  ttl: number,
): boolean {
  return Boolean(
    previous &&
      sameRoute(previous.route, route) &&
      JSON.stringify(previous.agentTypes) === JSON.stringify(agents) &&
      fresh(previous.modelVerifiedAt, now, ttl),
  );
}

/** Resolve and verify the explicit model route. Talks only to the route's own endpoint. */
export async function ensureConnectedWorkspace(
  options: EnsureConnectedWorkspaceOptions,
): Promise<LoginResult> {
  if (options.agentTypes.length === 0) throw new Error("At least one model agent is required");
  const env = options.env ?? process.env;
  const deps = options.dependencies ?? {};
  const now = (deps.now ?? (() => new Date()))();
  const ttl = options.verificationTtlMs ?? 24 * 60 * 60 * 1000;

  if (options.modelRoute.mode === "local") {
    // Local subscriptions delegate model auth to the machine-wide
    // claude/codex/pi logins; there is nothing to resolve or verify here.
    return {
      modelAuth: options.modelRoute,
      agentTypes: [...options.agentTypes],
      modelRouteVerified: false,
      verification: {
        route: options.modelRoute,
        agentTypes: [...options.agentTypes],
        modelVerifiedAt: now.toISOString(),
      },
    };
  }

  const resolvedRoutes: ResolvedModelRoute[] = [];
  for (const agentType of options.agentTypes) {
    const resolved = await (deps.resolveRoute ?? resolveModelRoute)(options.modelRoute, {
      agentType,
      env,
    });
    resolvedRoutes.push(resolved);
    applyResolvedModelRoute(resolved, env);
  }

  const normalizedRoute = resolvedRoutes[0].route;
  const reuseModel = canReuseModel(options.previous, normalizedRoute, options.agentTypes, now, ttl);
  if (!reuseModel) {
    for (const resolved of resolvedRoutes) {
      await (deps.verifyModelRoute ?? verifyModelRouteWithFetch)(resolved);
    }
  }

  return {
    modelAuth: normalizedRoute,
    agentTypes: [...options.agentTypes],
    modelRouteVerified: true,
    verification: {
      route: normalizedRoute,
      agentTypes: [...options.agentTypes],
      modelVerifiedAt: reuseModel ? options.previous!.modelVerifiedAt : now.toISOString(),
    },
  };
}
