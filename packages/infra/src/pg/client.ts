import pg from "pg";

export type PgPool = pg.Pool;

export function createPool(connectionString: string): pg.Pool {
  return new pg.Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000 });
}

const MIGRATIONS: Array<{ id: string; sql: string }> = [
  {
    id: "0001_jobs",
    sql: `
      CREATE TABLE IF NOT EXISTS jobs (
        id               TEXT PRIMARY KEY,
        status           TEXT NOT NULL,
        mode             TEXT NOT NULL,
        engine           TEXT NOT NULL,
        entrypoint       TEXT NOT NULL,
        project_hash     TEXT NOT NULL,
        file_count       INTEGER NOT NULL,
        total_bytes      BIGINT NOT NULL,
        options          JSONB NOT NULL,
        principal_name   TEXT NOT NULL,
        principal_kind   TEXT NOT NULL,
        template_id      TEXT,
        compiler_version TEXT NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL,
        started_at       TIMESTAMPTZ,
        finished_at      TIMESTAMPTZ,
        expires_at       TIMESTAMPTZ NOT NULL,
        result           JSONB,
        error            JSONB
      );
      CREATE INDEX IF NOT EXISTS jobs_project_hash_idx ON jobs (project_hash, created_at DESC);
      CREATE INDEX IF NOT EXISTS jobs_expires_at_idx ON jobs (expires_at);
      CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs (status);
      CREATE INDEX IF NOT EXISTS jobs_created_at_idx ON jobs (created_at DESC);
    `,
  },
  {
    id: "0002_auth",
    sql: `
      CREATE TABLE IF NOT EXISTS api_tokens (
        id           TEXT PRIMARY KEY,
        user_id      TEXT NOT NULL,
        user_email   TEXT,
        name         TEXT NOT NULL,
        prefix       TEXT NOT NULL,
        hash         TEXT NOT NULL UNIQUE,
        origin       TEXT NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL,
        expires_at   TIMESTAMPTZ,
        last_used_at TIMESTAMPTZ,
        revoked_at   TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS api_tokens_user_idx ON api_tokens (user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS device_authorizations (
        id               TEXT PRIMARY KEY,
        device_code_hash TEXT NOT NULL UNIQUE,
        user_code        TEXT NOT NULL,
        status           TEXT NOT NULL,
        client_name      TEXT NOT NULL,
        hostname         TEXT,
        platform         TEXT,
        created_at       TIMESTAMPTZ NOT NULL,
        expires_at       TIMESTAMPTZ NOT NULL,
        last_polled_at   TIMESTAMPTZ,
        user_id          TEXT,
        user_email       TEXT,
        token_id         TEXT,
        grant_info       JSONB
      );
      CREATE INDEX IF NOT EXISTS device_auth_user_code_idx ON device_authorizations (user_code);

      CREATE INDEX IF NOT EXISTS jobs_owner_idx ON jobs (principal_name, created_at DESC);
    `,
  },
  {
    id: "0003_gallery",
    sql: `
      CREATE TABLE IF NOT EXISTS gallery_templates (
        id           TEXT PRIMARY KEY,
        slug         TEXT NOT NULL,
        name         TEXT NOT NULL,
        description  TEXT NOT NULL,
        category     TEXT NOT NULL,
        tags         TEXT[] NOT NULL DEFAULT '{}',
        engine       TEXT NOT NULL,
        entrypoint   TEXT NOT NULL,
        author_id    TEXT NOT NULL,
        author_name  TEXT NOT NULL,
        author_image TEXT,
        license      TEXT NOT NULL,
        version      INTEGER NOT NULL,
        file_count   INTEGER NOT NULL,
        total_bytes  BIGINT NOT NULL,
        pages        INTEGER,
        stars        INTEGER NOT NULL DEFAULT 0,
        downloads    INTEGER NOT NULL DEFAULT 0,
        reports      INTEGER NOT NULL DEFAULT 0,
        hidden       BOOLEAN NOT NULL DEFAULT false,
        created_at   TIMESTAMPTZ NOT NULL,
        updated_at   TIMESTAMPTZ NOT NULL,
        excerpt      TEXT,
        embedding    REAL[]
      );
      CREATE INDEX IF NOT EXISTS gallery_stars_idx ON gallery_templates (stars DESC, created_at DESC);
      CREATE INDEX IF NOT EXISTS gallery_recent_idx ON gallery_templates (created_at DESC);
      CREATE INDEX IF NOT EXISTS gallery_author_idx ON gallery_templates (author_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS gallery_tags_idx ON gallery_templates USING GIN (tags);

      CREATE TABLE IF NOT EXISTS gallery_stars (
        template_id TEXT NOT NULL REFERENCES gallery_templates(id) ON DELETE CASCADE,
        user_id     TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (template_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS gallery_stars_user_idx ON gallery_stars (user_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS gallery_reports (
        template_id TEXT NOT NULL REFERENCES gallery_templates(id) ON DELETE CASCADE,
        user_id     TEXT NOT NULL,
        reason      TEXT NOT NULL,
        created_at  TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (template_id, user_id)
      );
    `,
  },
  {
    id: "0004_gallery_embedding_model",
    sql: "ALTER TABLE gallery_templates ADD COLUMN IF NOT EXISTS embedding_model TEXT;",
  },
  {
    id: "0005_links",
    sql: `
      CREATE TABLE IF NOT EXISTS user_handles (
        user_id    TEXT PRIMARY KEY,
        handle     TEXT NOT NULL UNIQUE,
        updated_at TIMESTAMPTZ NOT NULL
      );

      CREATE TABLE IF NOT EXISTS links (
        id              TEXT PRIMARY KEY,
        owner_id        TEXT NOT NULL,
        slug            TEXT NOT NULL,
        title           TEXT NOT NULL,
        visibility      TEXT NOT NULL,
        current_version INTEGER,
        version_counter INTEGER NOT NULL DEFAULT 0,
        last_build      JSONB,
        created_at      TIMESTAMPTZ NOT NULL,
        updated_at      TIMESTAMPTZ NOT NULL,
        UNIQUE (owner_id, slug)
      );
      CREATE INDEX IF NOT EXISTS links_owner_idx ON links (owner_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS link_versions (
        link_id         TEXT NOT NULL REFERENCES links(id) ON DELETE CASCADE,
        version         INTEGER NOT NULL,
        job_id          TEXT NOT NULL,
        engine          TEXT NOT NULL,
        entrypoint      TEXT NOT NULL,
        pages           INTEGER,
        pdf_bytes       BIGINT NOT NULL,
        thumbnail_bytes BIGINT NOT NULL DEFAULT 0,
        files           JSONB NOT NULL,
        source          JSONB,
        created_at      TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (link_id, version)
      );
    `,
  },
];

/** Tiny forward-only migrator; keeps the API free of a migration toolchain at runtime. */
export async function migrate(pool: pg.Pool): Promise<void> {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  );
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(727272)");
    const { rows } = await client.query<{ id: string }>("SELECT id FROM schema_migrations");
    const applied = new Set(rows.map((r) => r.id));
    for (const migration of MIGRATIONS) {
      if (applied.has(migration.id)) continue;
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [migration.id]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727272)").catch(() => undefined);
    client.release();
  }
}
