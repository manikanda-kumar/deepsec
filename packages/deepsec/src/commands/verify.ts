import path from "node:path";
import type { Severity } from "@deepsec/core";
import { getConfig, getConfigPath, readProjectConfig } from "@deepsec/core";
import { verify } from "@deepsec/processor";
import { buildAgentConfig } from "../agent-config.js";
import { defaultModelForAgent } from "../agent-defaults.js";
import { BOLD, CYAN, DIM, GREEN, RED, RESET, YELLOW } from "../formatters.js";
import { applyConfiguredModelRoute, assertAgentCredential } from "../preflight.js";
import { resolveAgentType } from "../resolve-agent-type.js";
import { resolveProjectId } from "../resolve-project-id.js";

export async function verifyCommand(opts: {
  projectId?: string;
  target?: string;
  evidenceOnly?: boolean;
  nucleiTemplates?: string;
  nucleiBin?: string;
  agent?: string;
  model?: string;
  maxTurns?: number;
  thinkingLevel?: string;
  aiProvider?: string;
  aiBaseUrl?: string;
  aiApiKeyEnv?: string;
  aiHeader?: string[];
  minSeverity?: string;
  force?: boolean;
  limit?: number;
  filter?: string;
  onlySlugs?: string;
  root?: string;
}) {
  const projectId = resolveProjectId(opts.projectId);
  readProjectConfig(projectId);
  const verifyConfig = getConfig()?.verify;
  const allowedHosts = verifyConfig?.allowedHosts ?? [];
  const targetUrl = opts.target ?? verifyConfig?.targetUrl;
  const runPocs = !opts.evidenceOnly && Boolean(targetUrl);

  // CLI paths are relative to the cwd; config paths to the config file.
  const configDir = path.dirname(getConfigPath() ?? path.join(process.cwd(), "x"));
  const nucleiTemplates = opts.nucleiTemplates
    ? path.resolve(opts.nucleiTemplates)
    : verifyConfig?.nuclei?.templates
      ? path.resolve(configDir, verifyConfig.nuclei.templates)
      : undefined;
  const nucleiBin = opts.nucleiBin ?? verifyConfig?.nuclei?.bin ?? "nuclei";
  const nuclei =
    runPocs && nucleiTemplates ? { templates: nucleiTemplates, bin: nucleiBin } : undefined;

  if (targetUrl && !opts.evidenceOnly && allowedHosts.length === 0) {
    throw new Error(
      "verify.allowedHosts is empty in deepsec.config.ts. List the staging host before a PoC can reach it.",
    );
  }

  const agentType = resolveAgentType(opts.agent);
  const model = opts.model ?? defaultModelForAgent(agentType);
  let agentConfig: Record<string, unknown> = {};
  if (runPocs) {
    const resolvedRoute =
      !opts.aiApiKeyEnv && !opts.aiBaseUrl ? await applyConfiguredModelRoute(agentType) : undefined;
    agentConfig = buildAgentConfig({
      ...opts,
      agentType,
      model,
      modelRoute: resolvedRoute?.route,
    });
    assertAgentCredential(agentType, { aiApiKeyEnv: opts.aiApiKeyEnv, aiBaseUrl: opts.aiBaseUrl });
  }

  console.log(`${BOLD}Verifying${RESET} findings for project ${BOLD}${projectId}${RESET}`);
  if (runPocs) {
    console.log(`  PoC target: ${targetUrl} (allowlist: ${allowedHosts.join(", ")})`);
    console.log(`  Agent: ${agentType} (${model})`);
    if (nuclei) console.log(`  Nuclei: ${nuclei.bin} with templates ${nuclei.templates}`);
  } else {
    console.log(`  ${DIM}Evidence checks only (no --target or verify.targetUrl)${RESET}`);
  }
  console.log();

  const result = await verify({
    projectId,
    agentType,
    config: agentConfig,
    allowedHosts,
    targetUrl,
    evidenceOnly: opts.evidenceOnly,
    minSeverity: opts.minSeverity as Severity | undefined,
    force: opts.force,
    limit: opts.limit,
    filter: opts.filter,
    onlySlugs: opts.onlySlugs
      ?.split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    rootPathOverride: opts.root,
    nuclei,
    onProgress(p) {
      if (p.type === "finding_started") console.log(`${BOLD}${p.message}${RESET}`);
      else console.log(`  ${DIM}${p.message}${RESET}`);
    },
  });

  console.log();
  console.log(`${GREEN}Verification complete.${RESET} Run: ${BOLD}${result.runId}${RESET}`);
  console.log(
    `  ${GREEN}Confirmed: ${result.confirmed}${RESET}  ${YELLOW}Unproven: ${result.unproven}${RESET}  ${RED}Evidence missing: ${result.evidenceMissing}${RESET}  ${CYAN}Evidence present: ${result.evidencePresent}${RESET}  ${DIM}Skipped: ${result.skipped}${RESET}`,
  );
  if (result.nuclei) {
    const { hits, unmatched, blocked } = result.nuclei;
    console.log(
      `  Nuclei: ${hits} hit(s), ${hits - unmatched.length} matched a finding${blocked.length ? `, ${blocked.length} request(s) blocked` : ""}`,
    );
    for (const b of blocked) console.log(`    ${DIM}blocked: ${b}${RESET}`);
    if (unmatched.length > 0) {
      console.log(
        `  ${YELLOW}Nuclei hits with no matching finding (review these by hand):${RESET}`,
      );
      for (const h of unmatched) {
        console.log(`    ${h.severity.toUpperCase()} ${h.templateId} ${DIM}${h.matchedAt}${RESET}`);
      }
    }
  }
}
