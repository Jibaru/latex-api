import type { Engine } from "../domain/engine";
import type { GalleryTemplate } from "../domain/gallery";
import type { CompileJob, CompileOptions, JobEvent, JobStatus, Principal } from "../domain/job";
import type { DocLink, LinkVersion } from "../domain/links";
import type { Project, ProjectFile } from "../domain/project";
import type { Template } from "../domain/template";

// ---------------------------------------------------------------------------
// Compilation
// ---------------------------------------------------------------------------

/** A materialized project on disk (or wherever the adapter keeps it). */
export interface Workspace {
  jobId: string;
  entrypoint: string;
  engine: Engine;
}

export interface Workspaces {
  create(jobId: string, project: Project): Promise<Workspace>;
  /** Re-open a workspace created earlier (async jobs). */
  open(jobId: string): Promise<Workspace | null>;
  remove(jobId: string): Promise<void>;
}

export interface CompileRequest {
  workspace: Workspace;
  options: CompileOptions;
  /** Called with chunks of compiler output as they arrive. */
  onLog?: (chunk: string) => void;
}

export interface RawCompileOutput {
  exitCode: number | null;
  timedOut: boolean;
  /** Full LaTeX log (the .log file if present, else stdout/stderr). */
  log: string;
  /** Process stdout/stderr, useful when no .log was produced. */
  stdout: string;
  pdf?: Uint8Array;
  durationMs: number;
}

export interface Compiler {
  /** Identifies the compiler image/toolchain; part of the cache key. */
  version(): Promise<string>;
  compile(request: CompileRequest, signal: AbortSignal): Promise<RawCompileOutput>;
  /** Cheap liveness check used by /health. */
  ping(): Promise<{ ok: boolean; detail?: string }>;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

export interface StoredArtifact {
  key: string;
  contentType: string;
  size: number;
}

export interface ArtifactStore {
  put(key: string, data: Uint8Array, contentType: string): Promise<StoredArtifact>;
  get(key: string): Promise<Uint8Array | null>;
  stat(key: string): Promise<StoredArtifact | null>;
  /** Readable stream for large downloads. */
  stream(key: string): Promise<ReadableStream<Uint8Array> | null>;
  deletePrefix(prefix: string): Promise<void>;
  /** Free space information for /health. */
  usage(): Promise<{ usedBytes: number; freeBytes?: number }>;
}

export interface JobStats {
  byStatus: Record<JobStatus, number>;
  last24h: { total: number; succeeded: number; failed: number; cached: number };
  durationMs: { p50: number; p95: number };
}

export interface JobRepository {
  insert(job: CompileJob): Promise<void>;
  update(job: CompileJob): Promise<void>;
  get(id: string): Promise<CompileJob | null>;
  /** Latest terminal job with a cacheable result for this content hash. */
  findCacheable(projectHash: string, now: Date): Promise<CompileJob | null>;
  listExpired(now: Date, limit: number): Promise<CompileJob[]>;
  delete(ids: string[]): Promise<void>;
  countByHash(projectHash: string): Promise<number>;
  stats(now: Date): Promise<JobStats>;
  /** Most recent jobs created by a principal, newest first. */
  listByOwner(owner: string, limit: number): Promise<CompileJob[]>;
  /** Jobs still marked running but started before the given instant (crash recovery). */
  listStale(startedBefore: Date): Promise<CompileJob[]>;
}

// ---------------------------------------------------------------------------
// Queueing and events
// ---------------------------------------------------------------------------

export interface JobQueue {
  enqueue(jobId: string, opts: { timeoutMs: number }): Promise<void>;
  /** Best-effort cancellation of a queued job. Running jobs are cancelled via events. */
  cancel(jobId: string): Promise<void>;
  /** Number of queued (not started) jobs. */
  depth(): Promise<number>;
}

export interface JobEvents {
  publish(event: JobEvent): void;
  subscribe(jobId: string, listener: (event: JobEvent) => void): () => void;
  /** Request cancellation of a running job on this instance. Returns true if it was running here. */
  requestCancel(jobId: string): boolean;
  onCancel(jobId: string, handler: () => void): () => void;
}

// ---------------------------------------------------------------------------
// Access control
// ---------------------------------------------------------------------------

export interface ApiKeyResolver {
  resolve(token: string): Promise<Principal | null>;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
  limit: number;
}

export interface RateLimiter {
  /** Sliding window counter. */
  consume(bucket: string, limit: number, windowMs: number): Promise<RateLimitDecision>;
  /** Concurrency gate. Returns a release function or null when the gate is full. */
  acquire(bucket: string, max: number): Promise<(() => void) | null>;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export interface TemplateRepository {
  list(): Promise<Template[]>;
  get(id: string): Promise<Template | null>;
  files(id: string): Promise<ProjectFile[] | null>;
  readFile(id: string, path: string): Promise<Uint8Array | null>;
}

// ---------------------------------------------------------------------------
// Public gallery
// ---------------------------------------------------------------------------

export interface GalleryFilter {
  category?: string;
  /** Every tag must be present. */
  tags?: string[];
  authorId?: string;
  /** Only templates this user starred. */
  starredBy?: string;
  includeHidden?: boolean;
}

export interface GalleryRepository {
  insert(template: GalleryTemplate): Promise<void>;
  update(template: GalleryTemplate): Promise<void>;
  get(id: string): Promise<GalleryTemplate | null>;
  delete(id: string): Promise<void>;
  /** Sorted page without embeddings. */
  list(
    filter: GalleryFilter,
    sort: "stars" | "recent",
    limit: number,
    offset: number,
  ): Promise<{ items: GalleryTemplate[]; total: number }>;
  /** Every matching template with its embedding, for in-process semantic ranking. */
  candidates(filter: GalleryFilter): Promise<GalleryTemplate[]>;
  countByAuthor(authorId: string): Promise<number>;
  /** Adds a star; returns false if the user had already starred it. Keeps `stars` in sync. */
  star(id: string, userId: string, at: Date): Promise<boolean>;
  unstar(id: string, userId: string): Promise<boolean>;
  /** Which of these ids the user starred. */
  starredAmong(userId: string, ids: string[]): Promise<Set<string>>;
  incrementDownloads(id: string): Promise<void>;
  /** Records a report; returns false if this user already reported it. Keeps `reports` in sync. */
  report(id: string, userId: string, reason: string, at: Date): Promise<boolean>;
  /** Templates whose embedding is missing or was made by another model (re-indexing). */
  staleEmbeddings(model: string, limit: number): Promise<GalleryTemplate[]>;
  /** Most used tags among visible templates. */
  popularTags(limit: number): Promise<Array<{ tag: string; count: number }>>;
}

/** Turns text into vectors for semantic search. */
export interface Embedder {
  readonly model: string;
  embedPassage(text: string): Promise<number[]>;
  embedQuery(text: string): Promise<number[]>;
}

/** Renders the first page of a PDF to a small PNG. */
export interface Thumbnailer {
  thumbnail(pdf: Uint8Array, signal?: AbortSignal): Promise<Uint8Array | null>;
}

/** Packs project files into a zip archive. */
export interface Archiver {
  zip(files: ProjectFile[]): Uint8Array;
}

/** Public profile of a signed-in user, for author bylines. */
export interface UserDirectory {
  profile(userId: string): Promise<{ name: string; imageUrl?: string; username?: string } | null>;
}

// ---------------------------------------------------------------------------
// Permanent links
// ---------------------------------------------------------------------------

export interface LinkRepository {
  insert(link: DocLink): Promise<void>;
  update(link: DocLink): Promise<void>;
  get(id: string): Promise<DocLink | null>;
  getBySlug(ownerId: string, slug: string): Promise<DocLink | null>;
  /** Deletes the link and all its versions. */
  delete(id: string): Promise<void>;
  /** Newest first. With `publicOnly`, only `visibility = public`. */
  listByOwner(ownerId: string, publicOnly?: boolean): Promise<DocLink[]>;
  countByOwner(ownerId: string): Promise<number>;
  /** Atomically increments and returns the link's version counter. */
  nextVersion(linkId: string): Promise<number>;
  insertVersion(version: LinkVersion): Promise<void>;
  getVersion(linkId: string, version: number): Promise<LinkVersion | null>;
  /** Newest first. */
  listVersions(linkId: string): Promise<LinkVersion[]>;
  deleteVersions(linkId: string, versions: number[]): Promise<void>;
  /** Bytes the owner keeps: PDFs, thumbnails and distinct source blobs. */
  storageUsed(ownerId: string): Promise<number>;
  /** Which of these blob hashes some remaining version of the owner still references. */
  referencedBlobs(ownerId: string, sha256s: string[]): Promise<Set<string>>;
}

/** Public handles (`/d/<handle>/...`), one per user. */
export interface HandleRepository {
  byUser(userId: string): Promise<string | null>;
  /** User id that owns the handle, or null. */
  owner(handle: string): Promise<string | null>;
  /** Sets the user's handle; false when another user already has it. */
  set(userId: string, handle: string, at: Date): Promise<boolean>;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  jobId(): string;
}

export interface Logger {
  debug(obj: Record<string, unknown> | string, msg?: string): void;
  info(obj: Record<string, unknown> | string, msg?: string): void;
  warn(obj: Record<string, unknown> | string, msg?: string): void;
  error(obj: Record<string, unknown> | string, msg?: string): void;
  child(bindings: Record<string, unknown>): Logger;
}

export interface WebhookNotifier {
  notify(url: string, payload: unknown): Promise<void>;
}

// ---------------------------------------------------------------------------
// Identity and personal tokens
// ---------------------------------------------------------------------------

export interface ApiTokenRepository {
  insert(token: import("../domain/auth").ApiToken): Promise<void>;
  findByHash(hash: string): Promise<import("../domain/auth").ApiToken | null>;
  get(id: string): Promise<import("../domain/auth").ApiToken | null>;
  listByUser(userId: string): Promise<import("../domain/auth").ApiToken[]>;
  countActive(userId: string, now: Date): Promise<number>;
  revoke(id: string, at: Date): Promise<void>;
  touch(id: string, at: Date): Promise<void>;
}

export interface DeviceAuthRepository {
  insert(record: import("../domain/auth").DeviceAuthorization): Promise<void>;
  update(record: import("../domain/auth").DeviceAuthorization): Promise<void>;
  findByDeviceCodeHash(hash: string): Promise<import("../domain/auth").DeviceAuthorization | null>;
  findByUserCode(userCode: string): Promise<import("../domain/auth").DeviceAuthorization | null>;
  deleteExpired(before: Date): Promise<number>;
}

/** Verifies a browser session token issued by the identity provider (Clerk). */
export interface SessionVerifier {
  readonly enabled: boolean;
  verify(token: string): Promise<import("../domain/auth").UserIdentity | null>;
}
