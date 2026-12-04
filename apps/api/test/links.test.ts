import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { auth, bobSession, session, TEX, testContainer } from "./helpers";

type Ctx = Awaited<ReturnType<typeof testContainer>>;
const json = { "content-type": "application/json" };

interface LinkDto {
  handle: string;
  slug: string;
  title: string;
  visibility: string;
  currentVersion: number | null;
  lastBuild?: {
    status: string;
    version?: number;
    errors?: number;
    jobId?: string;
    source?: unknown;
  };
  links: { web: string; pdf: string; thumbnail: string };
  versions: Array<{ version: number; fileCount: number; source?: { commit?: string } }>;
  canEdit: boolean;
}

describe("permanent links", () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await testContainer();
  });
  afterEach(async () => {
    await ctx.cleanup();
  });

  async function build(slug: string, extra: Record<string, unknown> = {}, headers = session) {
    const res = await ctx.app.request(`/v1/links/${slug}/builds`, {
      method: "POST",
      headers: { ...headers, ...json },
      body: JSON.stringify({ files: [{ path: "main.tex", content: TEX }], ...extra }),
    });
    return {
      res,
      body: (await res.json()) as { link: LinkDto; version: { version: number }; code?: string },
    };
  }

  it("creates a link on the first build and serves the PDF at a stable URL", async () => {
    const { res, body } = await build("thesis", {
      title: "My thesis",
      source: { repo: "ada/thesis", commit: "abc1234" },
    });
    expect(res.status).toBe(201);
    expect(body.link).toMatchObject({
      handle: "user",
      slug: "thesis",
      title: "My thesis",
      visibility: "unlisted",
      currentVersion: 1,
      canEdit: true,
      lastBuild: { status: "succeeded", version: 1 },
    });
    expect(body.link.links.web).toBe("http://api.test/d/user/thesis");
    expect(body.link.links.pdf).toBe("http://api.test/v1/d/user/thesis/pdf");
    expect(res.headers.get("location")).toBe("http://api.test/d/user/thesis");

    // Anyone can read an unlisted link, without a credential.
    const pdf = await ctx.app.request("/v1/d/user/thesis/pdf");
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("x-link-version")).toBe("1");
    const etag = pdf.headers.get("etag")!;
    const again = await ctx.app.request("/v1/d/user/thesis/pdf", {
      headers: { "if-none-match": etag },
    });
    expect(again.status).toBe(304);

    const thumb = await ctx.app.request("/v1/d/user/thesis/thumbnail");
    expect(thumb.headers.get("content-type")).toBe("image/png");

    const pub = (await (await ctx.app.request("/v1/d/user/thesis")).json()) as { link: LinkDto };
    expect(pub.link.canEdit).toBe(false);
    expect(pub.link.lastBuild?.jobId).toBeUndefined();
    expect(pub.link.versions[0]?.source?.commit).toBe("abc1234");
  });

  it("adds a version per build and keeps the URL", async () => {
    await build("thesis");
    const second = await build("thesis", {
      files: [{ path: "main.tex", content: TEX.replace("Hello", "Hello again") }],
    });
    expect(second.res.status).toBe(201);
    expect(second.body.link.currentVersion).toBe(2);
    expect(second.body.link.versions.map((v) => v.version)).toEqual([2, 1]);

    const v1 = await ctx.app.request("/v1/d/user/thesis/pdf?v=1");
    expect(v1.status).toBe(200);
    expect(v1.headers.get("cache-control")).toContain("immutable");
    const current = await ctx.app.request("/v1/d/user/thesis/pdf");
    expect(current.headers.get("x-link-version")).toBe("2");
  });

  it("keeps the last good version online when a build fails", async () => {
    await build("thesis");
    ctx.compiler.behaviour = () => ({
      exitCode: 1,
      timedOut: false,
      log: "! Undefined control sequence.\nl.3 \\foo\n",
      stdout: "",
      durationMs: 3,
    });
    const failed = await build("thesis", {
      files: [
        {
          path: "main.tex",
          content: "\\documentclass{article}\\begin{document}\\foo\\end{document}",
        },
      ],
    });
    expect(failed.res.status).toBe(422);
    expect(failed.body.code).toBe("compile_failed");
    expect(failed.body.link).toMatchObject({
      currentVersion: 1,
      lastBuild: { status: "failed" },
    });

    const mine = (await (
      await ctx.app.request("/v1/links/thesis", { headers: session })
    ).json()) as {
      link: LinkDto;
    };
    expect(mine.link.currentVersion).toBe(1);
    expect(mine.link.lastBuild?.status).toBe("failed");
    expect(mine.link.lastBuild?.jobId).toBeTruthy();
    expect((await ctx.app.request("/v1/d/user/thesis/pdf")).status).toBe(200);
  });

  it("hides private links from everyone but the owner", async () => {
    await build("notes", { visibility: "private" });
    expect((await ctx.app.request("/v1/d/user/notes")).status).toBe(404);
    expect((await ctx.app.request("/v1/d/user/notes/pdf")).status).toBe(404);
    expect((await ctx.app.request("/v1/d/user/notes/pdf", { headers: bobSession })).status).toBe(
      404,
    );
    const owner = await ctx.app.request("/v1/d/user/notes/pdf", { headers: session });
    expect(owner.status).toBe(200);
    expect(owner.headers.get("cache-control")).toBe("private, no-store");
  });

  it("lists public links on the profile, edits and deletes", async () => {
    await build("cv", { visibility: "public" });
    await build("draft");
    const profile = (await (await ctx.app.request("/v1/d/user")).json()) as { links: LinkDto[] };
    expect(profile.links.map((l) => l.slug)).toEqual(["cv"]);

    const patched = await ctx.app.request("/v1/links/draft", {
      method: "PATCH",
      headers: { ...session, ...json },
      body: JSON.stringify({ title: "Draft paper", visibility: "public" }),
    });
    expect(patched.status).toBe(200);

    const mine = (await (await ctx.app.request("/v1/links", { headers: session })).json()) as {
      handle: string;
      links: LinkDto[];
      usedBytes: number;
    };
    expect(mine.handle).toBe("user");
    expect(mine.links).toHaveLength(2);
    expect(mine.usedBytes).toBeGreaterThan(0);

    const del = await ctx.app.request("/v1/links/draft", { method: "DELETE", headers: session });
    expect(del.status).toBe(204);
    expect((await ctx.app.request("/v1/d/user/draft")).status).toBe(404);
  });

  it("gives each user their own handle and lets them change it", async () => {
    await build("thesis");
    await build("thesis", {}, bobSession);
    const bob = (await (
      await ctx.app.request("/v1/me/handle", { headers: bobSession })
    ).json()) as {
      handle: string;
    };
    expect(bob.handle).toBe("user-2");

    const taken = await ctx.app.request("/v1/me/handle", {
      method: "PUT",
      headers: { ...bobSession, ...json },
      body: JSON.stringify({ handle: "user" }),
    });
    expect(taken.status).toBe(409);
    const reserved = await ctx.app.request("/v1/me/handle", {
      method: "PUT",
      headers: { ...bobSession, ...json },
      body: JSON.stringify({ handle: "admin" }),
    });
    expect(reserved.status).toBe(400);
    const ok = await ctx.app.request("/v1/me/handle", {
      method: "PUT",
      headers: { ...bobSession, ...json },
      body: JSON.stringify({ handle: "bob" }),
    });
    expect(ok.status).toBe(200);
    expect((await ctx.app.request("/v1/d/bob/thesis/pdf")).status).toBe(200);
    expect((await ctx.app.request("/v1/d/user-2/thesis")).status).toBe(404);
  });

  it("rejects bad slugs and operator keys", async () => {
    expect((await build("Bad_Slug")).res.status).toBe(400);
    expect((await build("thesis", {}, auth)).res.status).toBe(403);
  });

  it("prunes versions beyond the retention limit", async () => {
    for (let i = 0; i < 12; i++) {
      await build("thesis", {
        files: [{ path: "main.tex", content: TEX.replace("Hello", `Hello ${i}`) }],
      });
    }
    const mine = (await (
      await ctx.app.request("/v1/links/thesis", { headers: session })
    ).json()) as {
      link: LinkDto;
    };
    expect(mine.link.versions).toHaveLength(10);
    expect(mine.link.versions.at(-1)?.version).toBe(3);
    expect((await ctx.app.request("/v1/d/user/thesis/pdf?v=1")).status).toBe(404);
  });
});
