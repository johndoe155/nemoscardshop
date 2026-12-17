-- ─────────────────────────────────────────────────────────────────────────────
-- Site content management (admin → "Site Content" at /admin/content)
--
--   site_claims             editable numeric/factual claims rendered on the public site
--                           (seeded with the CURRENT live values — editing changes the site,
--                           applying this migration does not).
--   site_media_overrides    per-slot image replacements. Empty table = the site renders
--                           exactly the images it always has. A row means "serve this URL
--                           instead of the baked-in default for that slot".
--
-- Both tables are service-role only (RLS on, no policies) like every other table here.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Claims ───────────────────────────────────────────────────────────────────
create table if not exists public.site_claims (
  key         text primary key,
  value       text not null check (char_length(value) between 1 and 60),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.admins(id) on delete set null
);
drop trigger if exists site_claims_set_updated_at on public.site_claims;
create trigger site_claims_set_updated_at before update on public.site_claims
  for each row execute function public.set_updated_at();

-- Seed with TODAY'S live copy so applying the migration changes nothing.
insert into public.site_claims (key, value) values
  ('slabs_forged', '2,847'),
  ('communities',  '12'),
  ('avg_rating',   '4.9/5')
on conflict (key) do nothing;

alter table public.site_claims enable row level security;

-- ── Media overrides ──────────────────────────────────────────────────────────
create table if not exists public.site_media_overrides (
  -- Registry key from src/lib/site/media.ts (e.g. 'founder-portrait')
  key            text primary key check (char_length(key) between 1 and 120),
  -- Effective URL to serve instead of the default (Supabase Storage public URL for uploads)
  url            text not null check (char_length(url) between 1 and 2000),
  storage_bucket text,
  storage_path   text,
  alt            text,
  updated_at     timestamptz not null default now(),
  updated_by     uuid references public.admins(id) on delete set null,
  -- Uploaded objects must live in our own bucket; external URLs are allowed only when
  -- explicitly wired by a super-admin migration, not through the UI.
  check (storage_path is null or storage_bucket is not null)
);
drop trigger if exists site_media_overrides_set_updated_at on public.site_media_overrides;
create trigger site_media_overrides_set_updated_at before update on public.site_media_overrides
  for each row execute function public.set_updated_at();

alter table public.site_media_overrides enable row level security;
