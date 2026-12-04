"use server";

import { revalidatePath } from "next/cache";
import { ApiError, apiAsUser } from "@/lib/account";

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const VISIBILITIES = new Set(["public", "unlisted", "private"]);

export async function setVisibility(form: FormData): Promise<void> {
  const slug = String(form.get("slug") ?? "");
  const visibility = String(form.get("visibility") ?? "");
  if (!SLUG.test(slug) || !VISIBILITIES.has(visibility)) return;
  await apiAsUser(`/v1/links/${slug}`, {
    method: "PATCH",
    body: JSON.stringify({ visibility }),
  });
  revalidatePath("/dashboard/links");
}

export async function removeLink(form: FormData): Promise<void> {
  const slug = String(form.get("slug") ?? "");
  if (!SLUG.test(slug)) return;
  await apiAsUser(`/v1/links/${slug}`, { method: "DELETE" });
  revalidatePath("/dashboard/links");
}

export type HandleState =
  | { status: "idle" }
  | { status: "saved"; handle: string }
  | { status: "error"; message: string };

export async function changeHandle(_prev: HandleState, form: FormData): Promise<HandleState> {
  const handle = String(form.get("handle") ?? "")
    .trim()
    .toLowerCase();
  if (!handle) return { status: "error", message: "Type a handle." };
  try {
    const res = await apiAsUser<{ handle: string }>("/v1/me/handle", {
      method: "PUT",
      body: JSON.stringify({ handle }),
    });
    revalidatePath("/dashboard/links");
    return { status: "saved", handle: res.handle };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof ApiError ? error.message : "Could not change the handle.",
    };
  }
}
