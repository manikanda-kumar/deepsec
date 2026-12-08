// Renders the message we print when a process/revalidate run is stopped
// because the agent's upstream credential ran out of quota or credits.
// The text is tailored to the *source* of the exhausted credential
// (`classifyQuotaError` → `QuotaSource` in the processor package).

import type { QuotaSource } from "@deepsec/processor";
import { BOLD, DIM, RED, RESET, YELLOW } from "./formatters.js";

function sourceLabel(source: QuotaSource): string {
  switch (source) {
    case "claude-subscription":
      return "Claude Pro/Max subscription";
    case "anthropic-credits":
      return "Anthropic API credits";
    case "openai-quota":
      return "OpenAI API quota";
    case "openai-subscription":
      return "ChatGPT subscription";
    case "gateway-credits":
      return "Model gateway credits";
    case "unknown":
      return "AI provider quota";
  }
}

/**
 * Build the multi-line, ANSI-colored block we print on stderr/stdout when
 * a run stops because of quota exhaustion. Returns plain text — the
 * caller is responsible for `console.log`-ing it. Splitting render from
 * print keeps unit tests simple (no stdout capture needed).
 */
export function renderQuotaMessage(args: {
  source: QuotaSource;
  rawMessage: string;
  /** "process" or "revalidate" — used in the header and the rerun command hint */
  command: "process" | "revalidate";
  projectId: string;
}): string {
  const { source, rawMessage, command, projectId } = args;
  const lines: string[] = [];

  lines.push("");
  lines.push(`${RED}${BOLD}✘ Stopped: ${sourceLabel(source)} exhausted${RESET}`);

  if (source === "claude-subscription" || source === "openai-subscription") {
    lines.push("");
    lines.push(
      `  ${YELLOW}Subscriptions (Claude Pro/Max, ChatGPT Plus) are useful for evaluating${RESET}`,
    );
    lines.push(
      `  ${YELLOW}deepsec but generally do not have enough headroom for full repo scans.${RESET}`,
    );
    lines.push("");
    lines.push(`  Switch to an API key or a self-hosted model endpoint:`);
    lines.push(
      `    ${DIM}--model-auth direct${RESET}  or  ${DIM}--model-auth custom --ai-base-url <url>${RESET}`,
    );
  } else {
    const accountPhrase =
      source === "anthropic-credits"
        ? "Your direct Anthropic account"
        : source === "openai-quota"
          ? "Your direct OpenAI account"
          : source === "gateway-credits"
            ? "Your model gateway account"
            : "Your AI provider account";
    lines.push("");
    lines.push(`  ${accountPhrase} is out of credits/quota.`);
    lines.push(`  Top up that account, or point deepsec at another ${BOLD}model endpoint${RESET}.`);
  }

  // Always tail with the upstream's verbatim message — at most one short
  // line — so a power user can see what actually came back. Multi-line
  // upstream errors get squashed to keep the block tidy.
  const tail = rawMessage.replace(/\s+/g, " ").trim().slice(0, 200);
  if (tail) {
    lines.push("");
    lines.push(`  ${DIM}Upstream: ${tail}${RESET}`);
  }

  // Re-run hint so the user has something obvious to copy after fixing.
  lines.push("");
  lines.push(`  ${DIM}After fixing, re-run:  deepsec ${command} --project-id ${projectId}${RESET}`);
  lines.push("");

  return lines.join("\n");
}
