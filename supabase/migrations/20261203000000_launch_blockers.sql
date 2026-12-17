-- ─────────────────────────────────────────────────────────────────────────────
-- 20261203000000_launch_blockers.sql
--
-- Pre-launch blockers that need schema. Each section is independent; all of them are additive
-- (no column is dropped or retyped), so this is safe to apply to a database that already has
-- the 20261201 migrations.
--
--   1. artwork purge          — `artwork_assets.artwork_purged_at` was selected by the retention
--                               job but never created, so the 90-day purge failed on every run.
--   2. order review hold      — a paid order whose amount does not match the quote (or whose stock
--                               could not be reserved) was only annotated with a note. It now
--                               carries a flag that blocks production until an owner clears it.
--   3. cumulative refunds     — `record_order_refund` ADDED its argument, but every caller passes
--                               the CUMULATIVE amount Stripe reports, so the second partial refund
--                               on an order was counted twice.
--   4. inventory holds        — stock was only reserved once payment had cleared, so two customers
--                               could pay for the same last unit. Holds are now taken at checkout
--                               (keyed by the checkout attempt, with a TTL), attached to the order
--                               when it is created, and a cancellation puts sold units back.
--   5. checkout carts         — the cart (full artwork snapshots) was written into Stripe metadata,
--                               whose values are capped at 500 characters: a two-line cart, or one
--                               long NFT name, made Stripe reject the session and the customer got
--                               a 502. The cart lives here now; Stripe only carries short mirrors.
--   6. admin sessions + TOTP  — admin sessions were stateless JWTs (signing out did not invalidate a
--                               stolen cookie) and a TOTP code could be replayed for its whole
--                               30-second window. Both are now recorded server-side.
--   7. email outbox claims    — `dueEmails()` had no locking, so a webhook and the cron delivered
--                               the same message twice. Rows are claimed with a lease
--                               (`FOR UPDATE SKIP LOCKED`).
--   8. signed uploads         — objects that were uploaded through a signed URL but never registered
--                               were invisible to the orphan sweep and stayed in the bucket forever.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Artwork purge ─────────────────────────────────────────────────────────
alter table public.artwork_assets
  add column if not exists artwork_purged_at timestamptz;

create index if not exists artwork_assets_purge_idx
  on public.artwork_assets (order_id)
  where order_id is not null and artwork_purged_at is null;

comment on column public.artwork_assets.artwork_purged_at is
  'Set when the original object has been queued for deletion (retention or erasure). The row is kept so the order keeps its provenance.';

-- ── 2. Order review hold ─────────────────────────────────────────────────────
alter table public.orders
  add column if not exists review_required boolean not null default false,
  add column if not exists review_reason   text;

create index if not exists orders_review_idx
  on public.orders (created_at desc) where review_required;

comment on column public.orders.review_required is
  'True while a human must look at this order before it is produced (amount mismatch, oversold stock). Blocks in_production / shipped / delivered.';
comment on column public.orders.review_reason is
  'Why the order was flagged, in words an admin can act on.';

-- ── 3. Cumulative refunds ────────────────────────────────────────────────────
-- `p_amount_cents` is the CUMULATIVE amount refunded on the charge, exactly as Stripe reports it
-- (`charge.amount_refunded`) — never a delta. Recording it is therefore idempotent: the manual
-- refund and the `charge.refunded` webhook can both call this for the same money, in any order,
-- and `refunded_cents` ends up equal to Stripe's figure. A value lower than what is already
-- recorded is ignored (it can only come from a stale/out-of-order delivery).
create or replace function public.record_order_refund(p_order_id uuid, p_amount_cents integer)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.orders;
begin
  select * into v_row from public.orders where id = p_order_id;
  if not found then
    return null;
  end if;

  if p_amount_cents is null or p_amount_cents <= 0 then
    return v_row;
  end if;

  update public.orders
     set refunded_cents = greatest(refunded_cents, least(total_cents, p_amount_cents)),
         payment_status = case
           when greatest(refunded_cents, least(total_cents, p_amount_cents)) >= total_cents
             then 'refunded'::public.payment_status
           else 'partially_refunded'::public.payment_status
         end,
         updated_at = now()
   where id = p_order_id
  returning * into v_row;

  return v_row;
end $$;

revoke all on function public.record_order_refund(uuid, integer) from public;
revoke all on function public.record_order_refund(uuid, integer) from anon, authenticated;
grant execute on function public.record_order_refund(uuid, integer) to service_role;

comment on function public.record_order_refund(uuid, integer) is
  'Records the CUMULATIVE refunded amount reported by Stripe (not a delta). Idempotent; never exceeds total_cents.';

-- ── 4. Inventory holds ───────────────────────────────────────────────────────
-- `session_key` is the checkout attempt's idempotency key: the hold exists from the moment the
-- customer presses Pay until the Stripe session expires. `committed_at` marks a hold that has been
-- turned into a stock movement (a paid order), so a later cancellation knows to put the units back
-- on the shelf instead of merely releasing a reservation.
alter table public.inventory_reservations
  add column if not exists session_key  text,
  add column if not exists committed_at timestamptz;

create unique index if not exists inventory_reservations_session_idx
  on public.inventory_reservations (session_key, item_id)
  where session_key is not null and released_at is null;

comment on column public.inventory_reservations.session_key is
  'Checkout attempt that owns this hold before an order exists (NULL once attached to an order).';
comment on column public.inventory_reservations.committed_at is
  'Set when a paid order turned this hold into a stock movement.';

-- Frees checkout holds whose TTL has passed. Called by the reservation path (so `reserved` is
-- honest at the moment of the conditional UPDATE) and by the daily maintenance job.
--
-- Only holds that are NOT yet attached to an order are swept: an order-attached row belongs to a
-- paid order and is settled by commit_order_inventory / release_order_inventory, never by a clock.
-- (A late Stripe webhook must not find that its reservation has already been given back.)
create or replace function public.release_expired_inventory_holds(
  p_item_id uuid default null,
  p_limit   integer default 5000
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_released integer := 0;
begin
  for r in
    select * from public.inventory_reservations
     where released_at is null
       and order_id is null
       and committed_at is null
       and expires_at <= now()
       and (p_item_id is null or item_id = p_item_id)
     order by item_id, expires_at
     limit greatest(1, least(coalesce(p_limit, 5000), 50000))
     for update
  loop
    update public.inventory_items
       set reserved = greatest(0, reserved - r.quantity)
     where id = r.item_id;
    update public.inventory_reservations set released_at = now() where id = r.id;
    v_released := v_released + 1;
  end loop;
  return v_released;
end $$;

revoke all on function public.release_expired_inventory_holds(uuid, integer) from public;
revoke all on function public.release_expired_inventory_holds(uuid, integer) from anon, authenticated;
grant execute on function public.release_expired_inventory_holds(uuid, integer) to service_role;

-- Holds stock for a checkout attempt. Idempotent per (session, item): re-running with the same
-- quantity only extends the TTL, and a changed quantity swaps the hold in one transaction.
-- Returns false when the item is unpublished, gone, or does not have enough available.
create or replace function public.reserve_inventory_for_checkout(
  p_session_key text,
  p_item_id     uuid,
  p_quantity    integer,
  p_ttl_minutes integer default 30
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.inventory_reservations;
  v_updated  integer;
  v_ttl      integer := greatest(1, least(coalesce(p_ttl_minutes, 30), 1440));
begin
  if p_session_key is null or btrim(p_session_key) = '' or p_quantity is null or p_quantity <= 0 then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtext('inv:' || p_session_key || ':' || p_item_id::text));

  -- Anything that timed out on this item goes back on the shelf before we count.
  perform public.release_expired_inventory_holds(p_item_id);

  select * into v_existing
    from public.inventory_reservations
   where session_key = p_session_key
     and item_id = p_item_id
     and released_at is null
   for update;

  if found then
    if v_existing.quantity = p_quantity then
      update public.inventory_reservations
         set expires_at = now() + make_interval(mins => v_ttl)
       where id = v_existing.id;
      return true;
    end if;
    update public.inventory_items
       set reserved = greatest(0, reserved - v_existing.quantity)
     where id = p_item_id;
    update public.inventory_reservations set released_at = now() where id = v_existing.id;
  end if;

  update public.inventory_items
     set reserved = reserved + p_quantity
   where id = p_item_id
     and published
     and stock - reserved >= p_quantity;
  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    return false;
  end if;

  insert into public.inventory_reservations (session_key, item_id, quantity, expires_at)
  values (p_session_key, p_item_id, p_quantity, now() + make_interval(mins => v_ttl));

  return true;
end $$;

revoke all on function public.reserve_inventory_for_checkout(text, uuid, integer, integer) from public;
revoke all on function public.reserve_inventory_for_checkout(text, uuid, integer, integer) from anon, authenticated;
grant execute on function public.reserve_inventory_for_checkout(text, uuid, integer, integer) to service_role;

-- Moves a checkout attempt's holds onto the order that was just created. Returns how many were
-- attached; the caller commits them immediately afterwards.
create or replace function public.attach_inventory_holds_to_order(p_session_key text, p_order_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_attached integer := 0;
  v_taken    boolean;
begin
  if p_session_key is null or p_order_id is null then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtext('inv:' || p_session_key));

  for r in
    select * from public.inventory_reservations
     where session_key = p_session_key
       and released_at is null
       and committed_at is null
     order by item_id, created_at
     for update
  loop
    -- (order_id, item_id) is unique: if this order already has an OPEN row for the item (a retried
    -- payment-time reservation), the session hold is redundant — give its units back.
    select exists (
      select 1 from public.inventory_reservations
       where order_id = p_order_id and item_id = r.item_id and released_at is null
    ) into v_taken;

    if v_taken then
      update public.inventory_items
         set reserved = greatest(0, reserved - r.quantity)
       where id = r.item_id;
      update public.inventory_reservations set released_at = now() where id = r.id;
      continue;
    end if;

    -- A previously released row for the same (order, item) would collide with that constraint.
    -- It only records a hold that no longer exists, so drop it rather than fail the payment.
    delete from public.inventory_reservations
     where order_id = p_order_id and item_id = r.item_id and released_at is not null;

    -- The hold now belongs to a paid order, so its TTL stops meaning anything: give it a long
    -- horizon so nothing that counts "expired open holds" ever treats a paid order's stock as free.
    update public.inventory_reservations
       set order_id    = p_order_id,
           session_key = null,
           expires_at  = now() + interval '10 years'
     where id = r.id;
    v_attached := v_attached + 1;
  end loop;

  return v_attached;
end $$;

revoke all on function public.attach_inventory_holds_to_order(text, uuid) from public;
revoke all on function public.attach_inventory_holds_to_order(text, uuid) from anon, authenticated;
grant execute on function public.attach_inventory_holds_to_order(text, uuid) to service_role;

-- Drops a checkout attempt's holds (expired / abandoned session).
create or replace function public.release_inventory_holds_for_session(p_session_key text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_released integer := 0;
begin
  if p_session_key is null then
    return 0;
  end if;

  for r in
    select * from public.inventory_reservations
     where session_key = p_session_key
       and released_at is null
       and committed_at is null
     order by item_id, created_at
     for update
  loop
    update public.inventory_items
       set reserved = greatest(0, reserved - r.quantity)
     where id = r.item_id;
    update public.inventory_reservations set released_at = now() where id = r.id;
    v_released := v_released + 1;
  end loop;

  return v_released;
end $$;

revoke all on function public.release_inventory_holds_for_session(text) from public;
revoke all on function public.release_inventory_holds_for_session(text) from anon, authenticated;
grant execute on function public.release_inventory_holds_for_session(text) to service_role;

-- Committing a paid order turns its holds into stock movements. The row is marked `committed_at`
-- (NOT released) so a cancellation can tell "sold" from "never taken".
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
     where order_id = p_order_id
       and released_at is null
       and committed_at is null
     order by item_id, created_at
     for update
  loop
    update public.inventory_items
       set stock    = greatest(0, stock - r.quantity),
           reserved = greatest(0, reserved - r.quantity)
     where id = r.item_id;
    update public.inventory_reservations set committed_at = now() where id = r.id;
  end loop;
end $$;

-- Releasing (cancelled order, expired hold) puts the units back on the shelf: an uncommitted hold
-- only frees the reservation, a committed one returns real stock.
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
     order by item_id, created_at
     for update
  loop
    if r.committed_at is null then
      update public.inventory_items
         set reserved = greatest(0, reserved - r.quantity)
       where id = r.item_id;
    else
      update public.inventory_items
         set stock = stock + r.quantity
       where id = r.item_id;
    end if;
    update public.inventory_reservations set released_at = now() where id = r.id;
  end loop;
end $$;

-- ── 5. Checkout carts ────────────────────────────────────────────────────────
-- The authoritative cart for a Stripe Checkout Session. `cart` holds one entry per line with the
-- full artwork snapshot taken at session creation; `inventory` is the list of stock holds.
-- `return_token_hash` is the SHA-256 of the token handed to the buyer's browser as an httpOnly
-- cookie: /api/checkout/status will only disclose the order to a caller that presents it, so a
-- leaked `cs_…` session id (browser history, a forwarded URL, the Stripe dashboard) is no longer
-- enough to read someone's order number, email and tracking token.
create table if not exists public.checkout_carts (
  id                 uuid primary key default gen_random_uuid(),
  attempt_key        text not null,
  fingerprint        text not null,
  stripe_session_id  text,
  return_token_hash  text not null,
  email              text not null,
  country            text not null,
  quoted_total_cents integer not null check (quoted_total_cents >= 0),
  cart               jsonb not null,
  inventory          jsonb not null default '[]'::jsonb,
  policy_version     text not null,
  consent            jsonb not null default '{}'::jsonb,
  expires_at         timestamptz not null,
  completed_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (attempt_key, fingerprint)
);

create unique index if not exists checkout_carts_session_idx
  on public.checkout_carts (stripe_session_id)
  where stripe_session_id is not null;
create index if not exists checkout_carts_expiry_idx
  on public.checkout_carts (expires_at)
  where completed_at is null;
create index if not exists checkout_carts_email_idx on public.checkout_carts (email);

alter table public.checkout_carts enable row level security;

comment on table public.checkout_carts is
  'Server-side cart for a Stripe Checkout Session. Stripe metadata keeps only short mirrors because each value is capped at 500 characters.';

-- ── 6. Admin sessions + TOTP replay ──────────────────────────────────────────
create table if not exists public.admin_sessions (
  jti            uuid primary key,
  admin_id       uuid not null references public.admins(id) on delete cascade,
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz,
  revoked_reason text,
  ip_hash        text,
  user_agent     text
);

create index if not exists admin_sessions_admin_idx
  on public.admin_sessions (admin_id) where revoked_at is null;
create index if not exists admin_sessions_expiry_idx on public.admin_sessions (expires_at);

alter table public.admin_sessions enable row level security;

comment on table public.admin_sessions is
  'Server-side record of every issued admin session (the JWT `jti`). A cookie whose jti is missing, expired or revoked is refused even when its signature is valid.';

-- One row per (admin, TOTP time step) that has been spent. The primary key is the replay guard.
create table if not exists public.admin_totp_used (
  admin_id  uuid not null references public.admins(id) on delete cascade,
  time_step bigint not null,
  used_at   timestamptz not null default now(),
  primary key (admin_id, time_step)
);

create index if not exists admin_totp_used_at_idx on public.admin_totp_used (used_at);
alter table public.admin_totp_used enable row level security;

-- Returns true for exactly one caller per (admin, step): the first time a code is presented.
create or replace function public.claim_admin_totp_step(p_admin_id uuid, p_time_step bigint)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_inserted integer;
begin
  insert into public.admin_totp_used (admin_id, time_step)
  values (p_admin_id, p_time_step)
  on conflict (admin_id, time_step) do nothing;
  get diagnostics v_inserted = row_count;
  return v_inserted = 1;
end $$;

revoke all on function public.claim_admin_totp_step(uuid, bigint) from public;
revoke all on function public.claim_admin_totp_step(uuid, bigint) from anon, authenticated;
grant execute on function public.claim_admin_totp_step(uuid, bigint) to service_role;

-- ── 7. Email outbox claims ───────────────────────────────────────────────────
alter table public.email_outbox
  add column if not exists claim_token      uuid,
  add column if not exists claim_expires_at timestamptz;

create index if not exists email_outbox_due_idx
  on public.email_outbox (next_attempt_at)
  where status = 'pending';

-- Claims up to `p_limit` due messages for one worker. `FOR UPDATE SKIP LOCKED` means two
-- concurrent flushes (a webhook's `after()` and the cron, or two serverless instances) never pick
-- the same row; the lease expires so a worker that dies mid-send does not strand the message.
create or replace function public.claim_due_emails(
  p_limit         integer default 25,
  p_lease_seconds integer default 300
)
returns setof public.email_outbox
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 500));
  v_lease integer := greatest(30, least(coalesce(p_lease_seconds, 300), 3600));
begin
  return query
  update public.email_outbox o
     set claim_token      = gen_random_uuid(),
         claim_expires_at = now() + make_interval(secs => v_lease),
         updated_at       = now()
    from (
      select id
        from public.email_outbox
       where status = 'pending'
         and next_attempt_at <= now()
         and (claim_expires_at is null or claim_expires_at <= now())
       order by next_attempt_at
       limit v_limit
       for update skip locked
    ) due
   where o.id = due.id
  returning o.*;
end $$;

revoke all on function public.claim_due_emails(integer, integer) from public;
revoke all on function public.claim_due_emails(integer, integer) from anon, authenticated;
grant execute on function public.claim_due_emails(integer, integer) to service_role;

-- ── 8. Signed uploads ────────────────────────────────────────────────────────
-- Every signed upload URL we mint is recorded here. An object that was uploaded but never
-- registered (`/api/artwork`, gallery publish, site-media replace) is invisible to the orphan
-- sweep, which only knows about `artwork_assets` rows — so it used to stay in the bucket forever.
create table if not exists public.signed_uploads (
  bucket        text not null,
  path          text not null,
  created_at    timestamptz not null default now(),
  registered_at timestamptz,
  swept_at      timestamptz,
  primary key (bucket, path)
);

create index if not exists signed_uploads_pending_idx
  on public.signed_uploads (created_at)
  where registered_at is null and swept_at is null;

alter table public.signed_uploads enable row level security;

comment on table public.signed_uploads is
  'Signed upload URLs we handed out. Rows with registered_at IS NULL past the orphan TTL are swept by the retention job.';
