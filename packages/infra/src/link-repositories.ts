import type {
  DocLink,
  Engine,
  HandleRepository,
  LinkLastBuild,
  LinkRepository,
  LinkVersion,
  LinkVisibility,
  ManifestEntry,
} from "@latex-api/core";
import type pg from "pg";

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

interface LinkRow {
  id: string;
  owner_id: string;
  slug: string;
  title: string;
  visibility: string;
  current_version: number | null;
  version_counter: number;
  last_build: (Omit<LinkLastBuild, "at"> & { at: string }) | null;
  created_at: Date;
  updated_at: Date;
}

interface VersionRow {
  link_id: string;
  version: number;
  job_id: string;
  engine: string;
  entrypoint: string;
  pages: number | null;
  pdf_bytes: string | number;
  thumbnail_bytes: string | number;
  files: ManifestEntry[];
  source: LinkVersion["source"] | null;
  created_at: Date;
}

const LINK_COLUMNS =
  "id, owner_id, slug, title, visibility, current_version, version_counter, last_build, created_at, updated_at";

function toLink(row: LinkRow): DocLink {
  return {
    id: row.id,
    ownerId: row.owner_id,
    slug: row.slug,
    title: row.title,
    visibility: row.visibility as LinkVisibility,
    currentVersion: row.current_version ?? undefined,
    versionCounter: row.version_counter,
    lastBuild: row.last_build ? { ...row.last_build, at: new Date(row.last_build.at) } : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toVersion(row: VersionRow): LinkVersion {
  return {
    linkId: row.link_id,
    version: row.version,
    jobId: row.job_id,
    engine: row.engine as Engine,
    entrypoint: row.entrypoint,
    pages: row.pages ?? undefined,
    pdfBytes: Number(row.pdf_bytes),
    thumbnailBytes: Number(row.thumbnail_bytes),
    files: row.files ?? [],
    source: row.source ?? undefined,
    createdAt: row.created_at,
  };
}

function lastBuildJson(link: DocLink): string | null {
  return link.lastBuild
    ? JSON.stringify({ ...link.lastBuild, at: link.lastBuild.at.toISOString() })
    : null;
}

export class PgLinkRepository implements LinkRepository {
  constructor(private readonly pool: pg.Pool) {}

  async insert(link: DocLink): Promise<void> {
    await this.pool.query(
      `INSERT INTO links (${LINK_COLUMNS})
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
      [
        link.id,
        link.ownerId,
        link.slug,
        link.title,
        link.visibility,
        link.currentVersion ?? null,
        link.versionCounter,
        lastBuildJson(link),
        link.createdAt,
        link.updatedAt,
      ],
    );
  }

  /** Never lowers `version_counter`, which only `nextVersion` advances. */
  async update(link: DocLink): Promise<void> {
    await this.pool.query(
      `UPDATE links SET title = $2, visibility = $3, current_version = $4::integer,
         last_build = $5::jsonb, updated_at = $6
       WHERE id = $1`,
      [
        link.id,
        link.title,
        link.visibility,
        link.currentVersion ?? null,
        lastBuildJson(link),
        link.updatedAt,
      ],
    );
  }

  async get(id: string): Promise<DocLink | null> {
    const { rows } = await this.pool.query<LinkRow>(
      `SELECT ${LINK_COLUMNS} FROM links WHERE id = $1`,
      [id],
    );
    return rows[0] ? toLink(rows[0]) : null;
  }

  async getBySlug(ownerId: string, slug: string): Promise<DocLink | null> {
    const { rows } = await this.pool.query<LinkRow>(
      `SELECT ${LINK_COLUMNS} FROM links WHERE owner_id = $1 AND slug = $2`,
      [ownerId, slug],
    );
    return rows[0] ? toLink(rows[0]) : null;
  }

  async delete(id: string): Promise<void> {
    await this.pool.query("DELETE FROM links WHERE id = $1", [id]);
  }

  async listByOwner(ownerId: string, publicOnly = false): Promise<DocLink[]> {
    const { rows } = await this.pool.query<LinkRow>(
      `SELECT ${LINK_COLUMNS} FROM links
       WHERE owner_id = $1 AND ($2::boolean = false OR visibility = 'public')
       ORDER BY updated_at DESC`,
      [ownerId, publicOnly],
    );
    return rows.map(toLink);
  }

  async countByOwner(ownerId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: string | number }>(
      "SELECT count(*) AS n FROM links WHERE owner_id = $1",
      [ownerId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async nextVersion(linkId: string): Promise<number> {
    const { rows } = await this.pool.query<{ version_counter: number }>(
      "UPDATE links SET version_counter = version_counter + 1 WHERE id = $1 RETURNING version_counter",
      [linkId],
    );
    if (!rows[0]) throw new Error(`Link ${linkId} does not exist`);
    return rows[0].version_counter;
  }

  async insertVersion(v: LinkVersion): Promise<void> {
    await this.pool.query(
      `INSERT INTO link_versions
         (link_id, version, job_id, engine, entrypoint, pages, pdf_bytes, thumbnail_bytes, files, source, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::integer, $7, $8, $9::jsonb, $10::jsonb, $11)`,
      [
        v.linkId,
        v.version,
        v.jobId,
        v.engine,
        v.entrypoint,
        v.pages ?? null,
        v.pdfBytes,
        v.thumbnailBytes,
        JSON.stringify(v.files),
        v.source ? JSON.stringify(v.source) : null,
        v.createdAt,
      ],
    );
  }

  async getVersion(linkId: string, version: number): Promise<LinkVersion | null> {
    const { rows } = await this.pool.query<VersionRow>(
      "SELECT * FROM link_versions WHERE link_id = $1 AND version = $2",
      [linkId, version],
    );
    return rows[0] ? toVersion(rows[0]) : null;
  }

  async listVersions(linkId: string): Promise<LinkVersion[]> {
    const { rows } = await this.pool.query<VersionRow>(
      "SELECT * FROM link_versions WHERE link_id = $1 ORDER BY version DESC",
      [linkId],
    );
    return rows.map(toVersion);
  }

  async deleteVersions(linkId: string, versions: number[]): Promise<void> {
    if (versions.length === 0) return;
    await this.pool.query(
      "DELETE FROM link_versions WHERE link_id = $1 AND version = ANY($2::integer[])",
      [linkId, versions],
    );
  }

  async storageUsed(ownerId: string): Promise<number> {
    const { rows } = await this.pool.query<{ used: string | number | null }>(
      `SELECT
         COALESCE((SELECT SUM(v.pdf_bytes + v.thumbnail_bytes)
                   FROM link_versions v JOIN links l ON l.id = v.link_id
                   WHERE l.owner_id = $1), 0)
       + COALESCE((SELECT SUM(b.size) FROM (
                     SELECT DISTINCT f->>'sha256' AS sha, (f->>'size')::bigint AS size
                     FROM link_versions v JOIN links l ON l.id = v.link_id
                     CROSS JOIN LATERAL jsonb_array_elements(v.files) AS f
                     WHERE l.owner_id = $1) b), 0) AS used`,
      [ownerId],
    );
    return Number(rows[0]?.used ?? 0);
  }

  async referencedBlobs(ownerId: string, sha256s: string[]): Promise<Set<string>> {
    if (sha256s.length === 0) return new Set();
    const { rows } = await this.pool.query<{ sha: string }>(
      `SELECT DISTINCT f->>'sha256' AS sha
       FROM link_versions v JOIN links l ON l.id = v.link_id
       CROSS JOIN LATERAL jsonb_array_elements(v.files) AS f
       WHERE l.owner_id = $1 AND f->>'sha256' = ANY($2::text[])`,
      [ownerId, sha256s],
    );
    return new Set(rows.map((r) => r.sha));
  }
}

export class PgHandleRepository implements HandleRepository {
  constructor(private readonly pool: pg.Pool) {}

  async byUser(userId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ handle: string }>(
      "SELECT handle FROM user_handles WHERE user_id = $1",
      [userId],
    );
    return rows[0]?.handle ?? null;
  }

  async owner(handle: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ user_id: string }>(
      "SELECT user_id FROM user_handles WHERE handle = $1",
      [handle],
    );
    return rows[0]?.user_id ?? null;
  }

  async set(userId: string, handle: string, at: Date): Promise<boolean> {
    try {
      await this.pool.query(
        `INSERT INTO user_handles (user_id, handle, updated_at) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET handle = EXCLUDED.handle, updated_at = EXCLUDED.updated_at`,
        [userId, handle, at],
      );
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") return false;
      throw error;
    }
  }
}

// ---------------------------------------------------------------------------
// In memory (tests and DATABASE_URL-less runs)
// ---------------------------------------------------------------------------

export class MemoryLinkRepository implements LinkRepository {
  private readonly links = new Map<string, DocLink>();
  private readonly versions = new Map<string, Map<number, LinkVersion>>();

  async insert(link: DocLink) {
    this.links.set(link.id, structuredClone(link));
  }
  async update(link: DocLink) {
    const current = this.links.get(link.id);
    if (!current) return;
    this.links.set(link.id, {
      ...structuredClone(link),
      versionCounter: current.versionCounter,
    });
  }
  async get(id: string) {
    const l = this.links.get(id);
    return l ? structuredClone(l) : null;
  }
  async getBySlug(ownerId: string, slug: string) {
    for (const l of this.links.values()) {
      if (l.ownerId === ownerId && l.slug === slug) return structuredClone(l);
    }
    return null;
  }
  async delete(id: string) {
    this.links.delete(id);
    this.versions.delete(id);
  }
  async listByOwner(ownerId: string, publicOnly = false) {
    return Array.from(this.links.values())
      .filter((l) => l.ownerId === ownerId && (!publicOnly || l.visibility === "public"))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map((l) => structuredClone(l));
  }
  async countByOwner(ownerId: string) {
    return Array.from(this.links.values()).filter((l) => l.ownerId === ownerId).length;
  }
  async nextVersion(linkId: string) {
    const l = this.links.get(linkId);
    if (!l) throw new Error(`Link ${linkId} does not exist`);
    l.versionCounter += 1;
    return l.versionCounter;
  }
  async insertVersion(v: LinkVersion) {
    let map = this.versions.get(v.linkId);
    if (!map) {
      map = new Map();
      this.versions.set(v.linkId, map);
    }
    map.set(v.version, structuredClone(v));
  }
  async getVersion(linkId: string, version: number) {
    const v = this.versions.get(linkId)?.get(version);
    return v ? structuredClone(v) : null;
  }
  async listVersions(linkId: string) {
    return Array.from(this.versions.get(linkId)?.values() ?? [])
      .sort((a, b) => b.version - a.version)
      .map((v) => structuredClone(v));
  }
  async deleteVersions(linkId: string, versions: number[]) {
    const map = this.versions.get(linkId);
    for (const n of versions) map?.delete(n);
  }
  private ownerVersions(ownerId: string): LinkVersion[] {
    return Array.from(this.links.values())
      .filter((l) => l.ownerId === ownerId)
      .flatMap((l) => Array.from(this.versions.get(l.id)?.values() ?? []));
  }
  async storageUsed(ownerId: string) {
    const blobs = new Map<string, number>();
    let used = 0;
    for (const v of this.ownerVersions(ownerId)) {
      used += v.pdfBytes + v.thumbnailBytes;
      for (const f of v.files) blobs.set(f.sha256, f.size);
    }
    for (const size of blobs.values()) used += size;
    return used;
  }
  async referencedBlobs(ownerId: string, sha256s: string[]) {
    const wanted = new Set(sha256s);
    const found = new Set<string>();
    for (const v of this.ownerVersions(ownerId)) {
      for (const f of v.files) if (wanted.has(f.sha256)) found.add(f.sha256);
    }
    return found;
  }
}

export class MemoryHandleRepository implements HandleRepository {
  private readonly byUserId = new Map<string, string>();

  async byUser(userId: string) {
    return this.byUserId.get(userId) ?? null;
  }
  async owner(handle: string) {
    for (const [user, h] of this.byUserId) if (h === handle) return user;
    return null;
  }
  async set(userId: string, handle: string) {
    const owner = await this.owner(handle);
    if (owner && owner !== userId) return false;
    this.byUserId.set(userId, handle);
    return true;
  }
}
