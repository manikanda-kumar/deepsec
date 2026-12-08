// PoC runner for the `verify` stage.
//
// Trust model: the model NEVER executes anything and never opens a socket.
// It only proposes a request plan (as JSON) and names a falsifiable proof
// condition. deepsec runs every request itself with `fetch`, re-checks every
// URL — base, each request, and each redirect hop — against the allowlist,
// and decides `confirmed` only on objective evidence it observed with its own
// eyes: a proof needle the plan declared before any request was sent, found
// literally in a response. Needles usually embed a fresh random marker inside
// the dangerous structure (`<script>MARKER`), so an escaped echo of the input
// does not count. A model that merely asserts "this is exploitable" cannot
// move a finding to `confirmed`; only an observed signal can.

import crypto from "node:crypto";
import type { PocAttempt } from "@deepsec/core";
import { type AllowlistEntry, AllowlistError, assertUrlAllowed } from "./allowlist.js";

/** One request the planner wants deepsec to send. */
export interface PlannedRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
  /** Path + query, resolved against the target base URL. */
  path: string;
  headers?: Record<string, string>;
  /**
   * Request body. The literal token `__DEEPSEC_MARKER__` anywhere in the body,
   * path, or header values is replaced with a unique random marker before the
   * request is sent, so a reflected marker is proof the input reached a sink.
   */
  body?: string;
}

/** What the planner returns: how to attack, and what counts as proof. */
export interface PocPlan {
  /** False means the planner judged the finding not runtime-reachable. */
  attemptable: boolean;
  requests: PlannedRequest[];
  /**
   * The plan-declared proof: a literal substring whose presence in a response
   * body confirms the exploit. It may contain `__DEEPSEC_MARKER__`, which is
   * substituted like the requests (`<script>__DEEPSEC_MARKER__`), or be a
   * static leak sentinel (`root:x:0:0`). Without it nothing is confirmed.
   */
  proofNeedle?: string;
  reasoning: string;
}

export const MARKER_PLACEHOLDER = "__DEEPSEC_MARKER__";
const MAX_REQUESTS = 8;
const MAX_REDIRECTS = 4;
const BODY_CAPTURE_LIMIT = 8192;
const REQUEST_TIMEOUT_MS = 15000;
// Short needles ("ok", "200") show up in ordinary pages and prove nothing.
const MIN_NEEDLE_LENGTH = 8;

function substituteMarker<T extends string | undefined>(value: T, marker: string): T {
  if (value === undefined) return value;
  return value.replaceAll(MARKER_PLACEHOLDER, marker) as T;
}

/**
 * Send one planned request, following redirects manually so every hop is
 * re-checked against the allowlist. Returns the final response's status and a
 * capped slice of its body. Throws `AllowlistError` if any hop leaves the
 * allowlist; the caller turns that into a skipped request, never a crash.
 */
async function sendOne(
  base: URL,
  req: PlannedRequest,
  marker: string,
  entries: AllowlistEntry[],
): Promise<{ status: number; body: string; finalUrl: string }> {
  let current = new URL(substituteMarker(req.path, marker), base);
  assertUrlAllowed(current.toString(), entries);

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    headers[k] = substituteMarker(v, marker);
  }
  const body = substituteMarker(req.body, marker);

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(current, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
        redirect: "manual",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    // A 3xx with a Location is a redirect we follow by hand so the next hop
    // goes back through the allowlist. `fetch`'s own follow mode would hide
    // an off-allowlist hop from the guard.
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (location && hop < MAX_REDIRECTS) {
        current = new URL(location, current);
        assertUrlAllowed(current.toString(), entries);
        continue;
      }
    }

    const raw = await res.text();
    return {
      status: res.status,
      body: raw.slice(0, BODY_CAPTURE_LIMIT),
      finalUrl: current.toString(),
    };
  }
  throw new AllowlistError(`Exceeded ${MAX_REDIRECTS} redirects from ${req.path}`);
}

/**
 * Execute a PoC plan against an allowlisted target. deepsec runs every
 * request; the model's plan is data, not code. Confirmation is objective:
 * the plan's declared proof needle literally present in a response body.
 */
export async function runPoc(params: {
  targetUrl: string;
  plan: PocPlan;
  entries: AllowlistEntry[];
}): Promise<PocAttempt> {
  const { targetUrl, plan, entries } = params;

  // Re-assert the base target even though the command already did; this
  // module must never trust a caller to have checked.
  const base = assertUrlAllowed(targetUrl, entries);

  if (!plan.attemptable || plan.requests.length === 0) {
    return {
      target: base.toString(),
      confirmed: false,
      markerReflected: false,
      requests: [],
      reasoning: plan.reasoning || "Planner judged the finding not runtime-reachable.",
    };
  }

  const marker = `dsx${crypto.randomBytes(9).toString("hex")}`;
  const requests = plan.requests.slice(0, MAX_REQUESTS);
  const summaries: string[] = [];
  let markerReflected = false;
  let needleFound = false;
  let proof: string | undefined;
  const needle = substituteMarker(plan.proofNeedle, marker);
  const usableNeedle =
    needle !== undefined && needle.length >= MIN_NEEDLE_LENGTH ? needle : undefined;

  for (const req of requests) {
    try {
      const { status, body, finalUrl } = await sendOne(base, req, marker, entries);
      summaries.push(`${req.method} ${req.path} -> ${status}`);
      // Reflection alone is a signal, not proof: escaped output still
      // contains the alphanumeric marker.
      if (body.includes(marker)) markerReflected = true;
      if (usableNeedle && !needleFound && body.includes(usableNeedle)) {
        needleFound = true;
        proof = `Declared proof "${usableNeedle}" present in response from ${finalUrl} (status ${status}).`;
      }
    } catch (err) {
      if (err instanceof AllowlistError) {
        summaries.push(`${req.method} ${req.path} -> BLOCKED (${err.message})`);
        continue;
      }
      summaries.push(
        `${req.method} ${req.path} -> ERROR (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }

  return {
    target: base.toString(),
    confirmed: needleFound,
    proof,
    markerReflected,
    requests: summaries,
    reasoning: plan.reasoning,
  };
}
