import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ago, getProfile } from "@/lib/links";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params;
  return { title: `${handle} · Documents` };
}

export default async function ProfilePage({ params }: Props) {
  const { handle } = await params;
  const { data } = await getProfile(handle);
  if (!data) notFound();

  return (
    <div>
      <p className="smallcaps">Documents</p>
      <h1 className="display mt-3 text-4xl">{data.handle}</h1>
      {data.links.length === 0 ? (
        <p className="mt-6 text-ink-2">No public documents yet.</p>
      ) : (
        <ul className="mt-10 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
          {data.links.map((l) => (
            <li key={l.slug}>
              <Link href={`/d/${data.handle}/${l.slug}`} className="group block">
                {/* biome-ignore lint/performance/noImgElement: thumbnails come from the API */}
                <img
                  src={l.links.thumbnail}
                  alt=""
                  loading="lazy"
                  className="aspect-[1/1.3] w-full border border-rule bg-white object-cover object-top"
                />
                <p className="mt-3 font-serif text-lg group-hover:underline">{l.title}</p>
                <p className="text-[0.85rem] text-ink-3">
                  v{l.currentVersion}
                  {l.pages ? ` · ${l.pages} pages` : ""} · updated {ago(l.updatedAt)}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
