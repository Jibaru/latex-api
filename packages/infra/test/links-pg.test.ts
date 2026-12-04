// Runs PgLinkRepository and PgHandleRepository against real Postgres (PGlite, in-process WASM).
import { PGlite } from "@electric-sql/pglite";
import type { DocLink, LinkVersion } from "@latex-api/core";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PgHandleRepository, PgLinkRepository } from "../src/link-repositories";
import { migrate } from "../src/pg/client";

let db: PGlite;
let pool: pg.Pool;

/** The subset of pg.Pool the repositories and the migrator use; maps unique violations. */
function poolFor(lite: PGlite): pg.Pool {
  const query = async (text: string, params?: unknown[]) => {
    if (!params?.length && /;\s*\S/.test(text.trim())) {
      const results = await lite.exec(text);
      const last = results[results.length - 1];
      return { rows: last?.rows ?? [], rowCount: last?.affectedRows ?? 0 };
    }
    const res = await lite.query(text, params as never[]);
    return { rows: res.rows, rowCount: res.affectedRows ?? res.rows.length };
  };
  return {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as pg.Pool;
}

const at = new Date("2026-12-04T12:00:00Z");

function link(id: string, ownerId: string, slug: string): DocLink {
  return {
    id,
    ownerId,
    slug,
    title: slug,
    visibility: "unlisted",
    versionCounter: 0,
    createdAt: at,
    updatedAt: at,
  };
}

function version(linkId: string, n: number, files: LinkVersion["files"]): LinkVersion {
  return {
    linkId,
    version: n,
    jobId: `job-${n}`,
    engine: "pdflatex",
    entrypoint: "main.tex",
    pages: 3,
    pdfBytes: 1000,
    thumbnailBytes: 100,
    files,
    source: { repo: "jibaru/tesis", commit: "abc123" },
    createdAt: at,
  };
}

beforeAll(async () => {
  db = new PGlite();
  pool = poolFor(db);
  await migrate(pool);
});

afterAll(async () => {
  await db.close();
});

describe("PgLinkRepository", () => {
  it("stores links, versions and the last build", async () => {
    const repo = new PgLinkRepository(pool);
    await repo.insert(link("lk_a", "user_1", "tesis"));
    expect(await repo.nextVersion("lk_a")).toBe(1);
    expect(await repo.nextVersion("lk_a")).toBe(2);

    const l = (await repo.getBySlug("user_1", "tesis"))!;
    expect(l.versionCounter).toBe(2);
    l.currentVersion = 2;
    l.visibility = "public";
    l.lastBuild = { status: "failed", jobId: "j9", at, reason: "compile_failed", errors: 2 };
    await repo.update(l);
    const again = (await repo.get("lk_a"))!;
    expect(again.currentVersion).toBe(2);
    expect(again.versionCounter).toBe(2);
    expect(again.lastBuild?.at).toEqual(at);
    expect(again.lastBuild?.errors).toBe(2);
    expect(await repo.listByOwner("user_1", true)).toHaveLength(1);
    expect(await repo.countByOwner("user_1")).toBe(1);
  });

  it("lists versions, measures storage and finds referenced blobs", async () => {
    const repo = new PgLinkRepository(pool);
    await repo.insertVersion(
      version("lk_a", 1, [
        { path: "main.tex", sha256: "aaa", size: 10 },
        { path: "fig.png", sha256: "bbb", size: 500 },
      ]),
    );
    await repo.insertVersion(
      version("lk_a", 2, [
        { path: "main.tex", sha256: "ccc", size: 12 },
        { path: "fig.png", sha256: "bbb", size: 500 },
      ]),
    );
    expect((await repo.listVersions("lk_a")).map((v) => v.version)).toEqual([2, 1]);
    expect((await repo.getVersion("lk_a", 1))?.source?.commit).toBe("abc123");
    // 2 × (1000 + 100) + distinct blobs 10 + 500 + 12
    expect(await repo.storageUsed("user_1")).toBe(2200 + 522);

    await repo.deleteVersions("lk_a", [1]);
    const kept = await repo.referencedBlobs("user_1", ["aaa", "bbb"]);
    expect([...kept]).toEqual(["bbb"]);
    expect(await repo.referencedBlobs("user_2", ["bbb"])).toEqual(new Set());
  });

  it("cascades versions when a link is deleted", async () => {
    const repo = new PgLinkRepository(pool);
    await repo.delete("lk_a");
    expect(await repo.listVersions("lk_a")).toEqual([]);
    expect(await repo.storageUsed("user_1")).toBe(0);
  });
});

describe("PgHandleRepository", () => {
  it("claims, changes and refuses taken handles", async () => {
    const repo = new PgHandleRepository(pool);
    expect(await repo.set("user_1", "jibaru", at)).toBe(true);
    expect(await repo.set("user_2", "jibaru", at)).toBe(false);
    expect(await repo.owner("jibaru")).toBe("user_1");
    expect(await repo.set("user_1", "ignacio", at)).toBe(true);
    expect(await repo.byUser("user_1")).toBe("ignacio");
    expect(await repo.owner("jibaru")).toBeNull();
    expect(await repo.set("user_2", "jibaru", at)).toBe(true);
  });
});
