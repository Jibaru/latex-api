import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LatexApi } from "@jibaru/latex-api-sdk";
import { beforeEach, describe, expect, it } from "vitest";
import { annotationPath, run, sourceFromEnv } from "../src/main";
import type { Runner } from "../src/runner";

const PDF = new TextEncoder().encode("%PDF-1.7\n%%EOF");

function fakeRunner(inputs: Record<string, string>) {
  const calls = {
    outputs: {} as Record<string, string>,
    annotations: [] as Array<{ level: string; message: string; file?: string; line?: number }>,
    summary: "",
    failed: undefined as string | undefined,
    masked: [] as string[],
  };
  const runner: Runner = {
    input: (name) => inputs[name] ?? "",
    setOutput: (name, value) => {
      calls.outputs[name] = String(value);
    },
    mask: (s) => calls.masked.push(s),
    info: () => undefined,
    annotate: (level, message, where = {}) => calls.annotations.push({ level, message, ...where }),
    summary: (md) => {
      calls.summary += md;
    },
    fail: (message) => {
      calls.failed = message;
    },
  };
  return { runner, calls };
}

function apiWith(responder: (url: URL, init: RequestInit | undefined) => Response) {
  const requests: URL[] = [];
  return {
    requests,
    make: () =>
      new LatexApi({
        baseUrl: "https://api.test",
        apiKey: "lta_test",
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : String(input));
          requests.push(url);
          return responder(url, init);
        }) as typeof fetch,
      }),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let workspace: string;
const env = () => ({
  GITHUB_WORKSPACE: workspace,
  GITHUB_REPOSITORY: "ada/thesis",
  GITHUB_SHA: "4f2c1e9aa",
  GITHUB_REF: "refs/heads/main",
  GITHUB_RUN_ID: "7",
});

beforeEach(() => {
  workspace = mkdtempSync(path.join(os.tmpdir(), "latex-action-"));
  const dir = path.join(workspace, "thesis");
  mkdirSync(dir);
  writeFileSync(
    path.join(dir, "main.tex"),
    "\\documentclass{article}\\begin{document}Hi\\end{document}",
  );
});

describe("GitHub Action", () => {
  it("builds into a link, writes the PDF and sets outputs", async () => {
    const api = apiWith((url) => {
      if (url.pathname === "/v1/links/thesis/builds") {
        return json(
          {
            link: {
              handle: "ada",
              slug: "thesis",
              title: "Thesis",
              links: {
                web: "https://api.test/d/ada/thesis",
                pdf: "https://api.test/v1/d/ada/thesis/pdf",
              },
            },
            version: { version: 3, entrypoint: "main.tex" },
            job: { id: "job_1", cached: false, durationMs: 10 },
          },
          201,
        );
      }
      if (url.pathname === "/v1/d/ada/thesis/pdf") {
        expect(url.searchParams.get("v")).toBe("3");
        return new Response(PDF, { headers: { "content-type": "application/pdf" } });
      }
      return json({}, 404);
    });
    const { runner, calls } = fakeRunner({ token: "lta_test", path: "thesis", link: "thesis" });
    await run(runner, env(), api.make);
    expect(calls.failed).toBeUndefined();
    expect(calls.masked).toEqual(["lta_test"]);
    expect(calls.outputs).toMatchObject({
      pdf: "thesis/main.pdf",
      "job-id": "job_1",
      url: "https://api.test/d/ada/thesis",
      version: "3",
      errors: "0",
    });
    expect(readFileSync(path.join(workspace, "thesis", "main.pdf"))).toEqual(Buffer.from(PDF));
    expect(calls.summary).toContain("version 3");
  });

  it("annotates LaTeX errors on the right file and line, then fails", async () => {
    const api = apiWith(
      () =>
        new Response(
          JSON.stringify({
            type: "x",
            title: "compile failed",
            status: 422,
            detail: "LaTeX reported errors",
            code: "compile_failed",
            jobId: "job_2",
            errors: 1,
            warnings: 0,
            diagnostics: [
              {
                severity: "error",
                message: "Undefined control sequence",
                file: "./chapters/intro.tex",
                line: 12,
                context: "l.12 \\foo",
              },
              { severity: "warning", message: "Overfull \\hbox", file: "main.tex", line: 3 },
            ],
            link: { currentVersion: 2, links: { web: "https://api.test/d/ada/thesis" } },
          }),
          { status: 422, headers: { "content-type": "application/problem+json" } },
        ),
    );
    const { runner, calls } = fakeRunner({ token: "lta_test", path: "thesis", link: "thesis" });
    await run(runner, env(), api.make);
    expect(calls.annotations).toEqual([
      expect.objectContaining({
        level: "error",
        file: "thesis/chapters/intro.tex",
        line: 12,
        message: "Undefined control sequence\nl.12 \\foo",
      }),
    ]);
    expect(calls.outputs.errors).toBe("1");
    expect(calls.summary).toContain("still shows version 2");
    expect(calls.failed).toMatch(/1 error/);
  });

  it("only warns when fail-on-error is false", async () => {
    const api = apiWith(() =>
      json({ code: "compile_failed", status: 422, detail: "x", errors: 1, diagnostics: [] }, 422),
    );
    const { runner, calls } = fakeRunner({ token: "t", path: "thesis", "fail-on-error": "false" });
    await run(runner, env(), api.make);
    expect(calls.failed).toBeUndefined();
    expect(calls.annotations.at(-1)?.level).toBe("warning");
  });

  it("explains a missing token and bad inputs", async () => {
    const a = fakeRunner({});
    await run(a.runner, env(), () => {
      throw new Error("not called");
    });
    expect(a.calls.failed).toMatch(/token/);
    const b = fakeRunner({ token: "t", path: "thesis", link: "Bad Slug" });
    await run(b.runner, env(), () => {
      throw new Error("not called");
    });
    expect(b.calls.failed).toMatch(/Input "link"/);
  });
});

describe("helpers", () => {
  it("maps diagnostic files to repository paths", () => {
    expect(annotationPath(".", "main.tex")).toBe("main.tex");
    expect(annotationPath("docs/thesis", "./ch/1.tex")).toBe("docs/thesis/ch/1.tex");
    expect(annotationPath("thesis", "/usr/share/texmf/foo.sty")).toBeUndefined();
    expect(annotationPath("thesis", undefined)).toBeUndefined();
  });

  it("links the build to the workflow run", () => {
    expect(
      sourceFromEnv({ GITHUB_REPOSITORY: "a/b", GITHUB_SHA: "c", GITHUB_RUN_ID: "9" })?.url,
    ).toBe("https://github.com/a/b/actions/runs/9");
    expect(sourceFromEnv({})).toBeUndefined();
  });
});
