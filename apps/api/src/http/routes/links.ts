import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import {
  createProject,
  type DocLink,
  InvalidProjectError,
  LINK_LIMITS,
  type LinkBuildSource,
  type LinkVersion,
  type LinkView,
  NotFoundError,
} from "@latex-api/core";
import type { Context } from "hono";
import type { Env } from "../auth";
import { fromJson, fromRequest, type ParsedProjectInput } from "../body";
import { toJobDto } from "../dto";
import { CompileRequestSchema, EngineSchema, ProblemSchema } from "../schemas";
import { respondSync } from "./compile";

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------

const VisibilitySchema = z.enum(["public", "unlisted", "private"]).openapi("LinkVisibility", {
  description:
    "`public`: listed on your profile. `unlisted` (default): anyone with the URL. `private`: only you, with a credential.",
});

const SourceSchema = z
  .object({
    repo: z.string().optional().openapi({ example: "octocat/thesis" }),
    commit: z.string().optional().openapi({ example: "4f2c1e9" }),
    ref: z.string().optional().openapi({ example: "refs/heads/main" }),
    url: z.string().optional().openapi({ description: "Commit, run or pull request URL" }),
  })
  .openapi("LinkBuildSource");

const LastBuildSchema = z
  .object({
    status: z.enum(["succeeded", "failed"]),
    at: z.string(),
    version: z.number().int().optional(),
    reason: z.string().optional(),
    message: z.string().optional(),
    errors: z.number().int().optional(),
    source: SourceSchema.optional(),
    jobId: z.string().optional().openapi({ description: "Owner only." }),
    logUrl: z.string().optional().openapi({ description: "Owner only; expires with the job." }),
  })
  .openapi("LinkLastBuild");

const LinkSchema = z
  .object({
    handle: z.string().openapi({ example: "jibaru" }),
    slug: z.string().openapi({ example: "thesis" }),
    title: z.string(),
    visibility: VisibilitySchema,
    currentVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: "Version shown at the URL; null until a build succeeds." }),
    pages: z.number().int().optional(),
    lastBuild: LastBuildSchema.optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    links: z.object({
      web: z.string().openapi({ description: "Viewer page: the permanent URL to share." }),
      pdf: z.string().openapi({ description: "Always the current PDF." }),
      thumbnail: z.string(),
      self: z.string(),
    }),
  })
  .openapi("Link");

const VersionSchema = z
  .object({
    version: z.number().int(),
    pages: z.number().int().optional(),
    pdfBytes: z.number().int(),
    engine: EngineSchema,
    entrypoint: z.string(),
    fileCount: z.number().int(),
    sourceBytes: z.number().int(),
    source: SourceSchema.optional(),
    createdAt: z.string(),
    links: z.object({ pdf: z.string(), thumbnail: z.string().optional() }),
  })
  .openapi("LinkVersion");

const LinkDetailSchema = LinkSchema.extend({
  canEdit: z.boolean(),
  versions: z.array(VersionSchema),
}).openapi("LinkDetail");

const BuildJsonSchema = CompileRequestSchema.extend({
  title: z.string().optional(),
  visibility: VisibilitySchema.optional(),
  source: SourceSchema.optional(),
}).openapi("LinkBuildRequest");

const SlugParam = z.object({
  slug: z.string().openapi({ param: { name: "slug", in: "path" }, example: "thesis" }),
});
const PublicParams = z.object({
  handle: z.string().openapi({ param: { name: "handle", in: "path" }, example: "jibaru" }),
  slug: z.string().openapi({ param: { name: "slug", in: "path" }, example: "thesis" }),
});

const problems = (codes: Record<number, string>) =>
  Object.fromEntries(
    Object.entries(codes).map(([code, description]) => [
      code,
      { description, content: { "application/problem+json": { schema: ProblemSchema } } },
    ]),
  );

const buildBody = {
  content: {
    "application/json": { schema: BuildJsonSchema },
    "multipart/form-data": {
      schema: {
        type: "object" as const,
        properties: {
          project: { type: "string" as const, format: "binary", description: "Zip of the project" },
          files: { type: "array" as const, items: { type: "string" as const, format: "binary" } },
          entrypoint: { type: "string" as const },
          engine: { type: "string" as const },
          force: { type: "string" as const, enum: ["true", "false"] },
          timeoutMs: { type: "string" as const },
          bibliography: { type: "string" as const, enum: ["auto", "bibtex", "biber", "none"] },
          title: { type: "string" as const },
          visibility: { type: "string" as const, enum: ["public", "unlisted", "private"] },
          repo: { type: "string" as const },
          commit: { type: "string" as const },
          ref: { type: "string" as const },
          sourceUrl: { type: "string" as const },
        },
      },
    },
    "application/zip": {
      schema: { type: "string" as const, format: "binary" },
    },
  },
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

const listMineRoute = createRoute({
  method: "get",
  path: "/v1/links",
  tags: ["Links"],
  summary: "List your links",
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: "Your handle, links (newest first) and storage use",
      content: {
        "application/json": {
          schema: z.object({
            handle: z.string(),
            usedBytes: z.number().int(),
            limits: z.object({
              links: z.number().int(),
              versionsKept: z.number().int(),
              storageBytes: z.number().int(),
            }),
            links: z.array(LinkSchema),
          }),
        },
      },
    },
    ...problems({ 403: "Not a user credential" }),
  },
});

const buildRoute = createRoute({
  method: "post",
  path: "/v1/links/{slug}/builds",
  tags: ["Links"],
  summary: "Build a project into a permanent link",
  description:
    "Compiles the project like `POST /v1/compile` and, when it produces a PDF, makes it the new version of the link `/d/<your handle>/<slug>`. The link is created on its first build (unlisted unless `visibility` says otherwise). When the build fails, the previous version stays online and the answer is the same problem document as a failed compile, with the `link` added. Multipart bodies take the source fields as `repo`, `commit`, `ref` and `sourceUrl`.",
  security: [{ bearerAuth: [] }],
  request: { params: SlugParam, body: buildBody },
  responses: {
    201: {
      description: "New version published",
      content: {
        "application/json": {
          schema: z.object({
            link: LinkDetailSchema,
            version: VersionSchema,
            job: z.object({ id: z.string(), cached: z.boolean(), durationMs: z.number() }),
          }),
        },
      },
    },
    ...problems({
      400: "Invalid slug, metadata or project",
      403: "Not a user credential",
      409: "Too many links or storage full",
      422: "LaTeX reported errors (the link keeps its previous version)",
      429: "Rate limited",
    }),
  },
});

const getMineRoute = createRoute({
  method: "get",
  path: "/v1/links/{slug}",
  tags: ["Links"],
  summary: "Get one of your links with its versions",
  security: [{ bearerAuth: [] }],
  request: { params: SlugParam },
  responses: {
    200: {
      description: "Link",
      content: { "application/json": { schema: z.object({ link: LinkDetailSchema }) } },
    },
    ...problems({ 404: "No such link" }),
  },
});

const patchRoute = createRoute({
  method: "patch",
  path: "/v1/links/{slug}",
  tags: ["Links"],
  summary: "Rename a link or change its visibility",
  security: [{ bearerAuth: [] }],
  request: {
    params: SlugParam,
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z
            .object({ title: z.string().optional(), visibility: VisibilitySchema.optional() })
            .openapi("LinkPatchRequest"),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Updated",
      content: { "application/json": { schema: z.object({ link: LinkDetailSchema }) } },
    },
    ...problems({ 400: "Invalid title or visibility", 404: "No such link" }),
  },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/v1/links/{slug}",
  tags: ["Links"],
  summary: "Delete a link and every version",
  security: [{ bearerAuth: [] }],
  request: { params: SlugParam },
  responses: { 204: { description: "Deleted" }, ...problems({ 404: "No such link" }) },
});

const HandleBody = z.object({ handle: z.string() }).openapi("Handle");

const getHandleRoute = createRoute({
  method: "get",
  path: "/v1/me/handle",
  tags: ["Links"],
  summary: "Your public handle",
  description: "The first segment of your link URLs. Claimed from your username on first use.",
  security: [{ bearerAuth: [] }],
  responses: {
    200: { description: "Handle", content: { "application/json": { schema: HandleBody } } },
    ...problems({ 403: "Not a user credential" }),
  },
});

const setHandleRoute = createRoute({
  method: "put",
  path: "/v1/me/handle",
  tags: ["Links"],
  summary: "Change your public handle",
  description:
    "Every link moves to the new handle; URLs with the old handle stop working and the old handle can be claimed by someone else.",
  security: [{ bearerAuth: [] }],
  request: {
    body: { required: true, content: { "application/json": { schema: HandleBody } } },
  },
  responses: {
    200: { description: "Changed", content: { "application/json": { schema: HandleBody } } },
    ...problems({ 400: "Invalid or reserved handle", 409: "Taken" }),
  },
});

const profileRoute = createRoute({
  method: "get",
  path: "/v1/d/{handle}",
  tags: ["Links"],
  summary: "Public links of a user",
  request: {
    params: z.object({
      handle: z.string().openapi({ param: { name: "handle", in: "path" }, example: "jibaru" }),
    }),
  },
  responses: {
    200: {
      description: "Links with `visibility: public` and at least one successful build",
      content: {
        "application/json": {
          schema: z.object({ handle: z.string(), links: z.array(LinkSchema) }),
        },
      },
    },
    ...problems({ 404: "Unknown handle" }),
  },
});

const publicGetRoute = createRoute({
  method: "get",
  path: "/v1/d/{handle}/{slug}",
  tags: ["Links"],
  summary: "Resolve a link",
  description:
    "Public and unlisted links need no credential; private links only answer their owner.",
  request: { params: PublicParams },
  responses: {
    200: {
      description: "Link with its versions",
      content: { "application/json": { schema: z.object({ link: LinkDetailSchema }) } },
    },
    ...problems({ 404: "Unknown link, or private" }),
  },
});

const assetQuery = z.object({
  v: z.coerce
    .number()
    .int()
    .min(1)
    .optional()
    .openapi({ description: "A specific version; defaults to the current one." }),
  download: z.enum(["true", "false"]).optional(),
});

const publicPdfRoute = createRoute({
  method: "get",
  path: "/v1/d/{handle}/{slug}/pdf",
  tags: ["Links"],
  summary: "The PDF of a link",
  description:
    "Always the latest successful build unless `v` is given. Answers with an `ETag` per version; versioned URLs are cacheable forever.",
  request: { params: PublicParams, query: assetQuery },
  responses: {
    200: {
      description: "PDF",
      content: { "application/pdf": { schema: { type: "string", format: "binary" } } },
    },
    304: { description: "Not modified" },
    ...problems({ 404: "Unknown link, no successful build yet, or version pruned" }),
  },
});

const publicThumbRoute = createRoute({
  method: "get",
  path: "/v1/d/{handle}/{slug}/thumbnail",
  tags: ["Links"],
  summary: "PNG of the first page",
  request: { params: PublicParams, query: assetQuery },
  responses: {
    200: {
      description: "PNG",
      content: { "image/png": { schema: { type: "string", format: "binary" } } },
    },
    304: { description: "Not modified" },
    ...problems({ 404: "Unknown link or no thumbnail" }),
  },
});

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

function urls(base: string, handle: string, slug: string) {
  const api = `${base}/v1/d/${handle}/${slug}`;
  return {
    web: `${base}/d/${handle}/${slug}`,
    api,
    pdf: `${api}/pdf`,
    thumbnail: `${api}/thumbnail`,
  };
}

function toLinkDto(
  link: DocLink,
  handle: string,
  base: string,
  owner: boolean,
  current?: LinkVersion,
) {
  const u = urls(base, handle, link.slug);
  const lb = link.lastBuild;
  return {
    handle,
    slug: link.slug,
    title: link.title,
    visibility: link.visibility,
    currentVersion: link.currentVersion ?? null,
    pages: current?.pages,
    lastBuild: lb
      ? {
          status: lb.status,
          at: lb.at.toISOString(),
          version: lb.version,
          reason: lb.reason,
          message: owner ? lb.message : undefined,
          errors: lb.errors,
          source: lb.source,
          jobId: owner ? lb.jobId : undefined,
          logUrl: owner && lb.status === "failed" ? `${base}/v1/jobs/${lb.jobId}/log` : undefined,
        }
      : undefined,
    createdAt: link.createdAt.toISOString(),
    updatedAt: link.updatedAt.toISOString(),
    links: {
      web: u.web,
      pdf: u.pdf,
      thumbnail: link.currentVersion ? `${u.thumbnail}?v=${link.currentVersion}` : u.thumbnail,
      self: owner ? `${base}/v1/links/${link.slug}` : u.api,
    },
  };
}

function toVersionDto(v: LinkVersion, handle: string, slug: string, base: string) {
  const u = urls(base, handle, slug);
  return {
    version: v.version,
    pages: v.pages,
    pdfBytes: v.pdfBytes,
    engine: v.engine,
    entrypoint: v.entrypoint,
    fileCount: v.files.length,
    sourceBytes: v.files.reduce((n, f) => n + f.size, 0),
    source: v.source,
    createdAt: v.createdAt.toISOString(),
    links: {
      pdf: `${u.pdf}?v=${v.version}`,
      thumbnail: v.thumbnailBytes > 0 ? `${u.thumbnail}?v=${v.version}` : undefined,
    },
  };
}

function toDetailDto(view: LinkView, base: string) {
  const current = view.versions.find((v) => v.version === view.link.currentVersion);
  return {
    ...toLinkDto(view.link, view.handle, base, view.canEdit, current),
    canEdit: view.canEdit,
    versions: view.versions.map((v) => toVersionDto(v, view.handle, view.link.slug, base)),
  };
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

interface BuildInput {
  project: ParsedProjectInput;
  title?: string;
  visibility?: string;
  source?: LinkBuildSource;
}

async function parseBuild(c: Context<Env>): Promise<BuildInput> {
  const contentType = (c.req.header("content-type") ?? "").toLowerCase();
  if (/^application\/([a-z-.]+\+)?json/.test(contentType)) {
    const parsed = BuildJsonSchema.safeParse(await c.req.json());
    if (!parsed.success) {
      throw new InvalidProjectError("Invalid build request", { issues: parsed.error.issues });
    }
    const { title, visibility, source, ...compile } = parsed.data;
    return { project: fromJson(compile), title, visibility, source };
  }
  const project = await fromRequest(c, c.get("container").config.limits);
  const f = project.fields;
  return {
    project,
    title: f.title,
    visibility: f.visibility,
    source: { repo: f.repo, commit: f.commit, ref: f.ref, url: f.sourceUrl },
  };
}

function cacheHeaders(view: LinkView, versioned: boolean): Record<string, string> {
  if (view.link.visibility === "private") return { "cache-control": "private, no-store" };
  return {
    "cache-control": versioned
      ? "public, max-age=31536000, immutable"
      : "public, max-age=60, must-revalidate",
  };
}

export function registerLinkRoutes(app: OpenAPIHono<Env>) {
  app.openapi(listMineRoute, async (c) => {
    const container = c.get("container");
    const mine = await container.useCases.listMyLinks.execute(c.get("principal"));
    const base = container.config.publicUrl;
    return c.json(
      {
        handle: mine.handle,
        usedBytes: mine.usedBytes,
        limits: {
          links: LINK_LIMITS.perUser,
          versionsKept: LINK_LIMITS.versionsKept,
          storageBytes: LINK_LIMITS.storageBytes,
        },
        links: mine.links.map((l) => toLinkDto(l, mine.handle, base, true)),
      },
      200,
    );
  });

  app.openapi(buildRoute, async (c) => {
    const container = c.get("container");
    const input = await parseBuild(c);
    const project = createProject(
      {
        files: input.project.files,
        entrypoint: input.project.entrypoint,
        engine: input.project.engine,
      },
      container.config.limits,
    );
    const principal = c.get("principal");
    const result = await container.useCases.buildLink.execute({
      principal,
      slug: c.req.valid("param").slug,
      project,
      title: input.title,
      visibility: input.visibility,
      source: input.source,
      options: input.project.options,
    });
    const base = container.config.publicUrl;
    if (!result.ok) {
      return respondSync(c, result.job, {
        link: toLinkDto(result.link, result.handle, base, true),
      }) as never;
    }
    const view = await container.useCases.getMyLink.execute(principal, result.link.slug);
    const job = toJobDto(result.job, base);
    return c.json(
      {
        link: toDetailDto(view, base),
        version: toVersionDto(result.version, result.handle, result.link.slug, base),
        job: {
          id: job.id,
          cached: result.job.result?.cached ?? false,
          durationMs: result.job.result?.durationMs ?? 0,
        },
      },
      201,
      { Location: urls(base, result.handle, result.link.slug).web, "X-Job-Id": result.job.id },
    );
  });

  app.openapi(getMineRoute, async (c) => {
    const container = c.get("container");
    const view = await container.useCases.getMyLink.execute(
      c.get("principal"),
      c.req.valid("param").slug,
    );
    return c.json({ link: toDetailDto(view, container.config.publicUrl) }, 200);
  });

  app.openapi(patchRoute, async (c) => {
    const container = c.get("container");
    const view = await container.useCases.updateLink.execute(
      c.get("principal"),
      c.req.valid("param").slug,
      c.req.valid("json"),
    );
    return c.json({ link: toDetailDto(view, container.config.publicUrl) }, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    await c
      .get("container")
      .useCases.deleteLink.execute(c.get("principal"), c.req.valid("param").slug);
    return c.body(null, 204) as never;
  });

  app.openapi(getHandleRoute, async (c) => {
    const handle = await c.get("container").useCases.getHandle.execute(c.get("principal"));
    return c.json({ handle }, 200);
  });

  app.openapi(setHandleRoute, async (c) => {
    const handle = await c
      .get("container")
      .useCases.setHandle.execute(c.get("principal"), c.req.valid("json").handle);
    return c.json({ handle }, 200);
  });

  app.openapi(profileRoute, async (c) => {
    const container = c.get("container");
    const res = await container.useCases.listPublicLinks.execute(c.req.valid("param").handle);
    const base = container.config.publicUrl;
    return c.json(
      { handle: res.handle, links: res.links.map((l) => toLinkDto(l, res.handle, base, false)) },
      200,
      { "cache-control": "public, max-age=60" },
    );
  });

  app.openapi(publicGetRoute, async (c) => {
    const container = c.get("container");
    const { handle, slug } = c.req.valid("param");
    const view = await container.useCases.getLink.execute(handle, slug, c.get("principal"));
    return c.json({ link: toDetailDto(view, container.config.publicUrl) }, 200, {
      "cache-control": view.link.visibility === "private" ? "private, no-store" : "no-cache",
    });
  });

  for (const [route, asset] of [
    [publicPdfRoute, "pdf"],
    [publicThumbRoute, "thumbnail"],
  ] as const) {
    app.openapi(route, async (c) => {
      const container = c.get("container");
      const { handle, slug } = c.req.valid("param");
      const query = c.req.valid("query");
      const { view, version, key } = await container.useCases.getLinkAsset.execute(
        handle,
        slug,
        asset,
        query.v,
        c.get("principal"),
      );
      const etag = `"${view.link.id}-v${version.version}-${asset}"`;
      const headers: Record<string, string> = {
        etag,
        ...cacheHeaders(view, query.v !== undefined),
        "x-link-version": String(version.version),
      };
      if (c.req.header("if-none-match") === etag) {
        return new Response(null, { status: 304, headers }) as never;
      }
      const stream = await container.deps.artifacts.stream(key);
      if (!stream) throw new NotFoundError("The file is missing", { handle, slug });
      const disposition = query.download === "true" ? "attachment" : "inline";
      const filename = `${view.link.slug}${query.v ? `-v${version.version}` : ""}.${asset === "pdf" ? "pdf" : "png"}`;
      return new Response(stream, {
        headers: {
          ...headers,
          "content-type": asset === "pdf" ? "application/pdf" : "image/png",
          ...(asset === "pdf" ? { "content-length": String(version.pdfBytes) } : {}),
          "content-disposition": `${disposition}; filename="${filename}"`,
        },
      }) as never;
    });
  }
}
