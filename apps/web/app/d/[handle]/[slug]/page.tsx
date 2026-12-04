import {
  ArrowSquareOutIcon,
  DownloadSimpleIcon,
  GitCommitIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react/dist/ssr";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatBytes } from "@/lib/gallery";
import { ago, getLink, shortCommit } from "@/lib/links";

type Props = { params: Promise<{ handle: string; slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle, slug } = await params;
  const { data } = await getLink(handle, slug);
  if (!data) return { title: "Link not found" };
  const l = data.link;
  return {
    title: `${l.title} · ${l.handle}`,
    description: `${l.title}, compiled with the LaTeX API${l.pages ? ` (${l.pages} pages)` : ""}.`,
    robots: l.visibility === "public" ? undefined : { index: false, follow: false },
    openGraph: l.currentVersion ? { images: [{ url: l.links.thumbnail, width: 600 }] } : undefined,
  };
}

export default async function LinkPage({ params }: Props) {
  const { handle, slug } = await params;
  const { data } = await getLink(handle, slug);
  if (!data) notFound();
  const l = data.link;
  const current = l.versions.find((v) => v.version === l.currentVersion);
  const failed = l.lastBuild?.status === "failed";
  const badge = `[![${l.title}](${l.links.thumbnail.split("?")[0]})](${l.links.web})`;
  const embed = `<iframe src="${l.links.pdf}" width="100%" height="800" title="${l.title}"></iframe>`;

  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <div>
          <p className="smallcaps">
            <Link href={`/d/${l.handle}`} className="quiet-link">
              {l.handle}
            </Link>{" "}
            / {l.slug}
            {l.visibility !== "unlisted" ? (
              <span className="badge ml-2">{l.visibility}</span>
            ) : null}
          </p>
          <h1 className="heading mt-2 text-3xl sm:text-4xl">{l.title}</h1>
          {current ? (
            <p className="mt-2 text-[0.92rem] text-ink-2">
              Version {current.version}
              {current.pages ? ` · ${current.pages} pages` : ""} · built {ago(current.createdAt)}
              {current.source?.commit ? (
                <>
                  {" "}
                  from{" "}
                  {current.source.url ? (
                    <a href={current.source.url} className="link font-mono text-[0.85rem]">
                      {shortCommit(current.source.commit)}
                    </a>
                  ) : (
                    <span className="font-mono text-[0.85rem]">
                      {shortCommit(current.source.commit)}
                    </span>
                  )}
                  {current.source.repo ? ` in ${current.source.repo}` : ""}
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        {current ? (
          <div className="flex flex-wrap gap-3">
            <a
              href={l.links.pdf}
              target="_blank"
              rel="noreferrer"
              className="btn btn-secondary inline-flex items-center gap-2"
            >
              <ArrowSquareOutIcon size={16} aria-hidden="true" />
              Open PDF
            </a>
            <a
              href={`${l.links.pdf}?download=true`}
              className="btn btn-primary inline-flex items-center gap-2"
            >
              <DownloadSimpleIcon size={16} aria-hidden="true" />
              Download
            </a>
          </div>
        ) : null}
      </div>

      {failed ? (
        <div
          role="status"
          className="mt-6 flex items-start gap-3 border border-rule bg-code p-4 text-[0.9rem]"
        >
          <WarningCircleIcon size={20} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
          <div>
            <p>
              The latest build failed {ago(l.lastBuild!.at)}
              {l.lastBuild?.errors ? ` with ${l.lastBuild.errors} LaTeX errors` : ""}
              {current ? `; this page still shows version ${current.version}.` : "."}
            </p>
            {l.canEdit && l.lastBuild?.logUrl ? (
              <p className="mt-1 text-ink-2">
                {l.lastBuild.message ? `${l.lastBuild.message}. ` : ""}
                See the{" "}
                <a href={l.lastBuild.logUrl} className="link">
                  compile log
                </a>{" "}
                (kept for 24 hours) or run <code>latex-api compile</code> locally for file:line
                diagnostics.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      {current ? (
        <iframe
          src={l.links.pdf}
          title={l.title}
          className="mt-8 h-[80vh] min-h-[32rem] w-full border border-rule bg-white"
        />
      ) : (
        <p className="mt-10 text-ink-2">
          This link has no successful build yet. Once one compiles, its PDF appears here.
        </p>
      )}

      <div className="mt-12 grid gap-12 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-labelledby="versions-title">
          <h2 id="versions-title" className="heading text-2xl">
            Versions
          </h2>
          <p className="mt-1 text-[0.85rem] text-ink-3">
            The URL always shows the newest successful build; the last 10 are kept.
          </p>
          <ol className="mt-4 divide-y divide-rule border-y border-rule">
            {l.versions.map((v) => (
              <li
                key={v.version}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-[0.9rem]"
              >
                <span>
                  <span className="font-medium">v{v.version}</span>
                  {v.version === l.currentVersion ? (
                    <span className="badge ml-2">current</span>
                  ) : null}
                  <span className="ml-3 text-ink-3">
                    {ago(v.createdAt)}
                    {v.pages ? ` · ${v.pages} pages` : ""} · {formatBytes(v.pdfBytes)}
                  </span>
                </span>
                <span className="flex items-center gap-4">
                  {v.source?.commit ? (
                    <span className="inline-flex items-center gap-1 font-mono text-[0.8rem] text-ink-2">
                      <GitCommitIcon size={14} aria-hidden="true" />
                      {v.source.url ? (
                        <a href={v.source.url} className="quiet-link">
                          {shortCommit(v.source.commit)}
                        </a>
                      ) : (
                        shortCommit(v.source.commit)
                      )}
                    </span>
                  ) : null}
                  <a href={v.links.pdf} target="_blank" rel="noreferrer" className="link">
                    PDF
                  </a>
                </span>
              </li>
            ))}
          </ol>
        </section>

        {current ? (
          <section aria-labelledby="share-title">
            <h2 id="share-title" className="heading text-2xl">
              Share
            </h2>
            <dl className="mt-4 space-y-4 text-[0.85rem]">
              <div>
                <dt className="text-ink-3">Page</dt>
                <dd>
                  <code className="block overflow-x-auto bg-code p-2">{l.links.web}</code>
                </dd>
              </div>
              <div>
                <dt className="text-ink-3">Always the latest PDF</dt>
                <dd>
                  <code className="block overflow-x-auto bg-code p-2">{l.links.pdf}</code>
                </dd>
              </div>
              <div>
                <dt className="text-ink-3">Markdown (README)</dt>
                <dd>
                  <code className="block overflow-x-auto whitespace-pre bg-code p-2">{badge}</code>
                </dd>
              </div>
              <div>
                <dt className="text-ink-3">Embed</dt>
                <dd>
                  <code className="block overflow-x-auto whitespace-pre bg-code p-2">{embed}</code>
                </dd>
              </div>
            </dl>
            {l.canEdit ? (
              <p className="mt-6 text-[0.85rem] text-ink-2">
                You own this link.{" "}
                <Link href="/dashboard/links" className="link">
                  Manage it
                </Link>
                , or rebuild with <code>latex-api links publish --slug {l.slug}</code>.
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
