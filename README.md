# deepsec

[`deepsec`](https://deepsec.sh) is an agent-powered vulnerability scanner that you can run in your own infrastructure, optimized to perform on-demand review of all code in existing 
large-scale repos.

`deepsec` is designed to surface hard-to-find issues that have been lurking in applications for a long time. It is configured to use the best models at maximum thinking levels (tunable via `--thinking-level`, see [models](https://github.com/vercel-labs/deepsec/blob/main/docs/models.md)), meaning scans can cost thousands or even tens-of-thousands of dollars for large codebases. Our customers have found the cost worth it for how quickly they were able to patch vulnerabilities that would have otherwise gone unfixed.

For large codebases, work fans out across worker machines in parallel.
If a run is interrupted or errors out partway through, just re-run the same
command — deepsec picks up where it left off, skipping files it already
analyzed and only investigating the rest.

<p>
  <a href="https://vercel.com/labs#labs-products"><img alt="Vercel Labs Product" src="https://img.shields.io/badge/LABS-PRODUCT-0a0a0a.svg?style=for-the-badge&amp;logo=Vercel&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/deepsec"><img alt="npm version: deepsec" src="https://img.shields.io/npm/v/deepsec.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://github.com/vercel-labs/deepsec/blob/main/LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/github/license/vercel-labs/deepsec.svg?style=for-the-badge&amp;labelColor=000000" height="28"></a>
  <a href="https://www.npmjs.com/package/deepsec"><img alt="npm downloads per month: deepsec" src="https://img.shields.io/npm/dm/deepsec.svg?style=for-the-badge&amp;labelColor=000000&amp;label=npm%20downloads" height="28"></a>
</p>

## Get started

From the root of the repository you want to scan:

```bash
npx deepsec init
```

The command guides you through everything. It asks you to pick an AI model
(with benchmark scores and prices to compare) and how to pay for model
usage — a self-hosted OpenAI-compatible model, your own OpenAI/Anthropic
key, or an existing `claude`/`codex` login — and then
works unattended: it studies your codebase, scans it, and runs the AI
review. The only thing it adds to your repository is a `.deepsec/` folder
where all of its state and findings live.

If the run is interrupted for any reason — Ctrl-C, lost connection, a
spending limit — run `npx deepsec init` again and it continues where it
left off. To cap what a run may spend or how long it may take:

```bash
npx deepsec init --max-cost-usd 100 --max-duration 2h
```

When the scan finishes, the dashboard stays open and offers to revalidate
the findings or to print a prompt that has your coding agent fix them. To
get a readable report yourself:

```bash
cd .deepsec
pnpm deepsec export --format md-dir --out ./findings
```

For later scans, work from inside `.deepsec/`:

```bash
pnpm deepsec scan        # fast pattern scan, free
pnpm deepsec process     # AI review of new candidates
pnpm deepsec revalidate  # optional, cuts false-positive rate
pnpm deepsec verify      # optional, checks citations and fires PoCs at staging
pnpm deepsec export --format md-dir --out ./findings
```

The [getting started guide](https://github.com/vercel-labs/deepsec/blob/main/docs/getting-started.md)
covers all of this in more detail, including using your own OpenAI or
Anthropic API key and running from CI or a coding agent.

## Docs

After initialization, agents can read the exact documentation matching the
installed CLI at `.deepsec/node_modules/deepsec/SKILL.md` and
`.deepsec/node_modules/deepsec/dist/docs/`. Setup errors expose these as
absolute machine-readable paths.

- [Getting started](https://github.com/vercel-labs/deepsec/blob/main/docs/getting-started.md) — set up and run your first scan
- [Reviewing changes](https://github.com/vercel-labs/deepsec/blob/main/docs/reviewing-changes.md) — `process --diff` and CI gating
- [Supported technology](https://github.com/vercel-labs/deepsec/blob/main/docs/supported-tech.md) — built-in coverage
- [Generated and hand-authored matchers](https://github.com/vercel-labs/deepsec/blob/main/docs/writing-matchers.md)
- [Configuration](https://github.com/vercel-labs/deepsec/blob/main/docs/configuration.md)
- [Plugins](https://github.com/vercel-labs/deepsec/blob/main/docs/plugins.md)
- [Models](https://github.com/vercel-labs/deepsec/blob/main/docs/models.md)
- [Model access](https://github.com/vercel-labs/deepsec/blob/main/docs/model-access.md)
- [Architecture](https://github.com/vercel-labs/deepsec/blob/main/docs/architecture.md)
- [Data layout](https://github.com/vercel-labs/deepsec/blob/main/docs/data-layout.md)
- [FAQ](https://github.com/vercel-labs/deepsec/blob/main/docs/faq.md)
- [Samples](https://github.com/vercel-labs/deepsec/tree/main/samples)
- [Contributing](https://github.com/vercel-labs/deepsec/blob/main/CONTRIBUTING.md)

## AI provider

deepsec sends traffic only to the model endpoint you configure, and it has
no telemetry. To use a self-hosted OpenAI-compatible model, such as GLM 5.3
Flash served by vLLM, run:

```bash
npx deepsec init --agent pi --model local/glm-5.3-flash \
  --model-auth custom --ai-provider local --ai-base-url http://gpu-host:8000/v1
```

You can instead use your own OpenAI or Anthropic key with
`--model-auth direct`, or an existing `claude`/`codex` login with
`--model-auth local`. Deepsec only ever stores the *name* of the
environment variable holding a key, never the key itself. See
[model access](https://github.com/vercel-labs/deepsec/blob/main/docs/model-access.md)
for the full reference.

If a `process` or `revalidate` run halts because the upstream credential
ran out of quota or credits, deepsec stops gracefully and tells you
what ran out. Re-run the same command afterward and it picks up
where it left off.

## Security model of deepsec itself

Treat `deepsec` like a coding agent with full shell access on the enviroment that it is
running on. It is designed to run on trusted inputs (your source code) but you may still
be concerned about prompt injection due to external dependencies or vendored code.

Codex runs its shell without network access, and Pi has only read-only
file tools. Claude Code's Bash tool has no network rule, so block outbound
traffic at the host when you need a strict egress guarantee.

## Workflow reference

| Command         | What it does                                             |
|-----------------|----------------------------------------------------------|
| `scan`          | Find candidate sites with regex matchers (fast, no AI)   |
| `process`       | AI investigation; emits findings + recommendation        |
| `process --diff`| PR-mode: scan + investigate only files changed in a diff |
| `triage`        | Lightweight P0/P1/P2 classification (cheaper model)      |
| `revalidate`    | Re-check existing findings; checks git history for fixes |
| `verify`        | Check citations; fire PoCs at an allowlisted staging URL |
| `enrich`        | Add git committer info + (with a plugin) ownership data  |
| `report`        | Markdown + JSON summary for one project                  |
| `export`        | Per-finding JSON or directory of markdown files          |
| `metrics`       | Cross-project counts: severities, vulns by type, TPs     |
| `status`        | Snapshot of the project mirror                           |

## License

Apache 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
