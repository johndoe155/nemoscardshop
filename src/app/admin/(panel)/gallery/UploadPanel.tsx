"use client";

import { useEffect, useRef, useState } from "react";
import { FormNotice } from "@/components/forms/Field";
import { Select } from "@/components/picker/Select";
import { Checkbox } from "@/components/picker/Checkbox";
import { YearPicker } from "@/components/picker/YearPicker";
import { FileDrop } from "@/components/picker/FileDrop";
import { useToast } from "@/components/admin/ToastProvider";
import type { GalleryItemRow } from "@/lib/db/gallery";
import {
  ACCEPTED_IMAGES,
  ACCEPTED_MEDIA,
  MAX_BATCH_FILES,
  fileSignature,
  formatBytes,
  isVideoType,
  mediaProblem,
  posterProblem,
  titleFromFilename,
} from "@/lib/gallery/media";
import { PRICE_LABEL_MAX, defaultPriceLabel, normalizePriceInput, priceAfterFoilChange, type FinishId } from "@/lib/gallery/foil";
import { runPool } from "@/lib/gallery/pool";
import { isAbort, registerGalleryItem, uploadToGallery } from "@/lib/gallery/uploadClient";
import { EDITION_OPTIONS, INPUT_CLASS, LABEL_CLASS, YEAR_MAX, YEAR_MIN } from "./GalleryItemEditor";
import { FoilSelect, PriceIndicator } from "./FoilPriceControls";

/** Files in flight at once. Storage handles more, but a few keeps each upload's progress meaningful on a normal connection. */
const CONCURRENCY = 3;
const DEFAULT_FINISH: FinishId = "holo";

type Status = "queued" | "uploading" | "registering" | "done" | "error";

interface Entry {
  id: string;
  file: File;
  /** Object URL for a still's thumbnail (revoked when the entry goes away). */
  preview: string | null;
  isVideo: boolean;
  poster: File | null;
  title: string;
  finish: FinishId;
  /** True once the admin picked this file's foil themselves; the batch foil no longer moves it. */
  finishTouched: boolean;
  price: string;
  status: Status;
  progress: number;
  error: string | null;
  /** Kept after a successful upload so a retry only repeats the step that failed. */
  storagePath: string | null;
  posterPath: string | null;
  item: GalleryItemRow | null;
}

let entrySeq = 0;

function makeEntry(file: File, finish: FinishId): Entry {
  const isVideo = isVideoType(file.type);
  entrySeq += 1;
  return {
    id: `up-${entrySeq}`,
    file,
    preview: isVideo ? null : URL.createObjectURL(file),
    isVideo,
    poster: null,
    title: titleFromFilename(file.name),
    finish,
    finishTouched: false,
    price: defaultPriceLabel(finish),
    status: "queued",
    progress: 0,
    error: null,
    storagePath: null,
    posterPath: null,
    item: null,
  };
}

/** The new foil for an entry, with its price following under the same rule as everywhere else. */
function withFoil(entry: Entry, next: FinishId): Entry {
  const decision = priceAfterFoilChange(entry.finish, next, entry.price, "sync");
  return { ...entry, finish: next, price: decision.changed ? decision.price ?? "" : entry.price };
}

const isEditable = (e: Entry) => e.status === "queued" || e.status === "error";

/** What is wrong with an entry that would stop it uploading, or `null`. */
function entryProblem(e: Entry): string | null {
  if (e.title.trim().length < 2) return "Give it a title of at least 2 characters.";
  const price = normalizePriceInput(e.price);
  if (price && price.length > PRICE_LABEL_MAX) return `The price tag can be at most ${PRICE_LABEL_MAX} characters.`;
  if (e.isVideo && !e.poster && !e.posterPath) return "A video needs a poster still (shown before it plays).";
  return null;
}

/**
 * Batch uploader for the gallery.
 *
 *   • Drop or pick many files at once; each is checked (type, size, duplicates) as it is added and
 *     the ones that cannot be uploaded are listed with the reason instead of failing later.
 *   • Every queued file gets a title, a foil type and a price tag BEFORE it is sent, so nothing goes
 *     live untagged or unpriced. The batch foil is the default; a file can override it, and its
 *     price follows the foil unless the admin typed a custom one.
 *   • Files upload three at a time with a progress bar each. Items are registered one after another
 *     in queue order, so they land in the showcase in the order they were listed.
 *   • A failure only affects its own row: the file is kept, the reason is shown, and "Retry" repeats
 *     just the step that failed (an uploaded file is not uploaded twice).
 */
export function UploadPanel({
  onCreated,
  onBatchFinished,
}: {
  /** Called as soon as each item is live in the database, so the list updates while the rest upload. */
  onCreated: (item: GalleryItemRow) => void;
  /** Called once when a run ends having created at least one item (refresh server-rendered data). */
  onBatchFinished: () => void;
}) {
  const toast = useToast();

  // Batch defaults
  const [batchFinish, setBatchFinish] = useState<FinishId>(DEFAULT_FINISH);
  const [collection, setCollection] = useState("");
  const [edition, setEdition] = useState<"1/1" | "batch">("1/1");
  const [year, setYear] = useState(() => String(new Date().getFullYear()));
  const [publish, setPublish] = useState(true);

  const [entries, setEntries] = useState<Entry[]>([]);
  const [rejected, setRejected] = useState<Array<{ name: string; reason: string }>>([]);
  const [running, setRunning] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  /** Serialises "register" calls so items are created in queue order and sort positions never collide. */
  const registerChain = useRef<Promise<void>>(Promise.resolve());
  /** Every object URL handed out, so unmounting can revoke them all. */
  const previews = useRef(new Set<string>());

  useEffect(() => {
    const urls = previews.current;
    const box = abortRef;
    return () => {
      box.current?.abort();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  // A reload or tab close mid-upload would silently drop the queue.
  useEffect(() => {
    if (!running) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const patchEntry = (id: string, patch: Partial<Entry>) => setEntries((list) => list.map((e) => (e.id === id ? { ...e, ...patch } : e)));

  /* ───────────── adding files ───────────── */

  const addFiles = (files: File[]) => {
    if (running) return;
    const known = new Set(entries.map((e) => fileSignature(e.file)));
    const skipped: Array<{ name: string; reason: string }> = [];
    const fresh: Entry[] = [];
    let room = MAX_BATCH_FILES - entries.length;
    for (const file of files) {
      const signature = fileSignature(file);
      const problem = known.has(signature) ? "Already in the queue." : mediaProblem(file);
      if (problem) {
        skipped.push({ name: file.name, reason: problem });
        continue;
      }
      if (room <= 0) {
        skipped.push({ name: file.name, reason: `The queue holds ${MAX_BATCH_FILES} files at a time. Upload these first, then add the rest.` });
        continue;
      }
      known.add(signature);
      room -= 1;
      const entry = makeEntry(file, batchFinish);
      if (entry.preview) previews.current.add(entry.preview);
      fresh.push(entry);
    }
    if (fresh.length > 0) setEntries((list) => [...list, ...fresh]);
    setRejected(skipped);
    if (skipped.length > 0) {
      toast.show({
        tone: fresh.length > 0 ? "info" : "error",
        title: fresh.length > 0 ? `Added ${fresh.length}, skipped ${skipped.length}` : `Nothing added: ${skipped.length} skipped`,
        body: "See the list under the drop zone for why.",
      });
    }
  };

  const removeEntry = (id: string) => {
    setEntries((list) => {
      const gone = list.find((e) => e.id === id);
      if (gone?.preview) {
        URL.revokeObjectURL(gone.preview);
        previews.current.delete(gone.preview);
      }
      return list.filter((e) => e.id !== id);
    });
  };

  const clearFinished = () => {
    setEntries((list) => {
      for (const e of list) {
        if (e.status === "done" && e.preview) {
          URL.revokeObjectURL(e.preview);
          previews.current.delete(e.preview);
        }
      }
      return list.filter((e) => e.status !== "done");
    });
  };

  /* ───────────── editing queued files ───────────── */

  const changeBatchFoil = (next: FinishId) => {
    setBatchFinish(next);
    // Files that follow the batch foil move with it (and their default price with them).
    setEntries((list) => list.map((e) => (e.finishTouched || !isEditable(e) ? e : withFoil(e, next))));
  };

  const changeEntryFoil = (id: string, next: FinishId) =>
    setEntries((list) => list.map((e) => (e.id === id ? { ...withFoil(e, next), finishTouched: true } : e)));

  const attachPoster = (id: string, file: File) => {
    const problem = posterProblem(file);
    if (problem) {
      toast.show({ tone: "error", title: "That poster won’t work", body: problem });
      return;
    }
    patchEntry(id, { poster: file, error: null });
  };

  /* ───────────── uploading ───────────── */

  const enqueueRegister = <T,>(fn: () => Promise<T>): Promise<T> => {
    const run = registerChain.current.then(fn);
    registerChain.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  /** Uploads and registers one entry. Resolves `true` (live), `false` (failed) or `null` (cancelled). */
  const processEntry = async (
    entry: Entry,
    settings: { collection: string; type: "1/1" | "batch"; year: number; published: boolean },
    signal: AbortSignal,
  ): Promise<boolean | null> => {
    try {
      patchEntry(entry.id, { status: "uploading", progress: 0, error: null });

      let storagePath = entry.storagePath;
      let posterPath = entry.posterPath;
      const needsPoster = entry.isVideo && !posterPath && entry.poster;
      const mediaShare = needsPoster ? 85 : 100;

      if (!storagePath) {
        const uploaded = await uploadToGallery(entry.file, {
          signal,
          onProgress: (percent) => patchEntry(entry.id, { progress: Math.round((percent * mediaShare) / 100) }),
        });
        storagePath = uploaded.path;
        patchEntry(entry.id, { storagePath });
      }
      if (needsPoster && entry.poster) {
        const uploaded = await uploadToGallery(entry.poster, {
          signal,
          onProgress: (percent) => patchEntry(entry.id, { progress: 85 + Math.round(percent * 0.15) }),
        });
        posterPath = uploaded.path;
        patchEntry(entry.id, { posterPath });
      }

      patchEntry(entry.id, { status: "registering", progress: 100 });
      const price = normalizePriceInput(entry.price);
      const item = await enqueueRegister(() =>
        registerGalleryItem<GalleryItemRow>(
          {
            title: entry.title.trim(),
            collection: settings.collection,
            finish: entry.finish,
            type: settings.type,
            mediaKind: entry.isVideo ? "video" : "image",
            storagePath: storagePath as string,
            ...(posterPath ? { posterPath } : {}),
            ...(price ? { priceLabel: price } : {}),
            year: settings.year,
            published: settings.published,
          },
          signal,
        ),
      );
      patchEntry(entry.id, { status: "done", item, error: null });
      onCreated(item);
      return true;
    } catch (err) {
      if (isAbort(err)) {
        // Cancelled by the admin: back to waiting, with whatever already uploaded kept.
        patchEntry(entry.id, { status: "queued", progress: 0 });
        return null;
      }
      patchEntry(entry.id, { status: "error", error: (err as Error).message || "That upload failed." });
      return false;
    }
  };

  const start = async () => {
    if (running) return;
    const yearNum = Number(year);
    if (!Number.isInteger(yearNum) || yearNum < YEAR_MIN || yearNum > YEAR_MAX) {
      toast.show({ tone: "error", title: "Check the year", body: "Year must be a 4-digit year (2015+)." });
      return;
    }

    const todo = entries.filter(isEditable);
    const runnable: Entry[] = [];
    let blocked = 0;
    for (const entry of todo) {
      const problem = entryProblem(entry);
      if (problem) {
        blocked += 1;
        patchEntry(entry.id, { status: "error", error: problem });
      } else {
        runnable.push(entry);
      }
    }
    if (runnable.length === 0) {
      toast.show({ tone: "error", title: "Nothing ready to upload", body: blocked > 0 ? "Fix the highlighted files first." : "Add some files first." });
      return;
    }

    const settings = { collection: collection.trim() || "Nemo Archives", type: edition, year: yearNum, published: publish };
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);

    let live = 0;
    let failed = 0;
    await runPool(
      runnable,
      CONCURRENCY,
      async (entry) => {
        const result = await processEntry(entry, settings, controller.signal);
        if (result === true) live += 1;
        else if (result === false) failed += 1;
      },
      () => controller.signal.aborted,
    );

    const wasCancelled = controller.signal.aborted;
    abortRef.current = null;
    setRunning(false);
    failed += blocked;

    if (wasCancelled) {
      toast.show({ tone: "info", title: "Upload stopped", body: live > 0 ? `${live} already ${publish ? "live" : "saved"}. The rest are still in the queue.` : "Everything is still in the queue." });
    } else if (failed > 0) {
      toast.show({
        tone: "error",
        title: live > 0 ? `${live} of ${live + failed} uploaded` : "Upload failed",
        body: `${failed} ${failed === 1 ? "file needs" : "files need"} attention. The reason is shown on each file; fix it and press Retry.`,
      });
    } else {
      toast.show({
        tone: "success",
        title: `${live} ${live === 1 ? "image" : "images"} uploaded`,
        body: publish ? "Live on the gallery now." : "Saved as drafts. Publish them from the list.",
      });
    }
    if (live > 0) onBatchFinished();
  };

  const cancel = () => abortRef.current?.abort();

  /* ───────────── derived ───────────── */

  const pending = entries.filter(isEditable);
  const failedCount = entries.filter((e) => e.status === "error").length;
  const doneCount = entries.filter((e) => e.status === "done").length;
  const queuedBytes = pending.reduce((sum, e) => sum + e.file.size, 0);
  const active = entries.filter((e) => e.status === "uploading" || e.status === "registering" || e.status === "done");
  const overall = entries.length === 0 ? 0 : Math.round(entries.reduce((sum, e) => sum + (e.status === "done" ? 100 : e.status === "queued" || e.status === "error" ? 0 : e.progress), 0) / Math.max(1, active.length + pending.length));

  const startLabel = running
    ? "Uploading…"
    : failedCount > 0 && failedCount === pending.length
      ? `Retry ${failedCount} failed`
      : `Upload ${pending.length} ${pending.length === 1 ? "file" : "files"}`;

  return (
    <div className="p-6 bg-[#0F0F0F] border border-[#1A1A1A] space-y-4 font-mono text-[12px] h-fit">
      <div>
        <h2 className="font-display font-bold text-[18px] uppercase tracking-tight font-sans">Add Slabs to Gallery</h2>
        <p className="mt-1 text-[10px] leading-relaxed text-[#F5F3EF]/40">
          Drop as many photos or clips as you like. Each one gets a foil type and its price tag before it goes live.
        </p>
      </div>

      {/* Batch defaults */}
      <div className="space-y-3 p-3 border border-[#1A1A1A] bg-[#0B0B0B]">
        <div className="text-[9px] uppercase tracking-widest text-[#F5F3EF]/40">Defaults for this batch</div>
        <div>
          <label htmlFor="batch-foil" className={LABEL_CLASS}>Foil type</label>
          <FoilSelect id="batch-foil" value={batchFinish} onChange={changeBatchFoil} disabled={running} />
          <p className="mt-1 text-[9px] leading-snug text-[#F5F3EF]/40">
            Price tags follow the foil ({defaultPriceLabel(batchFinish)} for this one). Change a file&rsquo;s foil or price below to override it.
          </p>
        </div>
        <div>
          <label htmlFor="batch-collection" className={LABEL_CLASS}>Collection</label>
          <input id="batch-collection" value={collection} onChange={(e) => setCollection(e.target.value)} placeholder="Nemo Archives" maxLength={80} disabled={running} className={INPUT_CLASS} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="batch-edition" className={LABEL_CLASS}>Edition type</label>
            <Select id="batch-edition" size="compact" value={edition} onValueChange={(v) => setEdition(v as "1/1" | "batch")} options={EDITION_OPTIONS} panelMinWidth={176} disabled={running} />
          </div>
          <div>
            <label htmlFor="batch-year" className={LABEL_CLASS}>Year</label>
            <YearPicker id="batch-year" size="compact" value={year} onValueChange={setYear} min={YEAR_MIN} max={YEAR_MAX} disabled={running} />
          </div>
        </div>
        <label className="flex items-center gap-2 cursor-pointer text-[11px] text-[#F5F3EF]/70">
          <Checkbox checked={publish} onCheckedChange={setPublish} disabled={running} label="Publish as soon as each file uploads" />
          Publish as soon as each file uploads
        </label>
      </div>

      <FileDrop
        variant="compact"
        multiple
        accept={ACCEPTED_MEDIA}
        onFiles={addFiles}
        disabled={running}
        title="DROP PHOTOS OR CLIPS, OR BROWSE"
        label="Choose photos or videos to upload"
        hint={`PNG, JPG, WEBP, GIF, AVIF up to 10 MB • MP4, WEBM, MOV up to 200 MB • ${MAX_BATCH_FILES} files per batch`}
      />

      {rejected.length > 0 ? (
        <FormNotice tone="error" title={`${rejected.length} ${rejected.length === 1 ? "file was" : "files were"} not added`}>
          <ul className="space-y-1 text-[12px]">
            {rejected.slice(0, 6).map((r, i) => (
              <li key={`${r.name}-${i}`}>
                <span className="text-[#F5F3EF]">{r.name}</span>: {r.reason}
              </li>
            ))}
            {rejected.length > 6 ? <li>…and {rejected.length - 6} more.</li> : null}
          </ul>
          <button type="button" onClick={() => setRejected([])} className="mt-2 text-[10px] uppercase tracking-wider text-[#F5F3EF]/60 hover:text-white">
            Dismiss
          </button>
        </FormNotice>
      ) : null}

      {entries.length > 0 ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] uppercase tracking-wider text-[#F5F3EF]/50">
            <span className="tabular">
              {entries.length} {entries.length === 1 ? "file" : "files"}
              {doneCount > 0 ? ` • ${doneCount} done` : ""}
              {pending.length > 0 ? ` • ${formatBytes(queuedBytes)} to send` : ""}
            </span>
            {doneCount > 0 && !running ? (
              <button type="button" onClick={clearFinished} className="hover:text-white transition-colors">
                Clear finished
              </button>
            ) : null}
          </div>

          {running ? (
            <div role="progressbar" aria-label="Overall upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={overall} className="h-1 bg-[#1A1A1A]">
              <div className="h-full bg-[#FF4D00] transition-[width] duration-300" style={{ width: `${overall}%` }} />
            </div>
          ) : null}

          <ul className="space-y-2 max-h-[560px] overflow-y-auto pr-1" data-lenis-prevent="">
            {entries.map((entry) => {
              const editable = isEditable(entry);
              const problem = entry.status === "error" ? entry.error : null;
              return (
                <li
                  key={entry.id}
                  className={`p-2.5 border bg-[#0B0B0B] space-y-2 ${problem ? "border-[#FF4D00]/50" : entry.status === "done" ? "border-[#00E5FF]/25" : "border-[#1A1A1A]"}`}
                >
                  <div className="flex items-start gap-2.5">
                    <div className="w-12 h-12 shrink-0 bg-[#080808] border border-[#1A1A1A] flex items-center justify-center overflow-hidden">
                      {entry.preview ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={entry.preview} alt="" className="max-w-full max-h-full object-contain" />
                      ) : (
                        <span className="text-[8px] uppercase tracking-widest text-[#F5F3EF]/40">Video</span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] text-[#F5F3EF]/70" title={entry.file.name}>{entry.file.name}</div>
                      <div className="tabular text-[9px] uppercase tracking-wider text-[#F5F3EF]/35">{formatBytes(entry.file.size)}</div>
                    </div>
                    <div className="shrink-0 text-right text-[9px] uppercase tracking-wider">
                      {entry.status === "queued" ? <span className="text-[#F5F3EF]/40">Ready</span> : null}
                      {entry.status === "uploading" ? <span className="text-[#FF4D00] tabular">{entry.progress}%</span> : null}
                      {entry.status === "registering" ? <span className="text-[#FF4D00]">Saving…</span> : null}
                      {entry.status === "done" ? <span className="text-[#00E5FF]">{entry.item?.published ? "✓ Live" : "✓ Draft"}</span> : null}
                      {entry.status === "error" ? <span className="text-[#FF4D00]">Failed</span> : null}
                    </div>
                    {editable ? (
                      <button
                        type="button"
                        onClick={() => removeEntry(entry.id)}
                        disabled={running}
                        aria-label={`Remove ${entry.file.name} from the queue`}
                        className="h-6 w-6 shrink-0 text-[#F5F3EF]/40 hover:text-white disabled:opacity-30 transition-colors"
                      >
                        <span aria-hidden="true">×</span>
                      </button>
                    ) : null}
                  </div>

                  {entry.status === "uploading" || entry.status === "registering" ? (
                    <div role="progressbar" aria-label={`Uploading ${entry.file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={entry.progress} className="h-0.5 bg-[#1A1A1A]">
                      <div className="h-full bg-[#FF4D00] transition-[width] duration-200" style={{ width: `${entry.progress}%` }} />
                    </div>
                  ) : null}

                  {problem ? <p role="alert" className="text-[10px] leading-snug text-[#FF4D00]">{problem}</p> : null}

                  {entry.status !== "done" ? (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="col-span-2">
                        <label htmlFor={`${entry.id}-title`} className="sr-only">Title for {entry.file.name}</label>
                        <input
                          id={`${entry.id}-title`}
                          value={entry.title}
                          onChange={(e) => patchEntry(entry.id, { title: e.target.value })}
                          maxLength={120}
                          disabled={!editable}
                          placeholder="Title"
                          className={`${INPUT_CLASS} h-9`}
                        />
                      </div>
                      <div>
                        <label htmlFor={`${entry.id}-foil`} className="sr-only">Foil type for {entry.file.name}</label>
                        <FoilSelect id={`${entry.id}-foil`} value={entry.finish} onChange={(next) => changeEntryFoil(entry.id, next)} disabled={!editable} panelMinWidth={176} />
                      </div>
                      <div>
                        <label htmlFor={`${entry.id}-price`} className="sr-only">Price tag for {entry.file.name}</label>
                        <input
                          id={`${entry.id}-price`}
                          value={entry.price}
                          onChange={(e) => patchEntry(entry.id, { price: e.target.value })}
                          maxLength={PRICE_LABEL_MAX}
                          disabled={!editable}
                          placeholder={defaultPriceLabel(entry.finish)}
                          aria-describedby={`${entry.id}-price-note`}
                          className={`${INPUT_CLASS} h-10 tabular`}
                        />
                      </div>
                      <div id={`${entry.id}-price-note`} className="col-span-2 -mt-1">
                        <PriceIndicator
                          finish={entry.finish}
                          price={entry.price}
                          onUseDefault={editable ? () => patchEntry(entry.id, { price: defaultPriceLabel(entry.finish) }) : undefined}
                        />
                      </div>
                      {entry.isVideo && editable ? (
                        <div className="col-span-2 flex flex-wrap items-center gap-2 text-[10px]">
                          <span className={entry.poster || entry.posterPath ? "text-[#00E5FF]/80" : "text-[#FF4D00]"}>
                            {entry.poster ? `Poster: ${entry.poster.name}` : entry.posterPath ? "Poster uploaded" : "Poster still required"}
                          </span>
                          {!entry.posterPath ? (
                            <label className="cursor-pointer px-2 py-1 border border-[#2A2A2A] bg-[#141414] uppercase tracking-wider text-[#F5F3EF]/75 hover:text-white hover:border-[#FF4D00]/50 transition-colors focus-within:border-[#FF4D00]/50">
                              {entry.poster ? "Replace poster" : "Add poster"}
                              <input
                                type="file"
                                accept={ACCEPTED_IMAGES.join(",")}
                                className="sr-only"
                                onChange={(e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = "";
                                  if (file) attachPoster(entry.id, file);
                                }}
                              />
                            </label>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-[10px] text-[#F5F3EF]/45 truncate">
                      {entry.item?.title}
                      {entry.item ? ` • ${entry.item.finish}${entry.item.price_label ? ` • ${entry.item.price_label}` : ""}` : ""}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>

          <div className="flex items-center gap-2">
            {running ? (
              <>
                <button type="button" disabled className="flex-1 h-11 bg-[#FF4D00]/60 text-white font-bold uppercase tracking-wider text-[11px]">
                  {startLabel} {overall}%
                </button>
                <button type="button" onClick={cancel} className="h-11 px-4 border border-[#2A2A2A] text-[10px] uppercase tracking-widest text-[#F5F3EF]/70 hover:text-white transition-colors">
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={start}
                disabled={pending.length === 0}
                className="w-full h-11 bg-[#FF4D00] text-white font-bold uppercase tracking-wider text-[11px] hover:bg-[#FF4D00]/80 transition-colors disabled:opacity-40"
              >
                {startLabel}
              </button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
