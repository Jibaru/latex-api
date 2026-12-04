import { promises as fs } from "node:fs";
import path from "node:path";
import {
  CompileFailedError,
  type Diagnostic,
  LatexApi,
  LatexApiError,
  type LatexApiOptions,
  type LinkBuildSourceInput,
  type LinkVisibility,
  packDirectory,
} from "@jibaru/latex-api-sdk";
import type { Runner } from "./runner";

export const ACTION_VERSION = "1.0.0";
const ENGINES = ["pdflatex", "xelatex", "lualatex"] as const;
const BIBLIOGRAPHY = ["auto", "bibtex", "biber", "none"] as const;
const VISIBILITIES = ["public", "unlisted", "private"] as const;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
/** Annotations past this many are summarized; GitHub shows at most 10 per step anyway. */
const MAX_ANNOTATIONS = 20;

type ApiFactory = (options: LatexApiOptions) => LatexApi;

class InputError extends Error {}

function oneOf<T extends string>(
  runner: Runner,
  name: string,
  allowed: readonly T[],
): T | undefined {
  const value = runner.input(name);
  if (!value) return undefined;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new InputError(`Input "${name}" must be one of ${allowed.join(", ")}, got "${value}"`);
  }
  return value as T;
}

/** Repository-relative POSIX path of a diagnostic, for annotations on the diff. */
export function annotationPath(projectRel: string, file: string | undefined): string | undefined {
  if (!file || path.isAbsolute(file) || file.startsWith("/")) return undefined;
  const joined = path.posix.normalize(path.posix.join(projectRel.split(path.sep).join("/"), file));
  return joined.startsWith("..") ? undefined : joined.replace(/^\.\//, "");
}

export function sourceFromEnv(env: NodeJS.ProcessEnv): LinkBuildSourceInput | undefined {
  if (!env.GITHUB_REPOSITORY || !env.GITHUB_SHA) return undefined;
  const server = env.GITHUB_SERVER_URL ?? "https://github.com";
  return {
    repo: env.GITHUB_REPOSITORY,
    commit: env.GITHUB_SHA,
    ref: env.GITHUB_REF,
    url: env.GITHUB_RUN_ID
      ? `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : `${server}/${env.GITHUB_REPOSITORY}/commit/${env.GITHUB_SHA}`,
  };
}

function pdfNameFor(entrypoint: string | undefined): string {
  const base = entrypoint ? path.posix.basename(entrypoint) : "output";
  return `${base.replace(/\.(tex|ltx|latex)$/i, "") || "output"}.pdf`;
}

function cell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export async function run(
  runner: Runner,
  env: NodeJS.ProcessEnv = process.env,
  makeApi: ApiFactory = (options) => new LatexApi(options),
): Promise<void> {
  try {
    await runInner(runner, env, makeApi);
  } catch (error) {
    if (error instanceof InputError) return runner.fail(error.message);
    if (error instanceof LatexApiError) {
      const hint =
        error.status === 401
          ? " Check the `token` input: create a token at https://latex-api.crafter.run/dashboard/tokens and store it as a secret."
          : error.status === 403
            ? " Links need a personal token (lta_…), not an operator key."
            : error.status === 429
              ? " Rate limited; retry later."
              : "";
      return runner.fail(`${error.message}${hint}`);
    }
    runner.fail(error instanceof Error ? error.message : String(error));
  }
}

async function runInner(runner: Runner, env: NodeJS.ProcessEnv, makeApi: ApiFactory) {
  const token = runner.input("token");
  if (!token) {
    throw new InputError(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: workflow syntax shown to the user
      "The `token` input is empty. Add a personal API token as a secret (e.g. LATEX_API_TOKEN) and pass `token: ${{ secrets.LATEX_API_TOKEN }}`.",
    );
  }
  runner.mask(token);

  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  const projectRel = runner.input("path") || ".";
  const projectDir = path.resolve(workspace, projectRel);
  const stat = await fs.stat(projectDir).catch(() => undefined);
  if (!stat?.isDirectory()) throw new InputError(`Input "path" is not a directory: ${projectRel}`);

  const entrypoint = runner.input("entrypoint") || undefined;
  const engine = oneOf(runner, "engine", ENGINES);
  const bibliography = oneOf(runner, "bibliography", BIBLIOGRAPHY);
  const visibility = oneOf(runner, "visibility", VISIBILITIES) as LinkVisibility | undefined;
  const timeoutRaw = runner.input("timeout");
  const timeoutMs = timeoutRaw ? Number(timeoutRaw) : undefined;
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0)) {
    throw new InputError(`Input "timeout" must be a positive number of milliseconds`);
  }
  const slug = runner.input("link") || undefined;
  if (slug && !SLUG.test(slug)) {
    throw new InputError(
      `Input "link" must be 1-60 characters of a-z, 0-9 and '-', starting and ending with a letter or digit`,
    );
  }
  const title = runner.input("title") || undefined;
  const failOnError = runner.input("fail-on-error").toLowerCase() !== "false";
  const options = { timeoutMs, bibliography };

  const api = makeApi({
    baseUrl: runner.input("api-url") || undefined,
    apiKey: token,
    userAgent: `latex-api-action/${ACTION_VERSION}`,
  });

  runner.info(`Packing ${projectRel}`);
  const zip = await packDirectory(projectDir);

  let pdf: Uint8Array;
  let jobId: string;
  let usedEntrypoint = entrypoint;
  let linkInfo: { url: string; pdfUrl: string; version: number; title: string } | undefined;

  try {
    if (slug) {
      runner.info(`Building into link "${slug}" (${zip.byteLength} bytes)`);
      const result = await api.links.build(slug, {
        zip,
        entrypoint,
        engine,
        title,
        visibility,
        source: sourceFromEnv(env),
        options,
      });
      jobId = result.job.id;
      usedEntrypoint = result.version.entrypoint;
      pdf = await api.links.pdf(result.link.handle, result.link.slug, {
        version: result.version.version,
      });
      linkInfo = {
        url: result.link.links.web,
        pdfUrl: result.link.links.pdf,
        version: result.version.version,
        title: result.link.title,
      };
    } else {
      runner.info(`Compiling (${zip.byteLength} bytes)`);
      const result = await api.compile({ zip, entrypoint, engine, options }, { accept: "json" });
      if (!("job" in result) || !result.job) throw new Error("Unexpected response from the API");
      const job = result.job;
      if (job.status !== "succeeded") {
        throw new CompileFailedError(job.error?.message ?? "LaTeX reported errors", {
          status: 422,
          code: "compile_failed",
          problem: {
            type: "",
            title: "compile_failed",
            status: 422,
            detail: job.error?.message ?? "LaTeX reported errors",
            code: "compile_failed",
            jobId: job.id,
            diagnostics: job.result?.diagnostics ?? [],
            errors: job.result?.errors ?? 0,
            warnings: job.result?.warnings ?? 0,
            logUrl: job.result?.logUrl,
          },
        } as never);
      }
      jobId = job.id;
      usedEntrypoint = job.entrypoint;
      pdf = await api.jobs.pdf(job.id);
    }
  } catch (error) {
    if (!(error instanceof CompileFailedError)) throw error;
    reportFailure(runner, error, projectRel, slug, failOnError);
    return;
  }

  const outputRel =
    runner.input("output") ||
    path.posix.join(projectRel.split(path.sep).join("/"), pdfNameFor(usedEntrypoint));
  const outputPath = path.resolve(workspace, outputRel);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, pdf);

  runner.setOutput("pdf", outputRel);
  runner.setOutput("job-id", jobId);
  runner.setOutput("errors", 0);
  if (linkInfo) {
    runner.setOutput("url", linkInfo.url);
    runner.setOutput("pdf-url", linkInfo.pdfUrl);
    runner.setOutput("version", linkInfo.version);
  }
  runner.info(`PDF written to ${outputRel} (${pdf.byteLength} bytes)`);
  if (linkInfo) runner.info(`Published version ${linkInfo.version}: ${linkInfo.url}`);

  const lines = [
    "### ✅ LaTeX compiled",
    "",
    "| | |",
    "|---|---|",
    `| PDF | \`${cell(outputRel)}\` (${Math.round(pdf.byteLength / 1024)} KB) |`,
  ];
  if (linkInfo) {
    lines.push(
      `| Link | [${cell(linkInfo.title)}](${linkInfo.url}) · version ${linkInfo.version} |`,
    );
    lines.push(`| Latest PDF | ${linkInfo.pdfUrl} |`);
  }
  lines.push(`| Job | \`${jobId}\` |`, "");
  runner.summary(lines.join("\n"));
}

function reportFailure(
  runner: Runner,
  error: CompileFailedError,
  projectRel: string,
  slug: string | undefined,
  failOnError: boolean,
): void {
  const diagnostics = error.diagnostics.filter((d: Diagnostic) => d.severity === "error");
  diagnostics.slice(0, MAX_ANNOTATIONS).forEach((d: Diagnostic) => {
    const file = annotationPath(projectRel, d.file);
    runner.annotate(
      failOnError ? "error" : "warning",
      d.context ? `${d.message}\n${d.context}` : d.message,
      {
        file,
        line: file ? d.line : undefined,
        title: "LaTeX error",
      },
    );
  });
  const count = error.errors || diagnostics.length;
  if (error.jobId) runner.setOutput("job-id", error.jobId);
  runner.setOutput("errors", count);
  runner.setOutput("pdf", "");

  const link = error.problem?.link as
    | { currentVersion?: number | null; links?: { web?: string } }
    | undefined;
  const lines = [`### ❌ LaTeX reported ${count} ${count === 1 ? "error" : "errors"}`, ""];
  if (diagnostics.length) {
    lines.push("| File | Line | Message |", "|---|---|---|");
    for (const d of diagnostics.slice(0, 50)) {
      lines.push(
        `| ${cell(annotationPath(projectRel, d.file) ?? d.file ?? "")} | ${d.line ?? ""} | ${cell(d.message)} |`,
      );
    }
    lines.push("");
  } else {
    lines.push(error.message, "");
  }
  if (slug && link?.links?.web) {
    lines.push(
      link.currentVersion
        ? `The link ${link.links.web} still shows version ${link.currentVersion}.`
        : `The link ${link.links.web} has no successful build yet.`,
      "",
    );
  }
  if (error.logUrl) lines.push(`Full log (owner only, kept 24 h): ${error.logUrl}`, "");
  runner.summary(lines.join("\n"));

  const message = `LaTeX reported ${count} ${count === 1 ? "error" : "errors"}; see the annotations and the job summary`;
  if (failOnError) runner.fail(message);
  else runner.annotate("warning", `${message} (fail-on-error is false)`);
}
