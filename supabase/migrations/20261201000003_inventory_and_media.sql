-- ─────────────────────────────────────────────────────────────────────────────
-- Inventory that actually gates checkout, media/webhook support tables, and the
-- retention + cleanup bookkeeping the scheduled jobs need.
--
-- Why this migration exists
--   • `inventory_items.reserved` / `waitlist_open` / `waitlist_count` were dead columns: nothing
--     public read the table, nothing reserved stock at checkout, and no waitlist existed. Now:
--     published items are readable through /api/inventory, checkout reserves quantity against a
--     `pending` order for 30 minutes, and a waitlist row can be captured when stock hits zero.
--   • Shippo webhooks carried the shared secret in the query string (proxy logs, referrers,
--     browser history). Replaced by an HMAC signature over the raw body — the secret never travels
--     in a URL. This table stores the event ids we have already processed so a replay is a no-op.
--   • Artwork purge / orphaned-upload purge need a retryable queue: storage objects are deleted
--     one at a time and failures must not silently strand customer data.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Inventory ────────────────────────────────────────────────────────────────
alter table public.inventory_items
  add column if not exists slug                text,
  add column if not exists description         text,
  add column if not exists image_path          text,
  add column if not exists low_stock_threshold integer not null default 0 check (low_stock_threshold >= 0);

-- Backfill slugs for existing rows (sku is already upper-case + unique).
update public.inventory_items set slug = lower(replace(sku, ' ', '-')) where slug is null;
alter table public.inventory_items alter column slug set not null;
create unique index if not exists inventory_items_slug_idx on public.inventory_items (slug);
create index if not exists inventory_items_published_idx on public.inventory_items (published, created_at desc);

-- Waitlist: one row per (item, email). Nobody is emailed until stock returns.
create table if not exists public.inventory_waitlist (
  id           uuid primary key default gen_random_uuid(),
  item_id      uuid not null references public.inventory_items(id) on delete cascade,
  email        text not null check (email = lower(email)),
  notified_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (item_id, email)
);
create index if not exists inventory_waitlist_item_idx on public.inventory_waitlist (item_id, created_at);
alter table public.inventory_waitlist enable row level security;

-- Reservation ledger: what a checkout is holding, and until when.
create table if not exists public.inventory_reservations (
  id          uuid primary key default gen_random_uuid(),
  order_id    uuid references public.orders(id) on delete cascade,
  item_id     uuid not null references public.inventory_items(id) on delete cascade,
  quantity    integer not null check (quantity > 0),
  expires_at  timestamptz not null,
  released_at timestamptz,
  created_at  timestamptz not null default now(),
  unique (order_id, item_id)
);
create index if not exists inventory_reservations_open_idx
  on public.inventory_reservations (expires_at) where released_at is null;
alter table public.inventory_reservations enable row level security;

-- Reserving stock is a conditional UPDATE, so two concurrent checkouts can never oversell.
create or replace function public.reserve_inventory_item(p_item_id uuid, p_quantity integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_updated integer;
begin
  if p_quantity is null or p_quantity <= 0 then
    return false;
  end if;
  update public.inventory_items
     set reserved = reserved + p_quantity
   where id = p_item_id
     and published
     and stock - reserved >= p_quantity;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end $$;

revoke all on function public.reserve_inventory_item(uuid, integer) from public;
revoke all on function public.reserve_inventory_item(uuid, integer) from anon, authenticated;
grant execute on function public.reserve_inventory_item(uuid, integer) to service_role;

-- Committing a paid order turns its reservations into stock movements.
create or replace function public.commit_order_inventory(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare r record;
begin
  for r in
    select * from public.inventory_reservations
     where order_id = p_order_id and released_at is null
     for update
  loop
    update public.inventory_items
       set stock    = greatest(0, stock - r.quantity),
           reserved = greatest(0, reserved - r.quantity)
     where id = r.item_id;
    update public.inventory_reservations set released_at = now() where id = r.id;
  end loop;
end $$;

revoke all on function public.commit_order_inventory(uuid) from public;
revoke all on function public.commit_order_inventory(uuid) from anon, authenticated;
grant execute on function public.commit_order_inventory(uuid) to service_role;

-- Releasing (cancelled order, expired hold) puts the units back on the shelf.
create or replace function public.release_order_inventory(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare r record;
begin
  for r in
    select * from public.inventory_reservations
     where order_id = p_order_id and released_at is null
     for update
  loop
    update public.inventory_items
       set reserved = greatest(0, reserved - r.quantity)
     where id = r.item_id;
    update public.inventory_reservations set released_at = now() where id = r.id;
  end loop;
end $$;

revoke all on function public.release_order_inventory(uuid) from public;
revoke all on function public.release_order_inventory(uuid) from anon, authenticated;
grant execute on function public.release_order_inventory(uuid) to service_role;

-- Any change to availability recalculates the denormalised counters the admin shows.
create or replace function public.sync_inventory_waitlist_count()
returns trigger language plpgsql as $$
begin
  new.waitlist_count = (
    select count(*) from public.inventory_waitlist w
     where w.item_id = new.id and w.notified_at is null
  );
  return new;
end $$;
drop trigger if exists inventory_items_sync_waitlist on public.inventory_items;
create trigger inventory_items_sync_waitlist
  before update on public.inventory_items
  for each row execute function public.sync_inventory_waitlist_count();

create or replace function public.refresh_waitlist_count()
returns trigger language plpgsql as $$
begin
  update public.inventory_items
     set waitlist_count = (
       select count(*) from public.inventory_waitlist w
        where w.item_id = coalesce(new.item_id, old.item_id) and w.notified_at is null
     )
   where id = coalesce(new.item_id, old.item_id);
  return null;
end $$;
drop trigger if exists inventory_waitlist_refresh_count on public.inventory_waitlist;
create trigger inventory_waitlist_refresh_count
  after insert or update or delete on public.inventory_waitlist
  for each row execute function public.refresh_waitlist_count();

-- ── Shippo webhook replay protection ────────────────────────────────────────
create table if not exists public.shippo_webhook_events (
  id          text primary key,
  event       text not null,
  received_at timestamptz not null default now()
);
create index if not exists shippo_webhook_events_received_idx on public.shippo_webhook_events (received_at desc);
alter table public.shippo_webhook_events enable row level security;

-- ── Storage deletion queue (artwork purge, orphaned uploads, media deletes) ──
create table if not exists public.storage_deletions (
  id           uuid primary key default gen_random_uuid(),
  bucket       text not null,
  path         text not null,
  reason       text not null,
  order_id     uuid references public.orders(id) on delete set null,
  attempts     integer not null default 0 check (attempts >= 0),
  last_error   text,
  next_attempt_at timestamptz not null default now(),
  deleted_at   timestamptz,
  created_at   timestamptz not null default now(),
  unique (bucket, path)
);
create index if not exists storage_deletions_pending_idx
  on public.storage_deletions (next_attempt_at) where deleted_at is null;
alter table public.storage_deletions enable row level security;

comment on table public.storage_deletions is
  'Retryable queue for storage object deletion. Rows stay until the object is actually gone, so a failed delete is retried by the cron job instead of being lost.';
