// Deterministic, offline evidence check for the `verify` stage.
//
// This is the cheap, no-model, no-network first gate. Most of the user's
// "the report quotes code that isn't there" false positives die here: if the
// finding points at a file that doesn't exist, or line numbers past the end
// of the file, the finding is provably describing something that isn't in the
// repo. No LLM needed to know that.

import fs from "node:fs";
import path from "node:path";
import type { EvidenceCheck, Finding } from "@deepsec/core";

/** Identifier- or path-like runs; a trailing "." from prose is excluded. */
const TOKEN_RE = /[A-Za-z_$][A-Za-z0-9_$.]{5,}[A-Za-z0-9_$]|\/[A-Za-z0-9_\-./]{5,}/g;

/**
 * Pull candidate code tokens out of the finding's prose. Descriptions quote
 * identifiers, routes, and function names; a distinctive one of those showing
 * up in the file is a good "this really is the code" signal.
 */
function distinctiveTokens(finding: Finding): string[] {
  const text = `${finding.title}\n${finding.description}\n${finding.recommendation}`;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const tok = m[0];
    // Plain English words ("handler", "request") match any file. Keep only
    // tokens shaped like code: camelCase, snake_case, dotted names, or paths.
    const codeShaped = /[a-z][A-Z]|_|\.[A-Za-z]|^\//.test(tok);
    if (!codeShaped) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  // Longest first — the most specific tokens are the most convincing.
  return out.sort((a, b) => b.length - a.length).slice(0, 12);
}

/**
 * Run the offline evidence check for one finding against the project root.
 * Pure filesystem + string work; never touches the network or a model.
 */
export function checkEvidence(
  projectRoot: string,
  finding: Finding,
  filePath: string,
): EvidenceCheck {
  const abs = path.resolve(projectRoot, filePath);
  // Guard against a finding whose filePath escapes the project root.
  const rel = path.relative(path.resolve(projectRoot), abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return {
      fileExists: false,
      linesInRange: false,
      snippetFound: false,
      details: `filePath escapes project root: ${filePath}`,
    };
  }

  let content: string;
  try {
    content = fs.readFileSync(abs, "utf-8");
  } catch {
    return {
      fileExists: false,
      linesInRange: false,
      snippetFound: false,
      details: `File not found under project root: ${filePath}`,
    };
  }

  const lines = content.split("\n");
  const lineCount = lines.length;
  const cited = finding.lineNumbers ?? [];
  const outOfRange = cited.filter((n) => n < 1 || n > lineCount);
  const linesInRange = cited.length === 0 ? true : outOfRange.length === 0;

  const tokens = distinctiveTokens(finding);
  const snippetFound = tokens.length === 0 ? false : tokens.some((t) => content.includes(t));

  const parts: string[] = [`${lineCount} lines`];
  if (cited.length > 0) {
    parts.push(
      linesInRange
        ? `cited lines ${cited.join(",")} in range`
        : `cited lines out of range: ${outOfRange.join(",")}`,
    );
  }
  parts.push(
    snippetFound
      ? "a quoted token appears in the file"
      : tokens.length === 0
        ? "no distinctive token to match"
        : "no quoted token found in the file",
  );

  return {
    fileExists: true,
    linesInRange,
    snippetFound,
    details: parts.join("; "),
  };
}

/**
 * The finding is a hard false positive on offline evidence alone when the
 * file is missing or the cited lines don't exist. A missing snippet is a
 * weak signal (prose paraphrases) and never fails a finding by itself.
 */
export function evidenceMissing(check: EvidenceCheck): boolean {
  return !check.fileExists || !check.linesInRange;
}
