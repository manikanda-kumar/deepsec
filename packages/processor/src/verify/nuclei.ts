// Nuclei cross-check for the `verify` stage.
//
// Nuclei is a second, model-free opinion: its templates fire fixed requests
// and match fixed responses. deepsec runs the user's local templates against
// the allowlisted target and pairs each hit with findings of the same
// vulnerability class whose PoC hit the same path. Hits that pair with no
// finding are reported too; they are bugs deepsec's code review missed.
//
// Enterprise settings: templates come only from a local directory, update
// checks and interactsh (OAST callbacks to public servers) are off, cloud
// upload is forced off, only HTTP templates run, and all target traffic goes
// through the allowlist proxy.

import { spawn } from "node:child_process";
import type { AllowlistEntry } from "./allowlist.js";
import { startAllowlistProxy } from "./proxy.js";

export interface NucleiHit {
  templateId: string;
  name: string;
  severity: string;
  tags: string[];
  matchedAt: string;
}

export interface NucleiRun {
  hits: NucleiHit[];
  /** Requests the allowlist proxy refused. */
  blocked: string[];
}

export function nucleiArgs(params: {
  targetUrl: string;
  templates: string;
  proxyUrl: string;
}): string[] {
  return [
    "-u",
    params.targetUrl,
    "-t",
    params.templates,
    "-proxy",
    params.proxyUrl,
    "-type",
    "http",
    "-disable-update-check",
    "-no-interactsh",
    "-jsonl",
    "-silent",
    "-no-color",
    // Staging can be small; keep the scan polite.
    "-rate-limit",
    "20",
    "-concurrency",
    "5",
    // Default is a fixed localhost:9092 listener that clashes between runs.
    "-metrics-port",
    "0",
  ];
}

/**
 * Nuclei uploads results to ProjectDiscovery Cloud when these are set in the
 * host environment. Drop them and force upload off.
 */
export function nucleiEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith("PDCP_") || k === "ENABLE_CLOUD_UPLOAD") continue;
    out[k] = v;
  }
  out.DISABLE_CLOUD_UPLOAD = "true";
  out.DISABLE_CLOUD_UPLOAD_WRN = "true";
  return out;
}

function parseHit(line: string): NucleiHit | undefined {
  let o: Record<string, any>;
  try {
    o = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof o["template-id"] !== "string") return undefined;
  const tags = o.info?.tags;
  return {
    templateId: o["template-id"],
    name: String(o.info?.name ?? o["template-id"]),
    severity: String(o.info?.severity ?? "unknown"),
    tags: Array.isArray(tags)
      ? tags.map(String)
      : typeof tags === "string"
        ? tags.split(",").map((t) => t.trim())
        : [],
    matchedAt: String(o["matched-at"] ?? o.host ?? ""),
  };
}

export async function runNuclei(params: {
  bin: string;
  templates: string;
  targetUrl: string;
  entries: AllowlistEntry[];
}): Promise<NucleiRun> {
  const proxy = await startAllowlistProxy(params.entries);
  try {
    const args = nucleiArgs({ ...params, proxyUrl: proxy.url });
    const { code, stdout, stderr } = await new Promise<{
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolve, reject) => {
      const child = spawn(params.bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: nucleiEnv(process.env),
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (c) => (stdout += c));
      child.stderr.on("data", (c) => (stderr += c));
      child.on("error", (err) =>
        reject(new Error(`Could not run nuclei (${params.bin}): ${err.message}`)),
      );
      child.on("close", (code) => resolve({ code, stdout, stderr }));
    });
    if (code !== 0) {
      throw new Error(`nuclei exited ${code}: ${stderr.trim().slice(-500)}`);
    }
    const hits = stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map(parseHit)
      .filter((h): h is NucleiHit => h !== undefined);
    return { hits, blocked: [...proxy.blocked] };
  } finally {
    await proxy.close();
  }
}

// deepsec vulnSlug fragment -> nuclei tags for the same class of bug.
const SLUG_TAGS: Array<[RegExp, string[]]> = [
  [/nosql/, ["nosqli"]],
  [/sql/, ["sqli"]],
  [/xss/, ["xss"]],
  [/ssrf/, ["ssrf"]],
  [/path-traversal|lfi/, ["lfi", "traversal"]],
  [/redirect/, ["redirect"]],
  [/command-injection|\brce\b|exec/, ["rce", "cmdi"]],
  [/ssti|template-injection/, ["ssti"]],
  [/deserial|object-injection/, ["deserialization"]],
  [/xxe/, ["xxe"]],
];

function tagsForSlug(slug: string): string[] {
  const tags = new Set<string>();
  for (const [re, t] of SLUG_TAGS) {
    if (re.test(slug)) {
      for (const tag of t) tags.add(tag);
      // "nosql" also matches /sql/; stop at the more specific class.
      break;
    }
  }
  return [...tags];
}

function pathnameOf(url: string, base: string): string | undefined {
  try {
    return new URL(url, base).pathname;
  } catch {
    return undefined;
  }
}

/**
 * Hits that back up one finding: same vulnerability class, and a matched path
 * the finding's own PoC requested. Class alone is too loose (any SQL injection
 * anywhere would match), so a finding without PoC paths gets no hits.
 */
export function correlateHits(
  vulnSlug: string,
  pocPaths: string[],
  hits: NucleiHit[],
  targetUrl: string,
): NucleiHit[] {
  const tags = tagsForSlug(vulnSlug);
  if (tags.length === 0 || pocPaths.length === 0) return [];
  const paths = new Set(pocPaths.map((p) => pathnameOf(p, targetUrl)).filter(Boolean));
  return hits.filter(
    (h) =>
      h.tags.some((t) => tags.includes(t.toLowerCase())) &&
      paths.has(pathnameOf(h.matchedAt, targetUrl)),
  );
}
