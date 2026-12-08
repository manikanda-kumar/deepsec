// `verify` stage: turn model opinions into evidence.
//
// Two gates, cheapest first:
//   1. Offline evidence check (no model, no network). A finding that cites a
//      missing file or nonexistent lines is marked `evidence-missing`.
//   2. Optional PoC against an allowlisted target. The model plans requests;
//      deepsec sends them and confirms only on a signal it observed itself.
//   3. Optional nuclei scan of the same target, as a model-free second
//      opinion. It runs first so a broken setup fails before any model call.
// PoCs run one finding at a time so attack traffic never fans out.

import path from "node:path";
import type { FileRecord, Finding, Severity, Verification } from "@deepsec/core";
import {
  completeRun,
  createRunMeta,
  loadAllFileRecords,
  readProjectConfig,
  registerActiveRun,
  writeFileRecord,
  writeRunMeta,
} from "@deepsec/core";
import { assertUrlAllowed, parseAllowlist } from "./allowlist.js";
import { checkEvidence, evidenceMissing } from "./evidence.js";
import { correlateHits, type NucleiHit, type NucleiRun, runNuclei } from "./nuclei.js";
import { planPoc } from "./planner.js";
import { runPoc } from "./poc-runner.js";

const SEVERITY_ORDER: Record<Severity, number> = {
  CRITICAL: 0,
  HIGH: 1,
  MEDIUM: 2,
  HIGH_BUG: 3,
  BUG: 4,
  LOW: 5,
};

// Verdicts a human or the revalidator already settled; re-proving them wastes
// requests against the target.
const SETTLED = new Set(["accepted-risk", "duplicate"]);

export interface VerifyProgress {
  type: "finding_started" | "finding_complete" | "all_complete";
  message: string;
}

export interface VerifyResult {
  runId: string;
  checked: number;
  evidenceMissing: number;
  evidencePresent: number;
  confirmed: number;
  unproven: number;
  skipped: number;
  /** Present when nuclei ran. */
  nuclei?: {
    hits: number;
    /** Hits that paired with no finding: bugs the code review missed. */
    unmatched: NucleiHit[];
    blocked: string[];
  };
}

export async function verify(params: {
  projectId: string;
  agentType: string;
  config: Record<string, unknown>;
  /** Hosts from `verify.allowedHosts`. Empty means evidence checks only. */
  allowedHosts: string[];
  targetUrl?: string;
  evidenceOnly?: boolean;
  minSeverity?: Severity;
  force?: boolean;
  limit?: number;
  filter?: string;
  onlySlugs?: string[];
  rootPathOverride?: string;
  /** Run nuclei with these local templates against `targetUrl`. */
  nuclei?: { templates: string; bin: string };
  onProgress?: (progress: VerifyProgress) => void;
}): Promise<VerifyResult> {
  const emit = (p: VerifyProgress) => {
    try {
      params.onProgress?.(p);
    } catch {}
  };

  const project = readProjectConfig(params.projectId);
  const projectRoot = params.rootPathOverride
    ? path.resolve(params.rootPathOverride)
    : project.rootPath;

  // Fail before any model call if the target is off the allowlist.
  const entries = parseAllowlist(params.allowedHosts);
  const runPocs = !params.evidenceOnly && Boolean(params.targetUrl);
  if (runPocs) assertUrlAllowed(params.targetUrl!, entries);

  const model = runPocs ? ((params.config.model as string | undefined) ?? "default") : undefined;
  const meta = createRunMeta({
    projectId: params.projectId,
    rootPath: projectRoot,
    type: "verify",
    processorConfig: {
      agentType: runPocs ? params.agentType : "evidence-only",
      model: model ?? "none",
      modelConfig: {},
    },
  });
  writeRunMeta(meta);
  const unregister = registerActiveRun(params.projectId, meta.runId);

  const result: VerifyResult = {
    runId: meta.runId,
    checked: 0,
    evidenceMissing: 0,
    evidencePresent: 0,
    confirmed: 0,
    unproven: 0,
    skipped: 0,
  };

  try {
    const onlySet = params.onlySlugs?.length ? new Set(params.onlySlugs) : undefined;
    const work: { record: FileRecord; finding: Finding }[] = [];
    for (const record of loadAllFileRecords(params.projectId)) {
      if (params.filter && !record.filePath.startsWith(params.filter)) continue;
      for (const finding of record.findings) {
        if (!params.force && finding.verification) continue;
        if (finding.revalidation && SETTLED.has(finding.revalidation.verdict)) continue;
        if (
          params.minSeverity &&
          SEVERITY_ORDER[finding.severity] > SEVERITY_ORDER[params.minSeverity]
        )
          continue;
        if (onlySet && !onlySet.has(finding.vulnSlug)) continue;
        work.push({ record, finding });
      }
    }
    work.sort((a, b) => SEVERITY_ORDER[a.finding.severity] - SEVERITY_ORDER[b.finding.severity]);
    if (params.limit && work.length > params.limit) work.splice(params.limit);

    let nucleiRun: NucleiRun | undefined;
    const matchedHits = new Set<NucleiHit>();
    if (runPocs && params.nuclei) {
      emit({ type: "finding_started", message: `Running nuclei against ${params.targetUrl}` });
      nucleiRun = await runNuclei({
        bin: params.nuclei.bin,
        templates: params.nuclei.templates,
        targetUrl: params.targetUrl!,
        entries,
      });
      emit({
        type: "finding_complete",
        message: `nuclei: ${nucleiRun.hits.length} hit(s), ${nucleiRun.blocked.length} request(s) blocked by the allowlist`,
      });
    }

    for (const [i, { record, finding }] of work.entries()) {
      const label = `[${i + 1}/${work.length}] ${record.filePath}: ${finding.title}`;
      emit({ type: "finding_started", message: label });

      const evidence = checkEvidence(projectRoot, finding, record.filePath);
      const verification: Verification = {
        status: "evidence-present",
        evidence,
        verifiedAt: new Date().toISOString(),
        runId: meta.runId,
      };

      if (evidenceMissing(evidence)) {
        verification.status = "evidence-missing";
      } else if (runPocs) {
        verification.model = model;
        try {
          const plan = await planPoc({
            finding,
            filePath: record.filePath,
            targetUrl: params.targetUrl!,
            projectRoot,
            agentType: params.agentType,
            config: params.config,
          });
          const poc = await runPoc({ targetUrl: params.targetUrl!, plan, entries });
          verification.poc = poc;
          verification.status = !plan.attemptable
            ? "skipped"
            : poc.confirmed
              ? "confirmed"
              : "unproven";
        } catch (err) {
          // A planner or transport failure leaves the finding unproven. It
          // never counts as a false positive.
          verification.status = "unproven";
          verification.poc = {
            target: params.targetUrl!,
            confirmed: false,
            markerReflected: false,
            requests: [],
            reasoning: `PoC failed: ${err instanceof Error ? err.message : String(err)}`,
          };
        }
      }

      if (nucleiRun && verification.poc) {
        // Summaries are "METHOD path -> status"; the path is the second field.
        const pocPaths = verification.poc.requests.map((r) => r.split(" ")[1] ?? "");
        const hits = correlateHits(finding.vulnSlug, pocPaths, nucleiRun.hits, params.targetUrl!);
        if (hits.length > 0) {
          for (const h of hits) matchedHits.add(h);
          verification.nuclei = hits.map(({ templateId, name, severity, matchedAt }) => ({
            templateId,
            name,
            severity,
            matchedAt,
          }));
        }
      }

      finding.verification = verification;
      writeFileRecord(record);
      result.checked++;
      if (verification.status === "evidence-missing") result.evidenceMissing++;
      else if (verification.status === "evidence-present") result.evidencePresent++;
      else if (verification.status === "confirmed") result.confirmed++;
      else if (verification.status === "unproven") result.unproven++;
      else result.skipped++;

      const nucleiNote = verification.nuclei
        ? ` (nuclei agrees: ${verification.nuclei.map((n) => n.templateId).join(", ")})`
        : "";
      emit({
        type: "finding_complete",
        message: `${verification.status}${nucleiNote}${verification.poc?.proof ? ` — ${verification.poc.proof}` : ` — ${evidence.details}`}`,
      });
    }

    if (nucleiRun) {
      result.nuclei = {
        hits: nucleiRun.hits.length,
        unmatched: nucleiRun.hits.filter((h) => !matchedHits.has(h)),
        blocked: nucleiRun.blocked,
      };
    }

    completeRun(params.projectId, meta.runId, "done", { findingsRevalidated: result.checked });
    emit({ type: "all_complete", message: `Verified ${result.checked} findings` });
    return result;
  } catch (err) {
    completeRun(params.projectId, meta.runId, "error");
    throw err;
  } finally {
    unregister();
  }
}
