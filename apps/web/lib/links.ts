import "server-only";
import { sessionToken } from "./gallery";
import { serverApiBase } from "./shared";

export type LinkVisibility = "public" | "unlisted" | "private";

export interface LinkSource {
  repo?: string;
  commit?: string;
  ref?: string;
  url?: string;
}

export interface LinkSummary {
  handle: string;
  slug: string;
  title: string;
  visibility: LinkVisibility;
  currentVersion: number | null;
  pages?: number;
  lastBuild?: {
    status: "succeeded" | "failed";
    at: string;
    version?: number;
    reason?: string;
    message?: string;
    errors?: number;
    source?: LinkSource;
    jobId?: string;
    logUrl?: string;
  };
  createdAt: string;
  updatedAt: string;
  links: { web: string; pdf: string; thumbnail: string; self: string };
}

export interface LinkVersionInfo {
  version: number;
  pages?: number;
  pdfBytes: number;
  engine: string;
  entrypoint: string;
  fileCount: number;
  sourceBytes: number;
  source?: LinkSource;
  createdAt: string;
  links: { pdf: string; thumbnail?: string };
}

export interface LinkDetail extends LinkSummary {
  canEdit: boolean;
  versions: LinkVersionInfo[];
}

export interface MyLinks {
  handle: string;
  usedBytes: number;
  limits: { links: number; versionsKept: number; storageBytes: number };
  links: LinkSummary[];
}

const SEGMENT = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;

async function get<T>(path: string): Promise<{ data?: T; status: number }> {
  const token = await sessionToken();
  try {
    const res = await fetch(`${serverApiBase()}${path}`, {
      cache: "no-store",
      headers: {
        accept: "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return { status: res.status };
    return { data: (await res.json()) as T, status: res.status };
  } catch {
    return { status: 0 };
  }
}

export function getLink(handle: string, slug: string) {
  const h = handle.toLowerCase();
  if (!SEGMENT.test(h) || !SEGMENT.test(slug))
    return Promise.resolve({ status: 404 } as { data?: undefined; status: number });
  return get<{ link: LinkDetail }>(`/v1/d/${h}/${slug}`);
}

export function getProfile(handle: string) {
  const h = handle.toLowerCase();
  if (!SEGMENT.test(h))
    return Promise.resolve({ status: 404 } as { data?: undefined; status: number });
  return get<{ handle: string; links: LinkSummary[] }>(`/v1/d/${h}`);
}

/** "3 hours ago", "yesterday", or a date. */
export function ago(iso: string): string {
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString("en", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function shortCommit(commit: string | undefined): string | undefined {
  if (!commit) return undefined;
  const [sha, ...rest] = commit.split(" ");
  return [sha?.slice(0, 7), ...rest].join(" ");
}
