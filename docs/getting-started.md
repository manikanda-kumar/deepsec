---
title: "Getting started"
description: "Set up deepsec and run your first scan with one command."
---

## Run your first scan

From the root of the repository you want to scan:

```bash
npx deepsec init
```

If the repository's `package.json` sets `devEngines.packageManager` to a
package manager other than npm, npm stops `npx` with an `EBADDEVENGINES`
error before deepsec starts. Run the command through that package manager
instead, such as `pnpm dlx deepsec init`, and make the same substitution in
the other `npx deepsec init` commands on this page.

The command asks you two things, then does the rest on its own:

1. **How to reach a model.** The default is a self-hosted
   OpenAI-compatible endpoint: you enter its base URL, a provider label,
   and, if the server needs one, the environment variable that holds its
   key. You can instead use your own OpenAI or Anthropic key, or an
   existing `claude`/`codex` login. See
   [Using a self-hosted model](#using-a-self-hosted-model).
2. **Which model to use.** For a self-hosted endpoint, type the model as
   `<provider>/<served-model-name>`, such as `local/glm-5.3-flash`. For
   the other routes, you'll see a short list of recommended combinations
   with scores from a bundled DeepSecBench snapshot, or you can type any
   model of your own.

After that, deepsec works unattended. It creates a `.deepsec/` folder next
to your code (this is the only thing it adds to your repository), studies
the codebase to understand what it does and where the risky areas are,
runs a fast pattern scan, and then starts the AI review of the flagged
files. Depending on repository size, the AI review can take from minutes
to many hours.

## If it stops partway

Just run the same command again:

```bash
npx deepsec init
```

Deepsec remembers how far it got. Finished steps are skipped and the run
continues where it left off. This is also how you resume after hitting a
cost limit, losing your connection, or pressing Ctrl-C.

If setup cannot cover an inventoried surface, it stops before paid AI
processing and prints the exact inventory, state, generated-matcher, and
resume commands. The state records matcher proposals and rejection reasons.
Re-running setup makes up to two fresh matcher-repair attempts, so a coverage
pause is recoverable after editing `generated-matchers.ts` or the underlying
repository pattern.

## Limiting time and cost

You can bound a run and pick up the rest later:

```bash
npx deepsec init --max-cost-usd 100 --max-duration 2h
```

When a limit is reached, deepsec stops at a safe point. Run the same
command again to continue. Durations need an explicit unit: `ms`, `s`,
`m`, or `h`.

If the run stops because your model provider ran out of credits, deepsec
tells you where to top up; re-run the same command afterwards.

## When the run finishes

In an interactive terminal, deepsec shows its progress in a dashboard,
which stays open after the AI review ends. It then shows how many
potential findings the run produced and asks what to do next. Select an
option with the arrow keys and press Enter:

- **Revalidate the findings (recommended)** runs `pnpm deepsec revalidate` for the
  project from `.deepsec/`. Findings come from one investigation pass,
  so expect false positives. Revalidation re-reads the code behind each
  finding, tries to describe a concrete attack, and records a verdict
  such as true positive, false positive, or already fixed. It costs
  about as much as the AI review.
- **Fix them with your coding agent** prints a prompt to paste into
  Claude Code, Cursor, Codex, or another coding agent. The prompt tells
  the agent to export the findings as Markdown files, check each one
  against the code, and fix the real ones. Deepsec prints the same
  prompt after a revalidation.
- **Exit** closes the dashboard and prints both steps as commands you
  can run later.

Deepsec skips this screen when you pass `--yes`, `--headless`, or
`--no-tui`, and when no terminal is attached. The run then ends with
the summary that **Exit** prints.

## Reading your results

Everything deepsec produces lives in the `.deepsec/` folder. To get a
readable report:

```bash
cd .deepsec
pnpm deepsec export --format md-dir --out ./findings
```

That writes one markdown file per finding into `./findings`. For a quick
overview instead:

```bash
pnpm deepsec report
```

## Everyday commands

After the first run, work from inside `.deepsec/`:

```bash
pnpm deepsec status       # where things stand
pnpm deepsec scan         # re-run the fast pattern scan (free, no AI)
pnpm deepsec process      # AI review of new or changed candidates
pnpm deepsec revalidate   # re-check findings; cuts false positives
pnpm deepsec export --format md-dir --out ./findings
```

`scan` costs nothing (it's local pattern matching). `process` is the
expensive AI stage. All of these resume cleanly if interrupted, and
re-running them only looks at work that isn't done yet.

## Using a self-hosted model

deepsec's Pi backend works with any server that implements OpenAI chat
completions with tool calling, such as vLLM, SGLang, llama.cpp, or Ollama.
For GLM 5.3 Flash served at `http://gpu-host:8000/v1`:

```bash
npx deepsec init \
  --agent pi \
  --model local/glm-5.3-flash \
  --model-auth custom \
  --ai-provider local \
  --ai-base-url http://gpu-host:8000/v1
```

Setup checks the endpoint with one `GET /v1/models` request and saves the
route, so later `process` and `revalidate` runs reach the same server
without extra flags. If the server needs a key, add
`--ai-api-key-env <NAME>`. See [model-access](model-access.md) for headers
and troubleshooting.

## Using your own API key

To use your own OpenAI key:

```bash
MY_OPENAI_KEY=... npx deepsec init \
  --agent codex \
  --model-auth direct \
  --ai-provider openai \
  --ai-api-key-env MY_OPENAI_KEY
```

For Anthropic, use `--agent claude --ai-provider anthropic`. Deepsec
stores only the *name* of the environment variable, never the key itself.
Export the variable again for later commands, or put it in
`.deepsec/.env.local`. See [model-access](model-access.md) for the full
credential reference.

## Using local subscriptions

If the `claude` or `codex` CLI is already logged in on your machine, you
can skip model credentials entirely. Pick **Use local subscriptions** at
the interactive model-access prompt, or pass the flag directly:

```bash
npx deepsec init --model-auth local
```

Deepsec then configures nothing for model access: no API key and no
environment variables. Later commands (`process`,
`revalidate`, `triage`) skip their credential checks and rely on the
machine-wide login — if it's missing, the agent SDK itself reports a
clear error on first use.

The login must exist for the harness you actually run (`claude` for
`--agent claude`, a logged-in `codex` for `--agent codex`). This route
sends model traffic to that vendor's API.

## Scaffold only

To create the workspace files without running any of the setup:

```bash
npx deepsec init --scaffold-only
```

This writes the `.deepsec/` skeleton — `deepsec.config.ts`,
`package.json`, `README.md`, `AGENTS.md`, `.gitignore`, and
`data/<project>/{INFO.md,SETUP.md,project.json}` for the first project —
and stops. It does not install dependencies, pick a
model, scan, or start AI processing.

Use it when you want to review or commit the scaffold before anything
runs, drive the remaining setup from a coding agent, or do the steps by
hand. The command prints the manual path: `pnpm install` inside
`.deepsec/`, an agent prompt for filling in `INFO.md`, then
`pnpm deepsec scan` and `pnpm deepsec process`. You can also run
`pnpm deepsec setup` (or re-run `npx deepsec init`) later to complete
the normal automated flow from where the scaffold left off.

## Two files worth a look

Setup writes two things you may want to review:

- `data/<project>/INFO.md` — a short description of your codebase and its
  security-relevant areas that gets injected into every AI investigation.
  It's meant to be hand-edited: the more accurate it is, the better the
  findings.
- `.deepsec/generated-matchers.ts` — extra scan patterns deepsec generated
  to cover gaps in your codebase. Review and commit this file. To go
  further, see [writing-matchers](writing-matchers.md).

## A note on trust

Treat deepsec like a coding agent: during setup it reads your source code
with an AI agent that authenticates to your model provider. Only run it on
code you trust at that level. For scanning untrusted pull requests, use
the guarded CI patterns in [reviewing-changes](reviewing-changes.md), and
run deepsec in a container or VM whose outbound traffic is limited to your
model server.

## Running from CI or an agent

Without a terminal attached, deepsec automatically runs in headless mode:
it never prompts or opens a browser. The two commands that matter:

```bash
# Preview everything setup would do, without changing anything
npx deepsec init --plan --output json

# Run unattended: accept defaults, pick a model by profile, stream events
npx deepsec init --yes --model-profile value --output jsonl
```

`--model-profile` picks a hosted model for you from the bundled benchmark
snapshot: `best` (highest score), `value` (best score at reasonable cost),
or `budget` (cheapest). For a self-hosted endpoint, pass `--model` and the
`--model-auth custom` flags instead.

Exit code 2 means deepsec needs input it couldn't get headlessly (for
example a model choice) — the JSON output says exactly what to do and how
to resume. Exit code 3 means a cost or duration limit was reached; re-run
the same command to continue.

Coding agents should read the docs deepsec installs into the workspace,
which always match the installed version: start with
`.deepsec/node_modules/deepsec/SKILL.md`, then the topics under
`.deepsec/node_modules/deepsec/dist/docs/`.

## Scanning more than one repository

A single `.deepsec/` workspace can track several repositories. From the
existing workspace:

```bash
pnpm deepsec init-project ../another-service --id another-service
pnpm deepsec setup --project-id another-service
```

When a workspace has more than one project, pass `--project-id` to the
everyday commands.

## Next

- [configuration](configuration.md) — project, model route, and
  environment configuration.
- [writing-matchers](writing-matchers.md) — improving scan coverage
  with your own matchers.
- [model-access](model-access.md) — self-hosted models, credentials,
  and troubleshooting model access.
- [architecture](architecture.md) — how the pipeline works internally.
