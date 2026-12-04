import { ConflictError, ForbiddenError, NotFoundError } from "../domain/errors";
import type { CompileJob, Principal } from "../domain/job";
import {
  type DocLink,
  handleFrom,
  LINK_LIMITS,
  type LinkBuildSource,
  type LinkVersion,
  type LinkVisibility,
  linkKeys,
  manifestOf,
  newLinkId,
  normalizeSource,
  validateHandle,
  validateLinkSlug,
  validateTitle,
  validateVisibility,
} from "../domain/links";
import type { Project } from "../domain/project";
import type { HandleRepository, LinkRepository, Thumbnailer, UserDirectory } from "../ports/index";
import { type CompileOptionsInput, CompileProject } from "./compile-project";
import type { CoreDeps } from "./deps";

export interface LinkDeps extends CoreDeps {
  links: LinkRepository;
  handles: HandleRepository;
  thumbnailer: Thumbnailer;
  users: UserDirectory;
}

function requireUser(principal: Principal, action: string): string {
  if (principal.kind !== "user") {
    throw new ForbiddenError(`Sign in with your account to ${action} (\`latex-api auth login\`)`);
  }
  return principal.name;
}

function notFound(handle: string, slug: string): NotFoundError {
  return new NotFoundError(`Link "${handle}/${slug}" not found`, { handle, slug });
}

/** The user's handle, claiming one from their username or name on first use. */
export async function ensureHandle(deps: LinkDeps, userId: string): Promise<string> {
  const existing = await deps.handles.byUser(userId);
  if (existing) return existing;
  const profile = await deps.users.profile(userId).catch(() => null);
  const base = handleFrom(profile?.username ?? profile?.name);
  const now = deps.clock.now();
  const candidates = [base, ...Array.from({ length: 20 }, (_, i) => `${base}-${i + 2}`)];
  for (const candidate of candidates) {
    if (await deps.handles.set(userId, candidate, now)) return candidate;
  }
  for (;;) {
    const candidate = `${base}-${Math.random().toString(36).slice(2, 7)}`;
    if (await deps.handles.set(userId, candidate, now)) return candidate;
  }
}

async function ownLink(deps: LinkDeps, principal: Principal, slug: string, action: string) {
  const userId = requireUser(principal, action);
  const handle = await ensureHandle(deps, userId);
  const link = await deps.links.getBySlug(userId, validateLinkSlug(slug));
  if (!link) throw notFound(handle, slug);
  return { userId, handle, link };
}

/** Deletes the given blobs of an owner unless a remaining version still uses them. */
async function collectBlobs(deps: LinkDeps, ownerId: string, sha256s: Iterable<string>) {
  const unique = [...new Set(sha256s)];
  if (unique.length === 0) return;
  const kept = await deps.links.referencedBlobs(ownerId, unique);
  for (const sha of unique) {
    if (kept.has(sha)) continue;
    const key = linkKeys.blob(ownerId, sha);
    await deps.artifacts.deletePrefix(key).catch(() => undefined);
    await deps.artifacts.deletePrefix(`${key}.meta`).catch(() => undefined);
  }
}

export interface BuildLinkInput {
  principal: Principal;
  slug: string;
  project: Project;
  /** Applied when given; a new link defaults to the slug and `unlisted`. */
  title?: string;
  visibility?: string;
  source?: LinkBuildSource;
  /** Timeout, bibliography tool and `force` (skip the cache); webhooks are not supported. */
  options?: Omit<CompileOptionsInput, "webhookUrl">;
}

export type BuildLinkResult =
  | { ok: true; link: DocLink; version: LinkVersion; job: CompileJob; handle: string }
  | { ok: false; link: DocLink; job: CompileJob; handle: string };

/**
 * Compiles a project into a permanent link. A successful build becomes the new current
 * version; a failed one is recorded as `lastBuild` and the previous version stays online.
 * The link is created on its first build.
 */
export class BuildLink {
  private readonly compile: CompileProject;
  constructor(private readonly deps: LinkDeps) {
    this.compile = new CompileProject(deps);
  }

  async execute(input: BuildLinkInput): Promise<BuildLinkResult> {
    const deps = this.deps;
    const userId = requireUser(input.principal, "publish links");
    const slug = validateLinkSlug(input.slug);
    const title = input.title !== undefined ? validateTitle(input.title) : undefined;
    const visibility =
      input.visibility !== undefined ? validateVisibility(input.visibility) : undefined;
    const source = normalizeSource(input.source);
    const handle = await ensureHandle(deps, userId);

    let link = await deps.links.getBySlug(userId, slug);
    if (!link && (await deps.links.countByOwner(userId)) >= LINK_LIMITS.perUser) {
      throw new ConflictError(`You can have up to ${LINK_LIMITS.perUser} links`, {
        limit: LINK_LIMITS.perUser,
      });
    }
    const used = await deps.links.storageUsed(userId);
    if (used + input.project.totalBytes > LINK_LIMITS.storageBytes) {
      throw new ConflictError(
        `Link storage is full (${Math.round(used / 1048576)} of ${LINK_LIMITS.storageBytes / 1048576} MB). Delete a link or old versions first.`,
        { usedBytes: used, limitBytes: LINK_LIMITS.storageBytes },
      );
    }

    const now = deps.clock.now();
    if (!link) {
      link = {
        id: newLinkId(),
        ownerId: userId,
        slug,
        title: title ?? slug,
        visibility: visibility ?? "unlisted",
        versionCounter: 0,
        createdAt: now,
        updatedAt: now,
      };
      await deps.links.insert(link);
    }

    const job = await this.compile.execute({
      project: input.project,
      principal: input.principal,
      options: {
        timeoutMs: input.options?.timeoutMs,
        bibliography: input.options?.bibliography,
        force: input.options?.force,
      },
    });
    const pdf =
      job.status === "succeeded" && job.result?.pdfKey
        ? await deps.artifacts.get(job.result.pdfKey)
        : null;

    // Re-read: another build may have finished meanwhile.
    const fresh = (await deps.links.get(link.id)) ?? link;
    if (title !== undefined) fresh.title = title;
    if (visibility !== undefined) fresh.visibility = visibility;
    fresh.updatedAt = deps.clock.now();

    if (!pdf) {
      fresh.lastBuild = {
        status: "failed",
        jobId: job.id,
        at: fresh.updatedAt,
        reason: job.error?.reason ?? "compile_failed",
        message: job.error?.message,
        errors: job.result?.errors,
        source,
      };
      await deps.links.update(fresh);
      return { ok: false, link: fresh, job, handle };
    }

    const number = await deps.links.nextVersion(fresh.id);
    const files = manifestOf(input.project.files);
    for (const file of input.project.files) {
      const entry = files.find((f) => f.path === file.path);
      if (!entry) continue;
      const key = linkKeys.blob(userId, entry.sha256);
      if (!(await deps.artifacts.stat(key))) {
        await deps.artifacts.put(key, file.content, "application/octet-stream");
      }
    }
    await deps.artifacts.put(linkKeys.pdf(fresh.id, number), pdf, "application/pdf");
    const png = await deps.thumbnailer.thumbnail(pdf).catch((error) => {
      deps.logger.warn({ err: error, linkId: fresh.id }, "link thumbnail failed");
      return null;
    });
    if (png) await deps.artifacts.put(linkKeys.thumbnail(fresh.id, number), png, "image/png");

    const version: LinkVersion = {
      linkId: fresh.id,
      version: number,
      jobId: job.id,
      engine: input.project.engine,
      entrypoint: input.project.entrypoint,
      pages: job.result?.pages,
      pdfBytes: pdf.byteLength,
      thumbnailBytes: png?.byteLength ?? 0,
      files,
      source,
      createdAt: fresh.updatedAt,
    };
    await deps.links.insertVersion(version);

    const latest = (await deps.links.get(fresh.id)) ?? fresh;
    if (title !== undefined) latest.title = title;
    if (visibility !== undefined) latest.visibility = visibility;
    if ((latest.currentVersion ?? 0) < number) latest.currentVersion = number;
    latest.lastBuild = {
      status: "succeeded",
      jobId: job.id,
      at: fresh.updatedAt,
      version: number,
      source,
    };
    latest.updatedAt = fresh.updatedAt;
    await deps.links.update(latest);

    await this.prune(latest);
    deps.logger.info({ linkId: latest.id, version: number, owner: userId }, "link built");
    return { ok: true, link: latest, version, job, handle };
  }

  /** Keeps the newest `LINK_LIMITS.versionsKept` versions. */
  private async prune(link: DocLink): Promise<void> {
    const deps = this.deps;
    const versions = await deps.links.listVersions(link.id);
    const old = versions.slice(LINK_LIMITS.versionsKept);
    if (old.length === 0) return;
    await deps.links.deleteVersions(
      link.id,
      old.map((v) => v.version),
    );
    for (const v of old) {
      await deps.artifacts
        .deletePrefix(linkKeys.version(link.id, v.version))
        .catch(() => undefined);
    }
    await collectBlobs(
      deps,
      link.ownerId,
      old.flatMap((v) => v.files.map((f) => f.sha256)),
    );
  }
}

export interface LinkView {
  link: DocLink;
  handle: string;
  versions: LinkVersion[];
  canEdit: boolean;
}

/** Resolves `/d/<handle>/<slug>`, honouring visibility (private links: owner only). */
export class GetLink {
  constructor(private readonly deps: LinkDeps) {}

  async execute(handle: string, slug: string, viewer?: Principal): Promise<LinkView> {
    const deps = this.deps;
    const h = handle.toLowerCase();
    const ownerId = await deps.handles.owner(h);
    const link = ownerId ? await deps.links.getBySlug(ownerId, slug) : null;
    const isOwner = viewer?.kind === "user" && viewer.name === ownerId;
    if (!link || (link.visibility === "private" && !isOwner)) throw notFound(h, slug);
    return {
      link,
      handle: h,
      versions: await deps.links.listVersions(link.id),
      canEdit: isOwner,
    };
  }
}

export type LinkAsset = "pdf" | "thumbnail";

export class GetLinkAsset {
  constructor(private readonly deps: LinkDeps) {}

  async execute(
    handle: string,
    slug: string,
    asset: LinkAsset,
    version: number | undefined,
    viewer?: Principal,
  ): Promise<{ view: LinkView; version: LinkVersion; key: string }> {
    const view = await new GetLink(this.deps).execute(handle, slug, viewer);
    const wanted = version ?? view.link.currentVersion;
    const found = view.versions.find((v) => v.version === wanted);
    if (!found) {
      throw new NotFoundError(
        wanted === undefined
          ? `Link "${view.handle}/${slug}" has no successful build yet`
          : `Version ${wanted} of "${view.handle}/${slug}" does not exist or was pruned`,
        { handle: view.handle, slug, version: wanted },
      );
    }
    if (asset === "thumbnail" && found.thumbnailBytes === 0) {
      throw new NotFoundError("This version has no thumbnail", { version: found.version });
    }
    const key =
      asset === "pdf"
        ? linkKeys.pdf(view.link.id, found.version)
        : linkKeys.thumbnail(view.link.id, found.version);
    return { view, version: found, key };
  }
}

export class ListMyLinks {
  constructor(private readonly deps: LinkDeps) {}

  async execute(
    principal: Principal,
  ): Promise<{ handle: string; links: DocLink[]; usedBytes: number }> {
    const userId = requireUser(principal, "list your links");
    const [handle, links, usedBytes] = await Promise.all([
      ensureHandle(this.deps, userId),
      this.deps.links.listByOwner(userId),
      this.deps.links.storageUsed(userId),
    ]);
    return { handle, links, usedBytes };
  }
}

/** The owner's view of one link, private ones included. */
export class GetMyLink {
  constructor(private readonly deps: LinkDeps) {}

  async execute(principal: Principal, slug: string): Promise<LinkView> {
    const { handle, link } = await ownLink(this.deps, principal, slug, "see your links");
    return { link, handle, versions: await this.deps.links.listVersions(link.id), canEdit: true };
  }
}

/** Public links of a handle, for a profile page. Unknown handles list nothing. */
export class ListPublicLinks {
  constructor(private readonly deps: LinkDeps) {}

  async execute(handle: string): Promise<{ handle: string; links: DocLink[] }> {
    const h = handle.toLowerCase();
    const ownerId = await this.deps.handles.owner(h);
    if (!ownerId) throw new NotFoundError(`No user "${h}"`, { handle: h });
    const links = await this.deps.links.listByOwner(ownerId, true);
    return { handle: h, links: links.filter((l) => l.currentVersion !== undefined) };
  }
}

export interface LinkPatch {
  title?: string;
  visibility?: LinkVisibility | string;
}

export class UpdateLink {
  constructor(private readonly deps: LinkDeps) {}

  async execute(principal: Principal, slug: string, patch: LinkPatch): Promise<LinkView> {
    const { link } = await ownLink(this.deps, principal, slug, "edit links");
    if (patch.title !== undefined) link.title = validateTitle(patch.title);
    if (patch.visibility !== undefined) link.visibility = validateVisibility(patch.visibility);
    link.updatedAt = this.deps.clock.now();
    await this.deps.links.update(link);
    return new GetMyLink(this.deps).execute(principal, slug);
  }
}

export class DeleteLink {
  constructor(private readonly deps: LinkDeps) {}

  async execute(principal: Principal, slug: string): Promise<void> {
    const deps = this.deps;
    const { userId, link } = await ownLink(deps, principal, slug, "delete links");
    const versions = await deps.links.listVersions(link.id);
    await deps.links.delete(link.id);
    await deps.artifacts.deletePrefix(linkKeys.prefix(link.id)).catch(() => undefined);
    await collectBlobs(
      deps,
      userId,
      versions.flatMap((v) => v.files.map((f) => f.sha256)),
    );
  }
}

export class GetHandle {
  constructor(private readonly deps: LinkDeps) {}
  execute(principal: Principal): Promise<string> {
    return ensureHandle(this.deps, requireUser(principal, "see your handle"));
  }
}

/** Changes the handle. Old `/d/<old>/...` URLs stop working, and the old handle is released. */
export class SetHandle {
  constructor(private readonly deps: LinkDeps) {}

  async execute(principal: Principal, handle: string): Promise<string> {
    const userId = requireUser(principal, "change your handle");
    const wanted = validateHandle(handle);
    const current = await this.deps.handles.byUser(userId);
    if (current === wanted) return wanted;
    if (!(await this.deps.handles.set(userId, wanted, this.deps.clock.now()))) {
      throw new ConflictError(`The handle "${wanted}" is taken`, { handle: wanted });
    }
    return wanted;
  }
}
