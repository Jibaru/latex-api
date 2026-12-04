// Minimal GitHub Actions runner protocol (inputs, outputs, annotations, summary) so the bundled
// action has no dependency besides the SDK. See https://docs.github.com/actions/reference/workflow-commands-for-github-actions
import { appendFileSync } from "node:fs";
import { EOL } from "node:os";

export interface Runner {
  input(name: string): string;
  setOutput(name: string, value: string | number): void;
  mask(secret: string): void;
  info(message: string): void;
  annotate(
    level: "error" | "warning" | "notice",
    message: string,
    where?: { file?: string; line?: number; title?: string },
  ): void;
  summary(markdown: string): void;
  fail(message: string): void;
}

function escapeData(s: string): string {
  return s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

function escapeProperty(s: string): string {
  return escapeData(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
}

/** Appends `name<<delimiter` blocks, the multiline-safe format of GITHUB_OUTPUT. */
function appendKeyValue(file: string, name: string, value: string): void {
  const delimiter = `ghadelimiter_${Math.random().toString(36).slice(2)}`;
  appendFileSync(file, `${name}<<${delimiter}${EOL}${value}${EOL}${delimiter}${EOL}`);
}

export function githubRunner(
  env: NodeJS.ProcessEnv = process.env,
  write: (line: string) => void = (line) => process.stdout.write(`${line}${EOL}`),
): Runner {
  let failed = false;
  return {
    input(name) {
      return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
    },
    setOutput(name, value) {
      if (env.GITHUB_OUTPUT) appendKeyValue(env.GITHUB_OUTPUT, name, String(value));
      else write(`::set-output name=${name}::${escapeData(String(value))}`);
    },
    mask(secret) {
      if (secret) write(`::add-mask::${escapeData(secret)}`);
    },
    info(message) {
      write(message);
    },
    annotate(level, message, where = {}) {
      const props = Object.entries({ file: where.file, line: where.line, title: where.title })
        .filter(([, v]) => v !== undefined && v !== "")
        .map(([k, v]) => `${k}=${escapeProperty(String(v))}`)
        .join(",");
      write(`::${level}${props ? ` ${props}` : ""}::${escapeData(message)}`);
    },
    summary(markdown) {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}${EOL}`);
    },
    fail(message) {
      if (!failed) write(`::error::${escapeData(message)}`);
      failed = true;
      process.exitCode = 1;
    },
  };
}
