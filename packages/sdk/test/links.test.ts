import { describe, expect, it } from "vitest";
import { CompileFailedError, LatexApi } from "../src/index";
import { json, PDF, problem, stubFetch } from "./helpers";

function api(responder: Parameters<typeof stubFetch>[0]) {
  const stub = stubFetch(responder);
  const client = new LatexApi({ baseUrl: "https://api.test", apiKey: "secret", fetch: stub.fetch });
  return { client, calls: stub.calls };
}

const LINK = {
  handle: "ada",
  slug: "thesis",
  title: "Thesis",
  visibility: "unlisted",
  currentVersion: 2,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-04T00:00:00.000Z",
  links: {
    web: "https://api.test/d/ada/thesis",
    pdf: "https://api.test/v1/d/ada/thesis/pdf",
    thumbnail: "https://api.test/v1/d/ada/thesis/thumbnail?v=2",
    self: "https://api.test/v1/links/thesis",
  },
  canEdit: true,
  versions: [],
};

describe("links", () => {
  it("builds a project into a link as multipart with the source fields", async () => {
    const { client, calls } = api(() =>
      json(
        { link: LINK, version: { version: 2 }, job: { id: "j1", cached: false, durationMs: 9 } },
        201,
      ),
    );
    const out = await client.links.build("thesis", {
      files: [{ path: "main.tex", content: "\\documentclass{article}" }],
      visibility: "public",
      title: "Thesis",
      source: { repo: "ada/thesis", commit: "abc1234", url: "https://github.com/ada/thesis" },
    });
    expect(out.link.links.web).toBe("https://api.test/d/ada/thesis");
    const req = calls[0]!;
    expect(req.method).toBe("POST");
    expect(req.url.pathname).toBe("/v1/links/thesis/builds");
    expect(req.headers.get("authorization")).toBe("Bearer secret");
    expect(req.formData?.get("visibility")).toBe("public");
    expect(req.formData?.get("commit")).toBe("abc1234");
    expect(req.formData?.get("sourceUrl")).toBe("https://github.com/ada/thesis");
    expect((req.formData?.get("files") as File | null)?.name).toBe("main.tex");
  });

  it("throws CompileFailedError and keeps the link in the problem", async () => {
    const { client } = api(() =>
      problem(422, "compile_failed", {
        jobId: "j2",
        diagnostics: [
          { severity: "error", message: "Undefined control sequence", file: "main.tex", line: 3 },
        ],
        errors: 1,
        warnings: 0,
        link: { ...LINK, lastBuild: { status: "failed", at: "2026-12-04T00:00:00.000Z" } },
      }),
    );
    const error = await client.links
      .build("thesis", { files: [{ path: "main.tex", content: "x" }] })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CompileFailedError);
    expect((error as CompileFailedError).problem?.link).toBeTruthy();
  });

  it("lists, resolves and downloads a version", async () => {
    const { client, calls } = api((req) => {
      if (req.url.pathname === "/v1/links")
        return json({ handle: "ada", usedBytes: 10, limits: {}, links: [LINK] });
      if (req.url.pathname.endsWith("/pdf"))
        return new Response(PDF, { headers: { "content-type": "application/pdf" } });
      return json({ link: LINK });
    });
    expect((await client.links.list()).handle).toBe("ada");
    expect((await client.links.resolve("ada", "thesis")).slug).toBe("thesis");
    const pdf = await client.links.pdf("ada", "thesis", { version: 1 });
    expect(pdf).toEqual(PDF);
    expect(calls[2]!.url.pathname).toBe("/v1/d/ada/thesis/pdf");
    expect(calls[2]!.url.searchParams.get("v")).toBe("1");
  });
});
