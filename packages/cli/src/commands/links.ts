import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  Link,
  LinkBuildInput,
  LinkBuildResult,
  LinkBuildSourceInput,
  LinkDetail,
  LinkVisibility,
} from "@jibaru/latex-api-sdk";
import { CompileFailedError } from "@jibaru/latex-api-sdk";
import { rt } from "../blocks/runtime";
import { colors, sanitize } from "../blocks/style";
import { group, leaf, t } from "../command";
import type { AppContext } from "../context";
import { CliError, EXIT } from "../exit";
import { approve } from "../gate";
import { out, progress } from "../output";
import {
  BIBLIOGRAPHY_MODES,
  ENGINES,
  packProject,
  parseCompileOptions,
  parseEngine,
  type ResolvedProject,
  resolveProject,
} from "../project";
import { formatBytes, plural, relativeToCwd, renderFields, renderTable } from "../ui";
import { withUploadContext } from "./compile";

const VISIBILITIES = ["public", "unlisted", "private"] as const;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

const slugArg = {
  slug: {
    type: "positional",
    description: "Link slug: the last part of /d/<handle>/<slug>",
    required: true,
  },
} as const;

/** `My Thesis_v2` → `my-thesis-v2`; used to default the slug to the folder name. */
export function slugFrom(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60)
      .replace(/-+$/g, "") || "document"
  );
}

function checkSlug(slug: string): string {
  if (!SLUG.test(slug)) {
    throw new CliError(
      "usage",
      `Invalid slug "${slug}": use 1-60 characters of a-z, 0-9 and '-', starting and ending with a letter or digit`,
      { exitCode: EXIT.USAGE, hint: "e.g. --slug my-thesis" },
    );
  }
  return slug;
}

function git(cwd: string, args: string[]): string | undefined {
  try {
    return (
      execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim() || undefined
    );
  } catch {
    return undefined;
  }
}

/** `git@github.com:a/b.git` or `https://github.com/a/b` → `a/b` (GitHub only). */
export function githubRepo(remote: string | undefined): string | undefined {
  const m = remote ? /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(remote) : null;
  return m?.[1];
}

/**
 * Where this build comes from: GitHub Actions variables when running there, else the local
 * git checkout (commit, branch and a GitHub remote). Explicit flags win.
 */
export function detectSource(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
): LinkBuildSourceInput | undefined {
  if (env.GITHUB_ACTIONS === "true" && env.GITHUB_REPOSITORY && env.GITHUB_SHA) {
    const server = env.GITHUB_SERVER_URL ?? "https://github.com";
    return {
      repo: env.GITHUB_REPOSITORY,
      commit: env.GITHUB_SHA,
      ref: env.GITHUB_REF,
      url: env.GITHUB_RUN_ID
        ? `${server}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
        : `${server}/${env.GITHUB_REPOSITORY}/commit/${env.GITHUB_SHA}`,
    };
  }
  const commit = git(dir, ["rev-parse", "HEAD"]);
  if (!commit) return undefined;
  const repo = githubRepo(git(dir, ["config", "--get", "remote.origin.url"]));
  const branch = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const dirty = Boolean(git(dir, ["status", "--porcelain", "--untracked-files=no"]));
  return {
    repo,
    commit: dirty ? `${commit} (uncommitted changes)` : commit,
    ref: branch && branch !== "HEAD" ? `refs/heads/${branch}` : undefined,
    url: repo && !dirty ? `https://github.com/${repo}/commit/${commit}` : undefined,
  };
}

export interface LinkBuildFlags {
  slug: string;
  title?: string;
  visibility?: string;
  engine?: string;
  timeout?: string;
  bibliography?: string;
  force?: boolean;
  repo?: string;
  commit?: string;
  ref?: string;
  sourceUrl?: string;
}

/** Packs the project (a single file is sent on its own) and builds it into the link. */
export async function buildIntoLink(
  app: AppContext,
  project: ResolvedProject,
  flags: LinkBuildFlags,
): Promise<LinkBuildResult> {
  const { api, settings } = await app.api({ requireAuth: true });
  const slug = checkSlug(flags.slug);
  const detected = detectSource(project.dir) ?? {};
  const source: LinkBuildSourceInput = {
    repo: flags.repo ?? detected.repo,
    commit: flags.commit ?? detected.commit,
    ref: flags.ref ?? detected.ref,
    url: flags.sourceUrl ?? detected.url,
  };
  const base = {
    entrypoint: project.entrypoint,
    engine: parseEngine(flags.engine),
    title: flags.title,
    visibility: flags.visibility as LinkVisibility | undefined,
    source,
    options: parseCompileOptions({
      timeout: flags.timeout,
      bibliography: flags.bibliography,
      force: flags.force,
    }),
  };
  let input: LinkBuildInput;
  let bytes: number;
  if (project.transport === "single" && project.filePath) {
    const content = await fs.readFile(project.filePath);
    const name = path.basename(project.filePath);
    input = {
      ...base,
      entrypoint: name,
      files: [{ path: name, content: new Uint8Array(content) }],
    };
    bytes = content.byteLength;
  } else {
    const zip = await packProject(project);
    input = { ...base, zip };
    bytes = zip.byteLength;
  }
  const status = progress(
    `Building ${slug} on ${new URL(settings.baseUrl).host} (${formatBytes(bytes)} uploaded)`,
  );
  try {
    const result = await api.links.build(slug, input);
    status.stop();
    return result;
  } catch (error) {
    status.fail(
      error instanceof CompileFailedError
        ? "Build failed; the link keeps its previous version"
        : "Build failed",
    );
    throw withUploadContext(error, { uploadBytes: bytes, transport: project.transport });
  }
}

export function renderBuilt(result: LinkBuildResult): void {
  const c = colors(rt().stdout);
  const { link, version, job } = result;
  const bits = [`v${version.version}`];
  if (version.pages) bits.push(plural(version.pages, "page"));
  bits.push(formatBytes(version.pdfBytes));
  if (job.cached) bits.push(c.info("cached"));
  out(`${c.ok("✔")} ${c.bold(sanitize(link.title))} ${c.muted(bits.join("  ·  "))}`);
  out(`  ${c.bold(link.links.web)}`);
  out(c.muted(`  PDF: ${link.links.pdf}  ·  ${link.visibility}`));
}

const visibilityFlag = {
  type: "enum" as const,
  options: [...VISIBILITIES],
  description: "public (on your profile), unlisted (default: anyone with the URL) or private",
};

const sourceFlags = {
  repo: {
    type: "string",
    description: "Source repository shown with the version (default: detected)",
    valueHint: "owner/name",
  },
  commit: { type: "string", description: "Commit shown with the version (default: git HEAD)" },
  ref: { type: "string", description: "Branch or tag ref (default: detected)" },
  "source-url": {
    type: "string",
    description: "Commit, run or pull request URL (default: detected)",
  },
} as const;

const publishCommand = leaf({
  name: "publish",
  description: "Compile a project into a permanent link that always shows the latest build",
  args: {
    path: {
      type: "positional",
      description: "Project directory or main .tex file (default: .)",
      required: false,
    },
    slug: { type: "string", description: "Link slug (default: the folder name)" },
    title: { type: "string", description: "Title shown on the link page (default: the slug)" },
    visibility: visibilityFlag,
    entrypoint: { type: "string", description: "Main .tex file inside the directory" },
    engine: { type: "enum", options: [...ENGINES], description: "TeX engine (default: detected)" },
    timeout: { type: "string", description: "Compile timeout in milliseconds", valueHint: "ms" },
    bibliography: {
      type: "enum",
      options: [...BIBLIOGRAPHY_MODES],
      description: "Bibliography tool: auto, bibtex, biber or none",
    },
    force: { type: "boolean", description: "Skip the server-side cache" },
    ...sourceFlags,
    yes: { type: "boolean", description: "Confirm making the link public" },
  },
  contract: {
    data: t.object({
      link: t.ref("LinkDetail"),
      version: t.ref("LinkVersion"),
      job: t.object({ id: t.string(), cached: t.boolean(), durationMs: t.number() }),
    }),
    exitCodes: [EXIT.OK, EXIT.COMPILE_FAILED, EXIT.USAGE, EXIT.AUTH, EXIT.CONFLICT],
    auth: "required",
    effect: "write",
    notes:
      "The link /d/<handle>/<slug> is created on its first build and every successful build becomes its new version (the last 10 are kept). On LaTeX errors: exit 1 with compile_failed diagnostics like `compile`, and the link keeps showing its previous version. Commit, repo and ref are read from GitHub Actions or the local git checkout unless given. --visibility public needs --yes in machine mode.",
  },
  examples: [
    "latex-api links publish ./thesis --slug thesis",
    "latex-api links publish paper/ --slug paper --visibility public --yes",
    "latex-api links publish cv.tex --slug cv --json | jq -r '.data.link.links.web'",
  ],
  async run({ args, app, machine }) {
    const project = await resolveProject(args.path, {
      entrypoint: args.entrypoint,
      withSiblings: true,
    });
    const slug = args.slug ?? slugFrom(path.basename(project.dir));
    if (args.visibility === "public") {
      await approve({
        summary: `Make the link "${slug}" public (listed on your profile)`,
        details: [["folder", relativeToCwd(project.dir) || "."]],
        retryCommand: "re-run the same command with --yes",
        yes: args.yes,
        machine,
      });
    }
    const result = await buildIntoLink(app, project, {
      slug,
      title: args.title,
      visibility: args.visibility,
      engine: args.engine,
      timeout: args.timeout,
      bibliography: args.bibliography,
      force: args.force,
      repo: args.repo,
      commit: args.commit,
      ref: args.ref,
      sourceUrl: args["source-url"],
    });
    return {
      data: result,
      human: renderBuilt,
      nextSteps: [`latex-api links get ${result.link.slug}`],
    };
  },
});

function renderLinkRow(l: Link) {
  const c = colors(rt().stdout);
  const status =
    l.lastBuild?.status === "failed"
      ? c.danger("✖ failed")
      : l.currentVersion
        ? c.ok("✔")
        : c.muted("–");
  return [
    c.info(l.slug),
    sanitize(l.title),
    l.visibility,
    l.currentVersion ? `v${l.currentVersion}` : c.muted("none"),
    status,
    c.muted(l.updatedAt.slice(0, 10)),
  ];
}

const listCommand = leaf({
  name: "list",
  description: "List your permanent links and storage use",
  args: {},
  contract: {
    data: t.object({
      handle: t.string(),
      usedBytes: t.number(),
      limits: t.object({ links: t.number(), versionsKept: t.number(), storageBytes: t.number() }),
      links: t.array(t.ref("Link")),
    }),
    exitCodes: [EXIT.OK, EXIT.AUTH],
    auth: "required",
    effect: "read",
  },
  examples: [
    "latex-api links list",
    "latex-api links list --json | jq -r '.data.links[].links.web'",
  ],
  async run({ app }) {
    const { api } = await app.api({ requireAuth: true });
    const data = await api.links.list();
    return {
      data,
      human: (d) => {
        const c = colors(rt().stdout);
        if (d.links.length === 0) {
          out("You have no links yet.");
          return;
        }
        out(
          renderTable(
            ["slug", "title", "visibility", "current", "last build", "updated"],
            d.links.map(renderLinkRow),
            { maxWidths: { 1: 36 } },
          ),
        );
        out(
          c.muted(
            `  ${plural(d.links.length, "link")} of ${d.limits.links} · ${formatBytes(d.usedBytes)} of ${formatBytes(d.limits.storageBytes)} · https://…/d/${d.handle}/<slug>`,
          ),
        );
      },
      nextSteps: ["latex-api links publish <dir> --slug <slug>"],
    };
  },
});

function renderLink(l: LinkDetail) {
  const c = colors(rt().stdout);
  out(`${c.bold(sanitize(l.title))}  ${c.muted(l.visibility)}`);
  const lb = l.lastBuild;
  out(
    renderFields([
      ["url", l.links.web],
      ["pdf", l.links.pdf],
      [
        "current",
        l.currentVersion
          ? `v${l.currentVersion}${l.pages ? ` · ${plural(l.pages, "page")}` : ""}`
          : "no successful build yet",
      ],
      [
        "last build",
        lb
          ? `${lb.status === "failed" ? c.danger("failed") : c.ok("succeeded")} ${lb.at.slice(0, 16).replace("T", " ")}${lb.errors ? ` · ${plural(lb.errors, "error")}` : ""}`
          : undefined,
      ],
      ["log", lb?.logUrl],
    ]),
  );
  if (l.versions.length > 0) {
    out("");
    out(
      renderTable(
        ["version", "pages", "size", "commit", "built"],
        l.versions.map((v) => [
          `v${v.version}${v.version === l.currentVersion ? c.ok(" ●") : ""}`,
          v.pages ? String(v.pages) : "",
          formatBytes(v.pdfBytes),
          c.muted(sanitize(v.source?.commit?.slice(0, 12) ?? "")),
          c.muted(v.createdAt.slice(0, 16).replace("T", " ")),
        ]),
      ),
    );
  }
}

const getCommand = leaf({
  name: "get",
  description: "Show one of your links with its versions",
  args: slugArg,
  contract: {
    data: t.object({ link: t.ref("LinkDetail") }),
    exitCodes: [EXIT.OK, EXIT.AUTH, EXIT.NOT_FOUND],
    auth: "required",
    effect: "read",
  },
  examples: ["latex-api links get thesis"],
  async run({ args, app }) {
    const { api } = await app.api({ requireAuth: true });
    const link = await api.links.get(checkSlug(String(args.slug)));
    return { data: { link }, human: (d) => renderLink(d.link) };
  },
});

const setCommand = leaf({
  name: "set",
  description: "Rename a link or change who can see it",
  args: {
    ...slugArg,
    title: { type: "string", description: "New title" },
    visibility: visibilityFlag,
    yes: { type: "boolean", description: "Confirm making the link public" },
  },
  contract: {
    data: t.object({ link: t.ref("LinkDetail") }),
    exitCodes: [EXIT.OK, EXIT.USAGE, EXIT.AUTH, EXIT.NOT_FOUND],
    auth: "required",
    effect: "write",
  },
  examples: [
    "latex-api links set thesis --visibility private",
    'latex-api links set cv --title "CV — Ada"',
  ],
  async run({ args, app, machine }) {
    if (args.title === undefined && args.visibility === undefined) {
      throw new CliError("usage", "Nothing to change: pass --title and/or --visibility", {
        exitCode: EXIT.USAGE,
      });
    }
    const slug = checkSlug(String(args.slug));
    if (args.visibility === "public") {
      await approve({
        summary: `Make the link "${slug}" public (listed on your profile)`,
        details: [],
        retryCommand: `latex-api links set ${slug} --visibility public --yes`,
        yes: args.yes,
        machine,
      });
    }
    const { api } = await app.api({ requireAuth: true });
    const link = await api.links.update(slug, {
      title: args.title,
      visibility: args.visibility as LinkVisibility | undefined,
    });
    return {
      data: { link },
      human: (d) =>
        out(
          `${colors(rt().stdout).ok("✔")} ${d.link.slug}: ${sanitize(d.link.title)} · ${d.link.visibility}`,
        ),
    };
  },
});

const removeCommand = leaf({
  name: "remove",
  description: "Delete a link and every version (the URL stops working)",
  args: {
    ...slugArg,
    yes: { type: "boolean", description: "Skip the confirmation" },
    "dry-run": { type: "boolean", description: "Check that the link exists, change nothing" },
  },
  contract: {
    data: t.object({ slug: t.string(), removed: t.boolean(), "dryRun?": t.boolean() }),
    exitCodes: [EXIT.OK, EXIT.USAGE, EXIT.AUTH, EXIT.NOT_FOUND],
    auth: "required",
    effect: "destructive",
    notes: "Without --yes in machine mode it fails with confirmation_required.",
  },
  examples: ["latex-api links remove draft --dry-run", "latex-api links remove draft --yes"],
  async run({ args, app, machine }) {
    const { api } = await app.api({ requireAuth: true });
    const slug = checkSlug(String(args.slug));
    const link = await api.links.get(slug);
    if (args["dry-run"]) {
      return {
        data: { slug, removed: false, dryRun: true },
        human: () =>
          out(
            `${colors(rt().stdout).warn("dry run")} would delete ${link.links.web} (${plural(link.versions.length, "version")})`,
          ),
      };
    }
    await approve({
      summary: `Delete ${link.links.web} and its ${plural(link.versions.length, "version")}`,
      details: [["title", link.title]],
      retryCommand: `latex-api links remove ${slug} --yes`,
      yes: args.yes,
      machine,
    });
    await api.links.delete(slug);
    return {
      data: { slug, removed: true },
      human: () => out(`${colors(rt().stdout).ok("✔")} Deleted ${slug}`),
    };
  },
});

export const linksGroup = group({
  name: "links",
  description: "Permanent links: a fixed URL that always shows a project's latest build",
  commands: [publishCommand, listCommand, getCommand, setCommand, removeCommand],
});

const handleGetCommand = leaf({
  name: "get",
  description: "Show your public handle, the first part of your link URLs",
  args: {},
  contract: {
    data: t.object({ handle: t.string() }),
    exitCodes: [EXIT.OK, EXIT.AUTH],
    auth: "required",
    effect: "read",
  },
  examples: ["latex-api handle get"],
  async run({ app }) {
    const { api } = await app.api({ requireAuth: true });
    const handle = await api.links.handle();
    return { data: { handle }, human: (d) => out(d.handle) };
  },
});

const handleSetCommand = leaf({
  name: "set",
  description: "Change your public handle (old link URLs stop working)",
  args: {
    handle: {
      type: "positional",
      description: "3-30 characters of a-z, 0-9 and '-'",
      required: true,
    },
    yes: { type: "boolean", description: "Confirm that URLs with the old handle will break" },
  },
  contract: {
    data: t.object({ handle: t.string() }),
    exitCodes: [EXIT.OK, EXIT.USAGE, EXIT.AUTH, EXIT.CONFLICT],
    auth: "required",
    effect: "write",
    notes: "Without --yes in machine mode it fails with confirmation_required.",
  },
  examples: ["latex-api handle set ada-lovelace --yes"],
  async run({ args, app, machine }) {
    const { api } = await app.api({ requireAuth: true });
    const current = await api.links.handle();
    const wanted = String(args.handle).toLowerCase();
    if (wanted !== current) {
      await approve({
        summary: `Change your handle from "${current}" to "${wanted}"`,
        details: [["note", `every /d/${current}/… URL stops working`]],
        retryCommand: `latex-api handle set ${wanted} --yes`,
        yes: args.yes,
        machine,
      });
    }
    const handle = await api.links.setHandle(wanted);
    return {
      data: { handle },
      human: (d) => out(`${colors(rt().stdout).ok("✔")} Your handle is ${d.handle}`),
    };
  },
});

export const handleGroup = group({
  name: "handle",
  description: "Your public handle: /d/<handle>/<slug>",
  commands: [handleGetCommand, handleSetCommand],
});
