-- ─────────────────────────────────────────────────────────────────────────────
-- Artwork provenance: full NFT metadata + chain + measured pixel dimensions.
--
-- Why: every artwork attached to an order is our permanent record of what was
-- printed. Before this, we stored the image bytes but not WHICH chain the token
-- lived on, WHEN metadata was read, the raw metadata payload, or the pixel
-- dimensions used to clear the print-resolution floor.
--
-- All columns are nullable — existing rows (and plain uploads) are unaffected.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.artwork_assets
  add column if not exists nft_chain     text,
  add column if not exists nft_metadata  jsonb,
  add column if not exists nft_lookup_at timestamptz,
  add column if not exists width         integer check (width is null or width > 0),
  add column if not exists height        integer check (height is null or height > 0);

comment on column public.artwork_assets.nft_chain     is 'Chain id the token was read from (ethereum | base | polygon | arbitrum | optimism)';
comment on column public.artwork_assets.nft_metadata  is 'Full raw metadata payload returned by the NFT lookup, as seen at lookup time';
comment on column public.artwork_assets.nft_lookup_at is 'When the metadata was read (ISO 8601 at application level)';
comment on column public.artwork_assets.width         is 'Measured pixel width of the stored image (server-sniffed)';
comment on column public.artwork_assets.height        is 'Measured pixel height of the stored image (server-sniffed)';
