// PoC planner for the `verify` stage.
//
// Turns one finding + the repo into a request plan the deterministic runner
// can execute. The model reads the code (read-only tools) and returns JSON
// describing which HTTP requests would exercise the vulnerability and what
// would count as proof. It is told, in no uncertain terms, that it does not
// run anything and does not open sockets — deepsec does, and only against the
// allowlisted target. The marker placeholder lets deepsec prove input reached
// a sink without trusting the model's say-so.

import type { Finding } from "@deepsec/core";
import { runSetupTask } from "../setup-agent.js";
import { MARKER_PLACEHOLDER, type PlannedRequest, type PocPlan } from "./poc-runner.js";

const VALID_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

function buildPlannerPrompt(finding: Finding, filePath: string, targetUrl: string): string {
  return `You are a security researcher building a proof-of-concept HTTP request plan for one finding. You do NOT execute anything and you cannot open a network connection. You only read the source code and return a JSON plan. deepsec runs the requests itself, and only against the allowlisted target ${targetUrl} — never any other host.

Read the code to work out whether this finding is reachable at runtime over HTTP, and if so, what requests would exercise it.

## Finding
- **Title:** ${finding.title}
- **File:** ${filePath}
- **Severity:** ${finding.severity}
- **Slug:** ${finding.vulnSlug}
- **Lines:** ${finding.lineNumbers.join(", ")}
- **Description:** ${finding.description}
- **Recommendation:** ${finding.recommendation}

## How proof works
deepsec substitutes the literal token \`${MARKER_PLACEHOLDER}\` in your request path, headers, body, AND \`proofNeedle\` with one unique random value before sending.

You MUST set \`proofNeedle\`: a literal substring that appears in a response body only if the exploit worked. deepsec confirms the finding only when it finds that exact string; your reasoning never confirms anything.
- Injection that reflects input: embed the marker inside the dangerous structure so a safely escaped echo does not match, e.g. send \`q=<script>${MARKER_PLACEHOLDER}\` and set \`proofNeedle\` to \`<script>${MARKER_PLACEHOLDER}\`.
- Bugs that leak a known string: use a sentinel that ordinary pages never contain, e.g. \`root:x:0:0\` for path traversal.
- Needles shorter than 8 characters are ignored.

## Rules
- Only paths on the target origin. Do not include a host; use root-relative paths like \`/api/users?q=${MARKER_PLACEHOLDER}\`.
- Keep it to the fewest requests that would demonstrate the bug (setup request + exploit request at most a handful).
- If the finding is not reachable over HTTP (e.g. a CLI-only code path, a library internal, dead code, or it needs auth you can't construct), set \`attemptable\` to false and explain why. This is not a failure — it keeps deepsec from firing pointless requests.

## Output — return ONLY this JSON object, no prose:

\`\`\`json
{
  "attemptable": true,
  "requests": [
    { "method": "GET", "path": "/search?q=%3Cb%3E${MARKER_PLACEHOLDER}", "headers": {}, "body": null }
  ],
  "proofNeedle": "<b>${MARKER_PLACEHOLDER}",
  "reasoning": "1-4 sentences: why these requests, and what response proves the bug."
}
\`\`\``;
}

function coerceRequest(raw: unknown): PlannedRequest | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const method = typeof r.method === "string" ? r.method.toUpperCase() : "GET";
  if (!VALID_METHODS.has(method)) return undefined;
  if (typeof r.path !== "string" || !r.path) return undefined;
  const headers: Record<string, string> = {};
  if (r.headers && typeof r.headers === "object") {
    for (const [k, v] of Object.entries(r.headers as Record<string, unknown>)) {
      if (typeof v === "string") headers[k] = v;
    }
  }
  return {
    method: method as PlannedRequest["method"],
    path: r.path,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: typeof r.body === "string" ? r.body : undefined,
  };
}

/** Parse the model's reply into a PocPlan, defaulting to not-attemptable. */
export function parsePocPlan(text: string): PocPlan {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonStr = (fence ? fence[1] : text).trim();
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(jsonStr);
  } catch {
    // A plan we can't parse is treated as "don't fire anything" rather than
    // a crash — an unparseable plan must never become a blind request.
    return {
      attemptable: false,
      requests: [],
      reasoning: "Planner response was not valid JSON; no requests sent.",
    };
  }
  const requests = Array.isArray(obj.requests)
    ? obj.requests.map(coerceRequest).filter((r): r is PlannedRequest => r !== undefined)
    : [];
  return {
    attemptable: obj.attemptable === true && requests.length > 0,
    requests,
    proofNeedle:
      typeof obj.proofNeedle === "string" && obj.proofNeedle ? obj.proofNeedle : undefined,
    reasoning: typeof obj.reasoning === "string" ? obj.reasoning : "",
  };
}

/** Ask the model to plan a PoC for one finding. Read-only repo access. */
export async function planPoc(params: {
  finding: Finding;
  filePath: string;
  targetUrl: string;
  projectRoot: string;
  agentType: string;
  config: Record<string, unknown>;
  signal?: AbortSignal;
}): Promise<PocPlan> {
  const text = await runSetupTask({
    agentType: params.agentType,
    prompt: buildPlannerPrompt(params.finding, params.filePath, params.targetUrl),
    projectRoot: params.projectRoot,
    config: params.config,
    signal: params.signal,
  });
  return parsePocPlan(text);
}
