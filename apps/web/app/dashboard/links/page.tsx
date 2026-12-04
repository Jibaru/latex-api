import type { Metadata } from "next";
import Link from "next/link";
import { HandleForm } from "@/components/account/handle-form";
import { type ApiError, apiAsUser } from "@/lib/account";
import { formatBytes } from "@/lib/gallery";
import { ago, type MyLinks } from "@/lib/links";
import { removeLink, setVisibility } from "./actions";

export const metadata: Metadata = { title: "Links" };

export default async function LinksPage() {
  const res = await apiAsUser<MyLinks>("/v1/links").catch((e: unknown) => e as ApiError);

  return (
    <div className="grid gap-14 lg:grid-cols-[22rem_1fr] lg:gap-16">
      <section aria-labelledby="links-intro">
        <p className="smallcaps">Permanent links</p>
        <h1 id="links-intro" className="display mt-3 text-4xl">
          Links
        </h1>
        <p className="mt-4 text-[0.95rem] leading-relaxed text-ink-2">
          A link is a fixed URL that always shows the latest successful build of a project. Build
          into it from the CLI or a GitHub Action; a failed build keeps the previous PDF online.
        </p>
        <pre className="mt-6 overflow-x-auto bg-code p-4 font-mono text-[0.8rem] leading-relaxed">
          {"latex-api links publish ./thesis \\\n  --slug thesis"}
        </pre>
        <p className="mt-3 text-[0.85rem] text-ink-2">
          Or from GitHub:{" "}
          <Link href="/docs/github-action" className="link">
            the GitHub Action
          </Link>
          .
        </p>
        {res instanceof Error ? null : <HandleForm handle={res.handle} />}
      </section>

      <section aria-labelledby="links-list">
        <div className="flex items-baseline justify-between gap-4 border-b border-rule pb-3">
          <h2 id="links-list" className="heading text-2xl">
            Your links
          </h2>
          {res instanceof Error ? null : (
            <span className="text-[0.85rem] text-ink-3">
              {res.links.length} of {res.limits.links} · {formatBytes(res.usedBytes)} of{" "}
              {formatBytes(res.limits.storageBytes)}
            </span>
          )}
        </div>
        {res instanceof Error ? (
          <p role="alert" className="mt-6 text-[0.95rem] text-ink-2">
            Could not load your links: {res.message}
          </p>
        ) : res.links.length === 0 ? (
          <p className="mt-6 text-[0.95rem] text-ink-2">
            No links yet. Your first build creates one at <code>/d/{res.handle}/&lt;slug&gt;</code>.
          </p>
        ) : (
          <ul className="divide-y divide-rule">
            {res.links.map((l) => (
              <li key={l.slug} className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <Link href={`/d/${l.handle}/${l.slug}`} className="font-medium hover:underline">
                    {l.title}
                  </Link>
                  <p className="mt-0.5 font-mono text-[0.8rem] text-ink-3">
                    /d/{l.handle}/{l.slug}
                  </p>
                  <p className="mt-1 text-[0.85rem] text-ink-2">
                    {l.currentVersion ? `v${l.currentVersion}` : "no build yet"}
                    {l.lastBuild ? (
                      <>
                        {" · last build "}
                        <span className={l.lastBuild.status === "failed" ? "text-accent" : ""}>
                          {l.lastBuild.status}
                        </span>{" "}
                        {ago(l.lastBuild.at)}
                      </>
                    ) : null}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <form action={setVisibility} className="flex items-center gap-2">
                    <input type="hidden" name="slug" value={l.slug} />
                    <label htmlFor={`vis-${l.slug}`} className="sr-only">
                      Visibility of {l.title}
                    </label>
                    <select
                      id={`vis-${l.slug}`}
                      name="visibility"
                      defaultValue={l.visibility}
                      className="border border-rule-strong bg-paper px-2 py-1.5 text-[0.85rem]"
                    >
                      <option value="unlisted">Unlisted</option>
                      <option value="public">Public</option>
                      <option value="private">Private</option>
                    </select>
                    <button type="submit" className="btn btn-secondary px-3 py-1.5 text-[0.85rem]">
                      Save
                    </button>
                  </form>
                  <details>
                    <summary className="btn btn-secondary cursor-pointer list-none px-3 py-1.5 text-[0.85rem] text-accent">
                      Delete…
                    </summary>
                    <form action={removeLink} className="mt-2">
                      <input type="hidden" name="slug" value={l.slug} />
                      <button type="submit" className="btn btn-primary px-3 py-1.5 text-[0.85rem]">
                        Delete permanently
                      </button>
                    </form>
                  </details>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
