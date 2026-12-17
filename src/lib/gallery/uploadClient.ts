import { backoffMs, isRetryableStatus } from "@/lib/gallery/pool";

/**
 * Browser side of the gallery upload flow (admin only):
 *
 *   1. POST /api/admin/gallery/upload-url   → a signed URL for the public gallery bucket
 *   2. PUT  <signed URL> (multipart)        → the bytes go straight to storage, with progress
 *   3. POST /api/admin/gallery              → registers the item (the server checks the object exists)
 *
 * Steps 1–2 are safe to repeat (every attempt gets a fresh signed URL, and the unused objects are
 * swept by the orphan job). Step 3 is idempotent per storage path on the server, so it can be
 * retried after a dropped response without creating a duplicate tile.
 */

export class UploadError extends Error {
  readonly retryable: boolean;
  readonly status: number | null;
  constructor(message: string, retryable: boolean, status: number | null = null) {
    super(message);
    this.name = "UploadError";
    this.retryable = retryable;
    this.status = status;
  }
}

const cancelled = () => new DOMException("Upload cancelled", "AbortError");
export const isAbort = (err: unknown): boolean => err instanceof DOMException && err.name === "AbortError";

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(cancelled());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Runs `fn`, retrying `UploadError`s that are marked retryable (network drops, 5xx) with backoff. */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, opts: { retries?: number; signal?: AbortSignal } = {}): Promise<T> {
  const retries = opts.retries ?? 2;
  for (let attempt = 0; ; attempt += 1) {
    if (opts.signal?.aborted) throw cancelled();
    try {
      return await fn(attempt);
    } catch (err) {
      if (isAbort(err)) throw err;
      if (attempt >= retries || !(err instanceof UploadError) || !err.retryable) throw err;
      await sleep(backoffMs(attempt), opts.signal);
    }
  }
}

async function readJson(res: Response): Promise<{ error?: { message?: string } } & Record<string, unknown> | null> {
  return (await res.json().catch(() => null)) as ({ error?: { message?: string } } & Record<string, unknown>) | null;
}

async function apiPost(url: string, body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  } catch (err) {
    if (isAbort(err)) throw err;
    throw new UploadError("Couldn’t reach the server. Check your connection.", true);
  }
  const data = await readJson(res);
  if (!res.ok) throw new UploadError(data?.error?.message ?? "The server refused that request.", isRetryableStatus(res.status), res.status);
  return data ?? {};
}

/** PUT with upload progress (`fetch` cannot report it). Resolves when storage accepts the file. */
function putWithProgress(signedUrl: string, file: File, onProgress?: (percent: number) => void, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelled());
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("cacheControl", "3600");
    form.append("", file);

    const onAbort = () => xhr.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const done = () => signal?.removeEventListener("abort", onAbort);

    let last = -1;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !onProgress) return;
      const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
      if (percent !== last) {
        last = percent;
        onProgress(percent);
      }
    };
    xhr.onload = () => {
      done();
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(new UploadError("The upload didn’t land. Try again.", isRetryableStatus(xhr.status), xhr.status));
      }
    };
    xhr.onerror = () => {
      done();
      reject(new UploadError("The upload didn’t land. Check your connection and try again.", true));
    };
    xhr.ontimeout = xhr.onerror;
    xhr.onabort = () => {
      done();
      reject(cancelled());
    };
    xhr.open("PUT", signedUrl);
    xhr.send(form);
  });
}

/** Signs and pushes one file to the public gallery bucket. Returns its storage path. */
export async function uploadToGallery(
  file: File,
  opts: { onProgress?: (percent: number) => void; signal?: AbortSignal; retries?: number } = {},
): Promise<{ path: string }> {
  return withRetry(
    async () => {
      opts.onProgress?.(0);
      const sign = await apiPost("/api/admin/gallery/upload-url", { filename: file.name, contentType: file.type, sizeBytes: file.size }, opts.signal);
      if (typeof sign.signedUrl !== "string" || typeof sign.path !== "string") throw new UploadError("The server didn’t return an upload address.", false);
      await putWithProgress(sign.signedUrl, file, opts.onProgress, opts.signal);
      return { path: sign.path };
    },
    { retries: opts.retries, signal: opts.signal },
  );
}

export interface RegisterBody {
  title: string;
  collection: string;
  finish: string;
  type: "1/1" | "batch";
  mediaKind: "image" | "video";
  storagePath: string;
  posterPath?: string;
  priceLabel?: string;
  year: number;
  published: boolean;
}

/** Registers an uploaded object as a gallery item. Safe to retry (the server returns the existing item). */
export async function registerGalleryItem<T = Record<string, unknown>>(body: RegisterBody, signal?: AbortSignal): Promise<T> {
  const data = await withRetry(() => apiPost("/api/admin/gallery", body, signal), { retries: 2, signal });
  if (!data.item) throw new UploadError("The server didn’t confirm the new item.", false);
  return data.item as T;
}
