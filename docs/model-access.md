---
title: "Model access"
description: "Point deepsec at a self-hosted OpenAI-compatible model, your own provider key, or a machine-wide agent login, with no other outbound traffic."
---

deepsec sends traffic only to the model endpoint you configure. It has no
hosted gateway, no platform login, no remote execution, no benchmark fetch,
and no telemetry. The agent runtimes it drives (Claude Code, Codex, and Pi)
run with their own telemetry, error reporting, and update checks turned off.

You choose one of three model routes. Setup stores the route as non-secret
`ai` config in `deepsec.config.ts`, and later `process`, `revalidate`, and
`setup` runs reuse it. Secret values stay in the environment or
`.deepsec/.env.local`, which is gitignored.

| Route | Agent | Use it for |
|---|---|---|
| `custom` | `pi` | A self-hosted OpenAI-compatible server, such as vLLM, SGLang, llama.cpp, or Ollama |
| `direct` | `codex` or `claude` | Your own OpenAI or Anthropic key, optionally with a base URL that points at an internal proxy |
| `local` | any | A `claude`, `codex`, or `pi` login that already exists on the machine |

Without `--model-auth`, deepsec uses `local`. If you pass `--agent pi` with
`--ai-base-url`, it uses `custom`.

## Self-hosted OpenAI-compatible model

The Pi backend talks to any server that implements OpenAI chat completions.
This example uses GLM 5.3 Flash served by vLLM at `http://gpu-host:8000/v1`:

```bash
npx deepsec init \
  --agent pi \
  --model local/glm-5.3-flash \
  --model-auth custom \
  --ai-provider local \
  --ai-base-url http://gpu-host:8000/v1
```

- `--model` is `<provider>/<served-model-name>`. The part after the slash
  must match the name the server reports at `GET /v1/models`.
- `--ai-provider` is a label of your choice. It must match the prefix of
  `--model`.
- `--ai-base-url` is the URL that ends in `/v1`. Plain `http` is allowed
  because internal model servers often run without TLS.

Setup verifies the route with one `GET <base-url>/models` request, then
saves it. After that, `process` needs no `--ai-*` flags:

```bash
cd .deepsec
pnpm deepsec process --agent pi --model local/glm-5.3-flash
```

To scan with an ad hoc endpoint without saving it, pass the flags to
`process` or `revalidate` directly:

```bash
pnpm deepsec process --agent pi --model local/glm-5.3-flash \
  --ai-provider local --ai-base-url http://gpu-host:8000/v1
```

### Servers that require a key

Name the environment variable that holds the key. deepsec sends it as
`Authorization: Bearer <key>` unless you choose another header:

```bash
GLM_API_KEY=... npx deepsec init \
  --agent pi --model local/glm-5.3-flash \
  --model-auth custom --ai-provider local \
  --ai-base-url https://llm.internal.example/v1 \
  --ai-api-key-env GLM_API_KEY \
  --ai-credential-header x-api-key:raw
```

Config stores only the variable name. Export the variable in each shell, or
add it to `.deepsec/.env.local`.

### How deepsec calls the server

A model name that Pi's built-in catalog does not know is registered as an
OpenAI chat-completions model on your base URL with conservative settings:
system messages instead of the `developer` role, `max_tokens` instead of
`max_completion_tokens`, no `store` field, no `reasoning_effort`, a
128K-token context window, and 16K output tokens per turn. Requests stream
and offer the read-only tools `read`, `grep`, `find`, and `ls`, so the server
must support tool calling. For vLLM, start it with
`--enable-auto-tool-choice` and the tool-call parser that matches the model.

A keyless route still sends `Authorization: Bearer no-key`, because Pi
requires a credential value. Servers that run without auth ignore it.

## Your own OpenAI or Anthropic key

```bash
MY_OPENAI_KEY=... npx deepsec init --agent codex \
  --model-auth direct --ai-provider openai --ai-api-key-env MY_OPENAI_KEY
```

Pass `--ai-base-url` to send requests to an internal OpenAI- or
Anthropic-compatible proxy instead of the public API. Codex needs an endpoint
that implements the OpenAI Responses API; Claude needs the Anthropic Messages
API.

## Machine-wide agent logins

```bash
npx deepsec init --model-auth local
```

deepsec configures no credential and skips its credential checks. The agent
uses whatever login `claude`, `codex`, or `pi` already has on the machine,
and talks to that vendor's API.

## What each agent is allowed to send

| Agent | Settings deepsec forces |
|---|---|
| Claude Code | `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`, `DISABLE_TELEMETRY=1`, `DISABLE_ERROR_REPORTING=1`, `DISABLE_AUTOUPDATER=1`, `DISABLE_BUG_COMMAND=1` in the child environment |
| Codex | `analytics.enabled=false`, `feedback.enabled=false`, `check_for_update_on_startup=false`, every `otel` exporter set to `none`, plugins and remote plugins off |
| Pi | `PI_OFFLINE=1`, `PI_SKIP_VERSION_CHECK=1`, and `PI_TELEMETRY=0`, which also drops Pi's attribution headers |

deepsec sets these values itself, so a host environment that re-enables them
has no effect.

The agents' own tools differ. Pi has no shell tool. Codex runs its shell with
network access turned off. Claude Code's Bash tool runs in an OS sandbox
without a network rule, so for a strict egress guarantee with `--agent claude`,
also block outbound traffic at the host or network layer.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Model route verification failed` | The base URL is wrong, or the server is down. | Check that `curl <base-url>/models` succeeds from the same machine. |
| `Pi model not found` | No `--ai-base-url` was given, and Pi's catalog doesn't know the model. | Add `--ai-base-url`, or rerun setup with `--model-auth custom`. |
| The server rejects requests with a tools error | The server was started without tool calling. | Enable tool calling on the server. |
| `Selected custom route requires <NAME>` | The route names a key variable that isn't set. | Export it, or add it to `.deepsec/.env.local`. |
| `Benchmark profiles name hosted models` | `--model-profile` picks from hosted models. | Pass `--model <provider>/<model>` instead. |
