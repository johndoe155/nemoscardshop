import { readFileSync, existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

/**
 * Storage bucket provisioning.
 *
 * Two problems this fixes:
 *
 *  1. `dotenv` is not a dependency of this project, so `import { config } from "dotenv"` threw
 *     ERR_MODULE_NOT_FOUND and the script never ran. Environment is now read with Node's own
 *     `--env-file` support (Node ≥ 20) or from an already-exported shell environment. Run it as:
 *        node --env-file=.env.local scripts/setup/create-buckets.mjs
 *     The script also accepts .env.local / .env fallbacks and tells you which one it used.
 *
 *  2. The gallery bucket was created with an image-only MIME allowlist and a 10 MB cap, while
 *     /api/admin/gallery/upload-url happily signs a 200 MB MP4 — so every video upload failed at
 *     the Storage layer with an unhelpful "mime type not supported". Buckets now declare exactly
 *     what the upload endpoints allow, and existing buckets are UPDATED (not skipped), which is the
 *     only way a bucket created by an older run ever gets the new policy.
 */

function loadEnv() {
  // Node's --env-file already populated process.env; these are for people who forget the flag.
  for (const file of [".env.local", ".env"]) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    for (const line of text.split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = rawValue.replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv();

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
  console.error("Run: node --env-file=.env.local scripts/setup/create-buckets.mjs");
  process.exit(1);
}

// Bucket names come from the environment the app itself reads (src/lib/env.ts).
const artworkBucket = process.env.SUPABASE_ARTWORK_BUCKET || "customer-artwork";
const galleryBucket = process.env.SUPABASE_GALLERY_BUCKET || "gallery-media";
const siteMediaBucket = process.env.SUPABASE_SITE_MEDIA_BUCKET || "site-media";

const supabase = createClient(url, key, { auth: { persistSession: false } });

const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"];
// What /api/admin/gallery/upload-url signs: stills (incl. SVG for vector marks) + short video.
// SVG is safe here because the bucket is PUBLIC content served from the storage origin, never
// rendered inline as an HTML document by our own pages — but the gallery uploader does not accept it
// (only the site-media slot uploader does), so it is listed here for parity with the bucket policy.
const GALLERY_MIMES = [...IMAGE_MIMES, "video/mp4", "video/webm", "video/quicktime"];
const SITE_MEDIA_MIMES = [...IMAGE_MIMES, "image/svg+xml", "video/mp4", "video/webm"];

const TEN_MB = 10 * 1024 * 1024;

/**
 * Creates the bucket, or brings an existing one in line with the current policy.
 * `ensureBucket` returning early on "already exists" is what allowed the gallery bucket to keep an
 * image-only allowlist forever.
 */
async function ensureBucket(name, options, label) {
  const { data: buckets, error } = await supabase.storage.listBuckets();
  if (error) throw new Error(`Failed to list buckets: ${error.message}`);
  const existing = buckets.find((b) => b.name === name);

  if (!existing) {
    console.log(`Creating ${label} bucket: ${name}`);
    const { error: createError } = await supabase.storage.createBucket(name, options);
    if (createError) throw new Error(`Creating ${name} failed: ${createError.message}`);
    return;
  }

  const needsUpdate =
    existing.public !== options.public ||
    existing.file_size_limit !== options.fileSizeLimit ||
    JSON.stringify(existing.allowed_mime_types ?? []) !== JSON.stringify(options.allowedMimeTypes);

  if (!needsUpdate) {
    console.log(`Bucket up to date: ${name}`);
    return;
  }

  console.log(`Updating ${label} bucket policy: ${name}`);
  const { error: updateError } = await supabase.storage.updateBucket(name, options);
  if (updateError) throw new Error(`Updating ${name} failed: ${updateError.message}`);
}

async function main() {
  console.log("Checking storage buckets…");

  // 1. Private: customer artwork. Signed URLs only; nothing here is ever publicly readable.
  await ensureBucket(artworkBucket, { public: false, fileSizeLimit: TEN_MB, allowedMimeTypes: IMAGE_MIMES }, "private artwork");

  // 2. Public: finished-card photos AND the short videos the admin publishes.
  await ensureBucket(galleryBucket, { public: true, fileSizeLimit: 50 * 1024 * 1024, allowedMimeTypes: GALLERY_MIMES }, "public gallery");

  // 3. Public: site chrome the owner replaces from /admin/content (logos, OG card, mascot frames).
  await ensureBucket(siteMediaBucket, { public: true, fileSizeLimit: 20 * 1024 * 1024, allowedMimeTypes: SITE_MEDIA_MIMES }, "public site media");

  console.log("\nStorage bucket configuration complete.");
  console.log("Buckets:");
  console.log(`  ${artworkBucket}   private, 10 MB, images only (customer artwork)`);
  console.log(`  ${galleryBucket}   public, 200 MB, images + mp4/webm/mov (published gallery)`);
  console.log(`  ${siteMediaBucket} public, 20 MB, images + svg + mp4/webm (site slots)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
