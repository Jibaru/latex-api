<p align="center">
  <a href="https://latex-api.crafter.run">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
      <img src=".github/assets/banner-light.svg" alt="LaTeX API: compile LaTeX in the cloud with one HTTP call" width="100%">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@jibaru/latex-api-cli"><img src="https://img.shields.io/npm/v/@jibaru/latex-api-cli?label=cli&color=a8341f" alt="CLI on npm"></a>
  <a href="https://www.npmjs.com/package/@jibaru/latex-api-sdk"><img src="https://img.shields.io/npm/v/@jibaru/latex-api-sdk?label=sdk&color=a8341f" alt="SDK on npm"></a>
  <a href="https://github.com/jibaru/latex-api/actions/workflows/ci.yml"><img src="https://github.com/jibaru/latex-api/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="packages/openapi/openapi.json"><img src="https://img.shields.io/badge/OpenAPI-3.1-2a2622" alt="OpenAPI 3.1"></a>
  <img src="https://img.shields.io/badge/TeX%20Live-2026-2a2622" alt="TeX Live 2026">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2a2622" alt="MIT license"></a>
</p>

<p align="center">
  <a href="https://latex-api.crafter.run"><b>Website</b></a> ·
  <a href="https://latex-api.crafter.run/docs">Docs</a> ·
  <a href="https://latex-api.crafter.run/reference">API reference</a> ·
  <a href="https://latex-api.crafter.run/gallery">Gallery</a> ·
  <a href="https://latex-api.crafter.run/#playground">Playground</a>
</p>

<br>

Send a `.tex` file or a whole project and get back a PDF, with every LaTeX error as structured JSON (file, line, message). pdflatex, xelatex and lualatex run from TeX Live 2026 in a disposable, sandboxed container per job. Nothing to install, from a terminal, your code, CI or an AI agent.

<p align="center">
  <img src=".github/assets/cli-demo.gif" alt="The latex-api CLI compiles a paper, a CV, a poster, a brochure and a thesis; each PDF lands on a pile next to the terminal" width="820">
</p>

## Why

- **No TeX installation.** A full TeX Live is several gigabytes and minutes of setup on every laptop and CI runner. Here it is one request.
- **Errors you can act on.** Failures come back as [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem documents with `file:line` diagnostics, not a 2,000-line log.
- **Built for automation.** A typed SDK, a CLI with JSON output and stable exit codes, a GitHub Action, and an agent skill so Claude, Cursor and others can compile and fix LaTeX on their own.
- **Safe to expose.** No network inside the compiler, read-only root, seccomp, dropped capabilities, cgroup limits and shell escape off.

## Quick start

Create a free token at [latex-api.crafter.run](https://latex-api.crafter.run/sign-up), or let the CLI sign you in from the browser.

### CLI

```bash
npm i -g @jibaru/latex-api-cli
latex-api auth login              # approve a code in the browser
latex-api compile thesis/         # zips the folder, compiles it, writes thesis/main.pdf
latex-api compile cv.tex --watch  # recompile on every save
```

### HTTP

```bash
curl https://latex-api.crafter.run/v1/compile \
  -H "Authorization: Bearer $LATEX_API_TOKEN" \
  -H "Content-Type: text/x-tex" \
  --data-binary @main.tex -o main.pdf
```

The same endpoint takes JSON files, a multipart upload or a zip. Long builds go to `POST /v1/jobs` with polling, Server-Sent Events or a webhook.

### TypeScript

```ts
import { LatexApi } from "@jibaru/latex-api-sdk";

const api = new LatexApi({ apiKey: process.env.LATEX_API_TOKEN! });
const pdf = await api.compile({
  files: [{ path: "main.tex", content: "\\documentclass{article}\\begin{document}Hi\\end{document}" }],
}); // Uint8Array
```

### GitHub Action

Compile on every push, see LaTeX errors on the right line of the pull request diff, and keep a permanent link to the latest PDF:

```yaml
- uses: actions/checkout@v4
- uses: jibaru/latex-api/packages/action@main
  with:
    token: ${{ secrets.LATEX_API_TOKEN }}
    path: thesis
    link: thesis   # → https://latex-api.crafter.run/d/<you>/thesis
```

### AI agents

```bash
latex-api skill install           # Claude Code; --target agents|cursor|<dir> for others
npx skills add jibaru/latex-api   # or straight from this repository
```

The agent learns to compile, read the diagnostics, fix the source and try again.

## Templates

Start from a template that is known to compile, or from one of the community [gallery](https://latex-api.crafter.run/gallery), searchable by meaning in any language.

<p align="center">
  <img src=".github/assets/templates.png" alt="First pages of the built-in templates: an IEEE conference paper, an Awesome-CV résumé, an infographic poster, a Spanish report and a tri-fold brochure" width="100%">
</p>

```bash
latex-api templates init cv-awesome my-cv
latex-api gallery search "tesis con normas apa"
```

Built in: `ieee-conference`, `ieee-journal`, `cv-awesome`, `cv-altacv`, `infographic-poster`, `report-es`, `trifold-brochure`.

## Features

| | |
|---|---|
| **Sync and async** | `POST /v1/compile` answers with the PDF in up to 60 s; `POST /v1/jobs` queues longer builds with polling, SSE and webhooks |
| **Any project shape** | Raw `.tex`, JSON files, multipart or zip. Entrypoint and engine are detected (`% !TEX program = xelatex`); bibtex and biber run when needed |
| **Structured diagnostics** | Errors and warnings with file, line and context, plus the full log |
| **[Permanent links](https://latex-api.crafter.run/docs/links)** | `/d/<handle>/<slug>` always shows the latest successful build. A failed build keeps the last good PDF online; the last 10 versions are kept with their commit |
| **[Community gallery](https://latex-api.crafter.run/docs/gallery)** | Publish templates under CC-BY 4.0, search them semantically, star and reuse them |
| **Cache** | Identical projects are served from a content-addressed cache |
| **Accounts** | Sign in from the browser, personal tokens with expiry, a dashboard for tokens and links |
| **Open contract** | [OpenAPI 3.1](packages/openapi/openapi.json); the SDK and the docs are generated from it |

## How it works

```mermaid
flowchart LR
  A["CLI · SDK · Action · curl"] -->|"files, zip or .tex"| B["API<br/>Next.js + Hono"]
  B -->|"cache hit"| A
  B --> C[("Postgres<br/>jobs · links · gallery")]
  B -->|"one container per job"| D["TeX Live 2026<br/>no network · seccomp · read-only"]
  D -->|"PDF + log"| B
  B -->|"PDF or diagnostics"| A
```

The core is hexagonal: the domain and use cases in `packages/core` know nothing about HTTP, Docker or Postgres; adapters in `packages/infra` plug them in.

## Repository

```
apps/api            Next.js 16 + Hono API (OpenAPI 3.1, Scalar at /reference)
apps/web            Landing page, dashboard, gallery and documentation (Fumadocs)
packages/core       Domain model, ports and use cases (no runtime dependencies)
packages/infra      Adapters: Docker sibling compiler, filesystem, Postgres, pg-boss, zip
packages/templates  Built-in templates and their manifest format
packages/openapi    Exported OpenAPI document
packages/sdk        TypeScript SDK            → npm @jibaru/latex-api-sdk
packages/cli        Command-line client       → npm @jibaru/latex-api-cli
packages/action     GitHub Action (bundled into dist/)
skills/latex-api    Agent skill shipped with the CLI
docker/             Compiler image (TeX Live 2026), compose files, seccomp profile
```

## Development

Requirements: Node 22, pnpm 9 and Docker.

```bash
pnpm install
docker build -t latex-compiler:dev docker/compiler      # ~10 min the first time
cp apps/api/.env.example apps/api/.env                  # API_KEYS, COMPILER_IMAGE=latex-compiler:dev
pnpm --filter @latex-api/api dev                        # http://localhost:3000
pnpm --filter @latex-api/web dev                        # http://localhost:3001
pnpm test                                               # unit tests
RUN_DOCKER_TESTS=1 pnpm --filter @latex-api/infra test  # against the real compiler
pnpm --filter @latex-api/templates test:integration     # compile every template
```

Without `DATABASE_URL` the API keeps jobs in memory and runs them inline, which is enough for local work. With Postgres it uses pg-boss for durable queues.

## Self-hosting

`docker/compose.local.yaml` runs the whole stack (Postgres, compiler image, API and web); `docker/compose.dokploy.yaml` is the production layout that pulls images from GHCR. The API needs the Docker socket to start compile containers and a host directory shared with them. See the [self-hosting guide](https://latex-api.crafter.run/docs/self-hosting) and the [security model](https://latex-api.crafter.run/docs/security).

## License

[MIT](LICENSE) © Ignacio Rueda. Template classes keep their own licenses (see each `manifest.json`); gallery templates are CC-BY 4.0 and credit their authors.
