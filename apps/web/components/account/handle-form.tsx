"use client";

import { useActionState } from "react";
import { changeHandle, type HandleState } from "@/app/dashboard/links/actions";

const initial: HandleState = { status: "idle" };

export function HandleForm({ handle }: { handle: string }) {
  const [state, action, pending] = useActionState(changeHandle, initial);
  return (
    <form action={action} className="mt-6 space-y-3">
      <label htmlFor="handle" className="block text-[0.9rem] font-medium">
        Handle
      </label>
      <div className="flex gap-2">
        <input
          id="handle"
          name="handle"
          defaultValue={state.status === "saved" ? state.handle : handle}
          required
          minLength={3}
          maxLength={30}
          pattern="[a-z0-9][a-z0-9\-]{1,28}[a-z0-9]"
          autoComplete="off"
          className="w-full border border-rule-strong bg-paper px-3 py-2.5 font-mono text-[0.95rem] focus-visible:border-accent"
        />
        <button
          type="submit"
          className="btn btn-secondary"
          disabled={pending}
          aria-disabled={pending}
        >
          {pending ? "Saving…" : "Save"}
        </button>
      </div>
      <p className="text-[0.82rem] text-ink-3">
        Changing it breaks every link that uses the old one.
      </p>
      <p aria-live="polite" className="min-h-[1.25rem] text-[0.88rem] text-accent">
        {state.status === "error" ? state.message : state.status === "saved" ? "Saved." : ""}
      </p>
    </form>
  );
}
