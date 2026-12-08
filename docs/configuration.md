---
title: "Configuration reference"
description: "Configure projects, matchers, agents, ownership, and runtime environment values in deepsec.config.ts."
---

deepsec reads `deepsec.config.{ts,mjs,js,cjs}` from the current working
directory, walking up. The CLI inherits whatever the file declares.

```ts
import { defineConfig } from "deepsec/config";
import myPlugin from "@my-org/deepsec-plugin-foo";

export default defineConfig({
  ai: { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1" },
  projects: [
    { id: "my-app", root: "../my-app" },
    { id: "service", root: "../service", githubUrl: "https://github.com/me/service/blob/main" },
  ],
  plugins: [myPlugin()],
});
```

For a fully-worked example exercising every common field
(`infoMarkdown`, `promptAppend`, `priorityPaths`, an inline plugin),
see [`samples/webapp/deepsec.config.ts`](https://github.com/vercel-labs/deepsec/blob/main/samples/webapp/deepsec.config.ts).

## Top-level fields

| Field | Type | Purpose |
|---|---|---|
| `projects` | `ProjectDeclaration[]` | The codebases deepsec knows about. |
| `plugins` | `DeepsecPlugin[]` | Loaded in order; later plugins override single-slot capabilities. |
| `matchers` | `{ only?: string[]; exclude?: string[] }` | Filter the matcher set used by `scan`. |
| `defaultAgent` | `string` | Default `--agent` value (`codex`, `claude`, or `pi`). See [models](models.md). |
| `defaultModel` | `string` | Default `--model` value selected during setup. |
| `defaultThinkingLevel` | `string` | Default reasoning effort (`minimal` through `xhigh`) selected during setup. |
| `codex` | `{ cyberAccessProgram?: "standard" \| "daybreak_blue" \| "daybreak_red" }` | Codex-only settings. `--cyber-access-program` overrides `cyberAccessProgram`. See [models](models.md#cyber-access-programs). |
| `ai` | `ModelRoute` | Non-secret model credential route selected and verified by setup. |
| `verify` | `{ allowedHosts: string[]; targetUrl?: string; nuclei?: { templates: string; bin?: string } }` | Hosts a `verify` PoC may reach, and its default target. See [Runtime verification](#runtime-verification). |
| `dataDir` | `string` | Override the `data/` directory. Defaults to `./data`. |

## Model route

One-shot setup persists how later AI commands should find their credential,
never the credential value itself.

```ts
// Default: machine-wide claude/codex/pi login, no credential
ai: { mode: "local", provider: "local" }

// Self-hosted OpenAI-compatible server (Pi only); keyless
ai: { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1" }

// User-owned OpenAI key; MY_OPENAI_KEY must exist at runtime
ai: {
  mode: "direct",
  provider: "openai",
  apiKeyEnv: "MY_OPENAI_KEY",
  baseUrl: "https://api.openai.com/v1",
}

// Pi-only custom provider with a key in a non-default header
ai: {
  mode: "custom",
  provider: "martian",
  apiKeyEnv: "MARTIAN_KEY",
  baseUrl: "https://api.martian.example/v1",
  credentialHeader: { name: "x-api-key", scheme: "raw" },
}
```

`process`, `revalidate`, and `setup` resolve this
route in each fresh process. Explicit per-command Pi provider flags take
precedence. Run `deepsec setup --model-auth …` to change and verify the route
instead of hand-editing it.

## Runtime verification

`deepsec verify` checks each finding in two stages. The offline evidence check
confirms that the cited file exists and the cited lines are inside it. A
finding that fails is marked `evidence-missing`, without a model call or a
network request.

When a target is set, the agent reads the code and writes a request plan with a
proof string it declares in advance. deepsec sends the requests itself and marks
the finding `confirmed` only when that exact string appears in a response. Point
it at a staging or ephemeral deployment built from the same commit, never at
production: a working SQL injection or SSRF proof has real side effects.

```ts
verify: {
  // Exact hosts; a bare host allows any port, host:port pins one.
  allowedHosts: ["staging.internal.example.com", "localhost:3000"],
  targetUrl: "https://staging.internal.example.com",
}
```

deepsec refuses any request whose host isn't in `allowedHosts`, including each
redirect hop, and runs one finding at a time. Without `allowedHosts`, a target
is rejected. Without a target, or with `--evidence-only`, `verify` sends no
requests. `--target <url>` overrides `targetUrl` for one run.

```bash
pnpm deepsec verify --evidence-only            # offline, free
pnpm deepsec verify --min-severity HIGH        # PoCs against verify.targetUrl
```

| Status | Meaning |
|---|---|
| `evidence-missing` | The cited file or lines don't exist. Treat as a false positive. |
| `evidence-present` | The citation is real. No PoC ran. |
| `confirmed` | The declared proof appeared in a response from the target. |
| `unproven` | A PoC ran without proof. This doesn't show the code is safe. |
| `skipped` | The agent judged the finding unreachable over HTTP. |

### Nuclei cross-check

With `verify.nuclei` set, `verify` also runs
[nuclei](https://github.com/projectdiscovery/nuclei) against the same target
before any PoC. Nuclei templates send fixed requests and match fixed
responses, so they give a second opinion that doesn't depend on a model.
Install nuclei yourself and keep the templates you trust in a local directory;
deepsec never downloads either.

```ts
verify: {
  allowedHosts: ["staging.internal.example.com"],
  targetUrl: "https://staging.internal.example.com",
  // Relative to this config file. bin defaults to nuclei on PATH.
  nuclei: { templates: "./nuclei-templates", bin: "/opt/nuclei/nuclei" },
}
```

deepsec runs nuclei with update checks, interactsh callbacks, and cloud upload
turned off, runs HTTP templates only, and routes all traffic through a
loopback proxy that applies `allowedHosts`. A template that redirects off the
allowlist is refused and listed as blocked.

A nuclei hit is added to a finding's `verification.nuclei` when its template
tags match the finding's bug class and it hit a path the finding's PoC
requested. A hit never changes `status`. Hits that match no finding are
printed at the end of the run: those are bugs the code review missed. If
nuclei fails to start, the run stops before any model call.

Use `--nuclei-templates <path>` and `--nuclei-bin <path>` to override the
config for one run.

## ProjectDeclaration

| Field | Type | Required | Purpose |
|---|---|---|---|
| `id` | `string` | yes | Used as `--project-id` and the data directory name (`data/<id>/`). |
| `root` | `string` | yes | Absolute or relative path to the codebase. |
| `githubUrl` | `string` | no | `https://github.com/owner/repo/blob/branch` — used in exports for clickable links. Auto-detected from `git remote` when omitted. |
| `infoMarkdown` | `string` | no | Repo context injected into AI prompts. Overrides `data/<id>/INFO.md` if both are present. |
| `promptAppend` | `string` | no | Free-form text appended to the system prompt for this project. |
| `priorityPaths` | `string[]` | no | Path prefixes to process first. |

## INFO.md

If `infoMarkdown` isn't set in the config, deepsec looks for
`data/<id>/INFO.md` and injects its contents into the prompt for
`process`, `triage`, and `revalidate`. A few hundred words of repo
context (what the codebase does, the auth shape, the threat model,
known false-positive sources) is the right length. One-shot setup writes and
validates this file automatically. See
[getting-started](getting-started.md) for its required sections and resume
behavior.

## Generated matchers

New workspaces import `generatedMatchersPlugin` from
`generated-matchers.ts`. Setup writes accepted data-only matcher specs into
that file after schema, example, regex-safety, duplicate-slug, coverage, and
breadth validation. Keep the import/plugin entry in config and commit the
generated file after review.

Hand-authored plugins remain additive and can live beside the generated
plugin. See [writing-matchers](writing-matchers.md).

## Matcher filtering

```ts
matchers: {
  only: ["sql-injection", "auth-bypass"],   // run *only* these
  exclude: ["framework-internal-header"],    // skip these
}
```

If `only` is set, `exclude` is ignored. CLI flag `--matchers <slugs>`
overrides the config when both are present.

## Plugin order

Plugins are evaluated in array order:

```ts
plugins: [genericPlugin(), orgPlugin()]
```

For `matchers`, `notifiers`, `agents`: additive — both plugins'
contributions are registered.

For `ownership`, `people`, `executor`: last-write-wins — `orgPlugin()`'s
provider replaces `genericPlugin()`'s.

## Per-project config files

Some legacy fields still live in `data/<id>/config.json`:

```json
{
  "priorityPaths": ["app/api/", "lib/"],
  "promptAppend": "Pay extra attention to the booking flow.",
  "ignorePaths": ["**/legacy/**"]
}
```

This is read by `scan` and by the AI agents. It overrides the same fields
on the project declaration if both are present.

## Environment variables

deepsec reads these from `.env.local` (loaded automatically by the CLI) or
from the process environment.

### Model authentication

| Var | Used by | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN` | `process`, `revalidate`, `triage` (Claude backend) | API key or bearer token for the Claude Agent SDK. |
| `ANTHROPIC_BASE_URL` | same | Anthropic-compatible endpoint, such as an internal proxy. |
| `<ai.apiKeyEnv>` | Direct/custom route | User-chosen variable containing the provider credential. The name is stored in config; the value comes from `.env.local` or the process. |

### Optional

| Var | Used by | Purpose |
|---|---|---|
| `OPENAI_API_KEY` | `--agent codex`, `--agent pi --model openai/...` | Codex SDK token or Pi OpenAI-provider token. |
| `OPENAI_BASE_URL` | `--agent codex` | OpenAI Responses-compatible endpoint, such as an internal proxy. |
| `PI_CODING_AGENT_DIR` | `--agent pi` | Optional Pi config/auth directory. Defaults to `~/.pi/agent`; runs can reuse `auth.json` there. |
| `DEEPSEC_AGENT_DEBUG` | both backends | Set to `1` to enable verbose agent logging. |
| `DEEPSEC_DATA_ROOT` | core | Override the data directory location. Equivalent to `dataDir` in config. |
| `DEEPSEC_CONTENT_FILTER_PAUSE_MS` | `process`, `revalidate` | Pause before new batches and retries start after a provider content filter blocks a turn. Default `30000`. Each further block within 10 minutes doubles the pause, and the actual pause varies by ±25%. |
| `DEEPSEC_CONTENT_FILTER_MAX_PAUSE_MS` | `process`, `revalidate` | Upper limit for that pause. Default `300000` (5 minutes). |
| `DEEPSEC_LOCK_HEARTBEAT_MS` | `process` | How often a run renews the locks on files it still holds, so pauses and retries don't let them pass the 1-hour stale-lock limit. Default `300000` (5 minutes). |
| `DEEPSEC_CONTENT_FILTER_CHUNK` | `process` | Size of the groups a blocked batch is retried in. Default `5`. A group that's blocked again is retried one file at a time, and a file blocked on both of its attempts is marked `error` so a later run picks it up. |

### Plugin-specific

Each plugin documents its own env vars in its README.

## Project-config gating example

For a monorepo where most projects shouldn't get an organization plugin:

```ts
const projectId = process.argv[process.argv.indexOf("--project-id") + 1];
const isInternal = projectId?.startsWith("internal-") ?? false;

export default defineConfig({
  projects: [
    { id: "internal-api", root: "../api" },
    { id: "open-source-app", root: "../app" },
  ],
  plugins: isInternal ? [orgPlugin()] : [],
});
```

The config file is real TypeScript. Any logic at module-load time works.
