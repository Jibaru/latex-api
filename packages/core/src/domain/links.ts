import { createHash, randomBytes } from "node:crypto";
import type { Engine } from "./engine";
import { InvalidProjectError } from "./errors";
import type { ProjectFile } from "./project";

/**
 * A link is a permanent URL (`/d/<handle>/<slug>`) that always shows the latest successful
 * build of a LaTeX project. Every build sent to the link becomes a new version; the URL never
 * changes. A failed build keeps the previous version online and is reported as `lastBuild`.
 */
export type LinkVisibility = "public" | "unlisted" | "private";
export const LINK_VISIBILITIES: readonly LinkVisibility[] = ["public", "unlisted", "private"];

/** Where a build came from, e.g. a GitHub Actions run. Purely informational. */
export interface LinkBuildSource {
  repo?: string;
  commit?: string;
  ref?: string;
  /** Link to the commit, run or pull request that produced the build. */
  url?: string;
}

export interface LinkLastBuild {
  status: "succeeded" | "failed";
  /** Job that produced it; its log and diagnostics expire with the job. */
  jobId: string;
  at: Date;
  /** Version created by this build (only when it succeeded). */
  version?: number;
  /** `compile_failed`, `timeout`, ... when it failed. */
  reason?: string;
  message?: string;
  errors?: number;
  source?: LinkBuildSource;
}

export interface DocLink {
  id: string;
  ownerId: string;
  slug: string;
  /** Display title; defaults to the slug. */
  title: string;
  visibility: LinkVisibility;
  /** Version shown at the URL: the latest successful build. Absent until one succeeds. */
  currentVersion?: number;
  /** Highest version number handed out so far (versions are never renumbered). */
  versionCounter: number;
  lastBuild?: LinkLastBuild;
  createdAt: Date;
  updatedAt: Date;
}

/** One source file of a version: content lives at `linkKeys.blob(owner, sha256)`. */
export interface ManifestEntry {
  path: string;
  sha256: string;
  size: number;
}

export interface LinkVersion {
  linkId: string;
  version: number;
  jobId: string;
  engine: Engine;
  entrypoint: string;
  pages?: number;
  pdfBytes: number;
  /** 0 when no thumbnail could be rendered. */
  thumbnailBytes: number;
  /** Source files of this build. Kept so later builds can upload only what changed. */
  files: ManifestEntry[];
  source?: LinkBuildSource;
  createdAt: Date;
}

export const LINK_LIMITS = {
  /** Links a single user may own. */
  perUser: 20,
  /** Versions kept per link; older ones are deleted with their files. */
  versionsKept: 10,
  /** Bytes a user may keep across all links (PDFs, thumbnails and deduplicated sources). */
  storageBytes: 200 * 1024 * 1024,
  titleMax: 80,
  slugMax: 60,
  sourceFieldMax: 200,
} as const;

export const linkKeys = {
  prefix: (linkId: string) => `links/${linkId}`,
  version: (linkId: string, version: number) => `links/${linkId}/v${version}`,
  pdf: (linkId: string, version: number) => `links/${linkId}/v${version}/output.pdf`,
  thumbnail: (linkId: string, version: number) => `links/${linkId}/v${version}/thumbnail.png`,
  /**
   * Source files, content-addressed and scoped per owner: identical files across versions and
   * links are stored once, and one user can never learn which files another user holds.
   */
  blob: (ownerId: string, sha256: string) => `link-blobs/${ownerId}/${sha256}`,
};

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function newLinkId(): string {
  let out = "lk_";
  for (const b of randomBytes(10)) out += BASE62[b % 62];
  return out;
}

/** `[a-z0-9-]`, starts and ends with a letter or digit, 1 to 60 characters. */
export const LINK_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
/** Same shape as a slug, 3 to 30 characters. */
export const HANDLE = /^[a-z0-9](?:[a-z0-9-]{1,28}[a-z0-9])$/;

/** Handles that would collide with site routes or impersonate the service. */
export const RESERVED_HANDLES = new Set([
  "admin",
  "administrator",
  "api",
  "app",
  "auth",
  "dashboard",
  "d",
  "docs",
  "gallery",
  "help",
  "latex",
  "latex-api",
  "links",
  "login",
  "logout",
  "me",
  "moderator",
  "official",
  "root",
  "settings",
  "sign-in",
  "sign-up",
  "staff",
  "support",
  "system",
  "team",
  "templates",
  "v1",
  "www",
]);

export function validateLinkSlug(slug: string): string {
  const s = slug.trim();
  if (!LINK_SLUG.test(s)) {
    throw new InvalidProjectError(
      "slug must be 1 to 60 characters of a-z, 0-9 and '-', starting and ending with a letter or digit",
      { slug },
    );
  }
  return s;
}

export function validateHandle(handle: string): string {
  const h = handle.trim().toLowerCase();
  if (!HANDLE.test(h) || h.includes("--")) {
    throw new InvalidProjectError(
      "handle must be 3 to 30 characters of a-z, 0-9 and single '-', starting and ending with a letter or digit",
      { handle },
    );
  }
  if (RESERVED_HANDLES.has(h)) throw new InvalidProjectError(`"${h}" is reserved`, { handle: h });
  return h;
}

/** Best-effort handle from a username or display name; the caller makes it unique. */
export function handleFrom(candidate: string | undefined): string {
  const base = (candidate ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/g, "");
  if (base.length < 3 || RESERVED_HANDLES.has(base)) return "user";
  return base;
}

export function validateVisibility(value: string): LinkVisibility {
  if (!LINK_VISIBILITIES.includes(value as LinkVisibility)) {
    throw new InvalidProjectError(`visibility must be one of: ${LINK_VISIBILITIES.join(", ")}`);
  }
  return value as LinkVisibility;
}

export function validateTitle(title: string): string {
  const t = title.trim().replace(/\s+/g, " ");
  if (t.length < 1 || t.length > LINK_LIMITS.titleMax) {
    throw new InvalidProjectError(`title must be 1 to ${LINK_LIMITS.titleMax} characters`);
  }
  return t;
}

/** Trims and bounds the informational source fields; drops empty ones. */
export function normalizeSource(input: LinkBuildSource | undefined): LinkBuildSource | undefined {
  if (!input) return undefined;
  const out: LinkBuildSource = {};
  for (const key of ["repo", "commit", "ref", "url"] as const) {
    const value = input[key]?.trim();
    if (!value) continue;
    if (value.length > LINK_LIMITS.sourceFieldMax) {
      throw new InvalidProjectError(
        `${key} must be at most ${LINK_LIMITS.sourceFieldMax} characters`,
      );
    }
    if (key === "url" && !/^https?:\/\//i.test(value)) {
      throw new InvalidProjectError("url must start with http:// or https://");
    }
    out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

export function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Manifest of a project's files, sorted by path. */
export function manifestOf(files: readonly ProjectFile[]): ManifestEntry[] {
  return files
    .map((f) => ({ path: f.path, sha256: sha256Hex(f.content), size: f.content.byteLength }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
