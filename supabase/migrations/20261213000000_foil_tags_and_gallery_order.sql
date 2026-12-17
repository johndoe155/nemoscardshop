-- ─────────────────────────────────────────────────────────────────────────────
-- Editable foil-type tags for the home marquee (admin → Gallery → "Marquee images").
--
-- The marquee shows the 42 launch cards from src/data/gallery.ts, whose foil type (`style`) is
-- baked into the code. This table holds the admin's edits to it, keyed by the launch card id
-- ('001'…'042'):
--
--   no row      → the marquee shows the foil from the launch data, exactly as before;
--   row         → the marquee shows `finish` instead.
--
-- Reverting a card to its launch foil deletes its row. Applying this migration changes nothing on
-- the site by itself. Service-role only (RLS on, no policies) like every other table here.
-- ─────────────────────────────────────────────────────────────────────────────
create table if not exists public.marquee_foil_tags (
  card_id     text primary key check (char_length(card_id) between 1 and 40),
  finish      text not null check (finish in ('base', 'holo', 'sparkle', 'cracked-ice', 'star')),
  updated_at  timestamptz not null default now(),
  updated_by  uuid references public.admins(id) on delete set null
);
drop trigger if exists marquee_foil_tags_set_updated_at on public.marquee_foil_tags;
create trigger marquee_foil_tags_set_updated_at before update on public.marquee_foil_tags
  for each row execute function public.set_updated_at();

alter table public.marquee_foil_tags enable row level security;

-- ─────────────────────────────────────────────────────────────────────────────
-- Gallery ordering clean-up (same release).
--
-- createGalleryItem used to give a new item `(max(sort_order) + 1) * 10`, which grows tenfold per
-- upload (10, 110, 1110, …). Installs that uploaded several items hold values far above the
-- 1,000,000 the admin editor and API accept, so those rows could no longer be edited, and the
-- tenth upload overflowed the integer column. The application now adds a fixed step; this renumbers
-- the existing rows (10, 20, 30, …) in their CURRENT display order, and only when some row is out
-- of range. Relative order, and therefore what the gallery shows, does not change.
-- ─────────────────────────────────────────────────────────────────────────────
do $$
begin
  if exists (select 1 from public.gallery_items where sort_order > 1000000) then
    with ranked as (
      select id, row_number() over (order by sort_order, created_at, id) as rn
      from public.gallery_items
    )
    update public.gallery_items g
       set sort_order = ranked.rn * 10
      from ranked
     where g.id = ranked.id
       and g.sort_order is distinct from ranked.rn * 10;
  end if;
end $$;
