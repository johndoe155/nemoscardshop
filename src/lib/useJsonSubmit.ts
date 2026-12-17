"use client";

import { useCallback, useRef, useState } from "react";
import type { ZodType } from "zod";
import { fieldErrors } from "@/lib/validators";

export type SubmitStatus = "idle" | "submitting" | "success" | "error";

export interface SubmitState<T = unknown> {
  status: SubmitStatus;
  message: string | null;
  fields: Record<string, string> | null;
  data: T | null;
}

export interface SubmitResult<T = unknown> {
  ok: boolean;
  data: T | null;
  message: string | null;
  fields: Record<string, string> | null;
  /** True when a second submit arrived while one was in flight (double-click protection). */
  duplicate?: boolean;
}

/**
 * JSON form submit with: in-flight lock (double-click safe), uniform error parsing
 * ({ error: { message, fields } } from the API), network-failure handling and status for the UI.
 */
export function useJsonSubmit<TData = unknown>(url: string, method: "POST" | "PATCH" | "DELETE" = "POST") {
  const [state, setState] = useState<SubmitState<TData>>({ status: "idle", message: null, fields: null, data: null });
  const inFlight = useRef(false);

  const submit = useCallback(
    async (body: unknown): Promise<SubmitResult<TData>> => {
      if (inFlight.current) return { ok: false, data: null, message: null, fields: null, duplicate: true };
      inFlight.current = true;
      setState({ status: "submitting", message: null, fields: null, data: null });
      try {
        const res = await fetch(url, {
          method,
          headers: body === undefined ? undefined : { "content-type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = (await res.json().catch(() => null)) as (TData & { error?: { message?: string; fields?: Record<string, string> | null; details?: Record<string, string> | null } }) | null;
        if (!res.ok) {
          const message = data?.error?.message ?? `Request failed (${res.status})`;
          const fields = data?.error?.fields ?? data?.error?.details ?? null;
          setState({ status: "error", message, fields, data: null });
          return { ok: false, data: null, message, fields };
        }
        setState({ status: "success", message: null, fields: null, data: data ?? null });
        return { ok: true, data: data ?? null, message: null, fields: null };
      } catch {
        const message = "Network error. Check your connection and try again.";
        setState({ status: "error", message, fields: null, data: null });
        return { ok: false, data: null, message, fields: null };
      } finally {
        inFlight.current = false;
      }
    },
    [url, method]
  );

  const reset = useCallback(() => setState({ status: "idle", message: null, fields: null, data: null }), []);

  return { state, submit, reset };
}

/** Client-side pre-validation with a shared zod schema; returns a field→message map or null. */
export function clientValidate(schema: ZodType, value: unknown): Record<string, string> | null {
  const result = schema.safeParse(value);
  return result.success ? null : fieldErrors(result.error);
}

/** Merge server field errors over client ones (server wins where it speaks). */
export function mergeErrors(client: Record<string, string> | null, server: Record<string, string> | null): Record<string, string> {
  return { ...(client ?? {}), ...(server ?? {}) };
}
