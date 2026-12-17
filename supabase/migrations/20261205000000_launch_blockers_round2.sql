-- ─────────────────────────────────────────────────────────────────────────────
-- 20261205000000_launch_blockers_round2.sql
--
-- Second pre-launch pass. Every section is additive or replaces a function body, so it is safe to
-- apply to a database that already has 20261203000000_launch_blockers.sql and
-- 20261204000000_waitlist_restock.sql.
--
--   1. paid-but-flagged orders   — `create_order_from_payment` RAISED when an artwork asset was
--                                  already attached to another order. That rolled the whole order
--                                  back, the webhook answered 500 for ever, and a customer who had
--                                  paid watched "pending" for ever. The order is now created either
--                                  way and put on a review hold for a human.
--   2. atomic artwork claim      — `reserveArtworkForSession` read a row and then updated it without
--                                  requiring `reserved_session_id IS NULL`, so two checkouts could
--                                  both "win", and a reservation only ever ended via the
--                                  `checkout.session.expired` webhook. The claim is now ONE
--                                  conditional UPDATE with a time-based expiry.
--   3. one advisory-lock key     — `reserve_inventory_for_checkout` locked `inv:<session>:<item>`
--                                  while `attach_inventory_holds_to_order` locked `inv:<session>`,
--                                  so the two did not exclude each other. All three hold functions
--                                  now take `inv:<session>`, and the TTL ceiling leaves room for the
--                                  buffer that keeps a hold alive past its Stripe session.
--   4. waitlist opt-out          — `inventory_waitlist.unsubscribed_at` existed but nothing wrote it
--                                  and there was no token to identify the row. Adds the hashed token
--                                  (lookup) and the sealed token (so a later email can rebuild the
--                                  same link instead of rotating it and breaking the older email).
--   5. sealed email secrets      — `email_outbox` stored the live magic-link URL in the message body.
--                                  Bodies now carry a placeholder and the URL is sealed.
--   6. disputes / failed refunds — durable state for `charge.dispute.*`, `refund.failed` and
--                                  `refund.updated`, so a chargeback is visible to the shop and
--                                  blocks production until it is resolved.
--   7. retention indexes         — the 24-month / 7-year purges the privacy policy promises need a
--                                  created_at index to be cheap.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── 1. Paid-but-flagged orders ───────────────────────────────────────────────
-- p_payload shape: see `PaidOrderPayload` in src/lib/db/orders.ts.
-- Returns jsonb { "id": uuid, "created": boolean, "flagged": boolean,
--                 "artwork_conflicts": [{ "asset_id": uuid, "reason": text }] }.
--
-- An artwork asset that already belongs to another order used to abort the whole transaction. The
-- customer has PAID at this point: refusing to record the order loses the money, the stock and the
-- customer in one go, and Stripe's retry loop answered 500 for ever. The order is now written, the
-- affected line keeps the artwork SNAPSHOT it was bought with (so the job is still printable), the
-- asset reference is left NULL (one asset's provenance can never point at two jobs) and the order is
-- put on a review hold that blocks production until an owner has dealt with it.
create or replace function public.create_order_from_payment(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id  uuid;
  v_item      jsonb;
  v_asset_id  uuid;
  v_claimed   integer;
  v_exists    boolean;
  v_num       text := p_payload->>'order_number';
  v_token     text := p_payload->>'lookup_token';
  v_session   text := nullif(p_payload->>'stripe_session_id', '');
  v_created   boolean := false;
  v_conflicts jsonb := '[]'::jsonb;
  v_reason    text;
begin
  -- Serialise concurrent creation attempts for this session/number.
  perform pg_advisory_xact_lock(hashtext(coalesce(v_session, v_num, 'anonymous')));

  if v_session is not null then
    select id into v_order_id from public.orders where stripe_session_id = v_session;
  end if;
  if v_order_id is null and v_num is not null then
    select id into v_order_id from public.orders where order_number = v_num;
  end if;

  if v_order_id is null then
    if v_token is null or v_token = '' then
      v_token := encode(gen_random_bytes(24), 'hex');
    end if;

    insert into public.orders (
      order_number, lookup_token, status, payment_status,
      email, customer_name, phone, ship_to, country,
      subtotal_cents, shipping_cents, tax_cents, total_cents, currency,
      quoted_total_cents, stripe_amount_cents,
      stripe_session_id, stripe_payment_intent_id, stripe_charge_id,
      shipping_carrier, tracking_number, tracking_url,
      production_due_at, consent
    ) values (
      v_num, v_token, 'received', 'paid',
      lower(p_payload->>'email'), p_payload->>'customer_name', nullif(p_payload->>'phone', ''),
      p_payload->'ship_to', upper(p_payload->>'country'),
      (p_payload->>'subtotal_cents')::int, (p_payload->>'shipping_cents')::int,
      coalesce(nullif(p_payload->>'tax_cents', '')::int, 0), (p_payload->>'total_cents')::int,
      coalesce(nullif(p_payload->>'currency', ''), 'usd'),
      nullif(p_payload->>'quoted_total_cents', '')::int,
      nullif(p_payload->>'stripe_amount_cents', '')::int,
      v_session, nullif(p_payload->>'stripe_payment_intent_id', ''), nullif(p_payload->>'stripe_charge_id', ''),
      nullif(p_payload->>'shipping_carrier', ''), nullif(p_payload->>'tracking_number', ''), nullif(p_payload->>'tracking_url', ''),
      nullif(p_payload->>'production_due_at', '')::timestamptz,
      p_payload->'consent'
    )
    on conflict (stripe_session_id) do nothing
    returning id into v_order_id;

    if v_order_id is not null then
      v_created := true;
    elsif v_session is not null then
      -- Another request won the race: return the order it created, created = false.
      select id into v_order_id from public.orders where stripe_session_id = v_session;
    end if;
  end if;

  if v_order_id is null then
    raise exception 'create_order_from_payment: could not create or find the order for session %', v_session;
  end if;

  if not v_created then
    return jsonb_build_object('id', v_order_id, 'created', false, 'flagged', false, 'artwork_conflicts', '[]'::jsonb);
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) loop
    v_asset_id := nullif(v_item->>'artwork_asset_id', '')::uuid;

    if v_asset_id is not null then
      -- An asset that already belongs to another order must never be re-attached. The claim is
      -- conditional, so it is atomic: exactly one caller can move a free asset onto an order.
      update public.artwork_assets
         set order_id = v_order_id,
             status = 'attached',
             reserved_session_id = null,
             reserved_at = null
       where id = v_asset_id
         and (order_id is null or order_id = v_order_id);
      get diagnostics v_claimed = row_count;

      if v_claimed = 0 then
        -- Lost the race (or the row is gone). The money is real, so the LINE is still written — with
        -- the snapshot taken at checkout and no asset reference — and the order is flagged below.
        select exists (select 1 from public.artwork_assets where id = v_asset_id) into v_exists;
        v_conflicts := v_conflicts || jsonb_build_array(jsonb_build_object(
          'asset_id', v_asset_id::text,
          'reason', case when v_exists then 'already_attached' else 'missing' end
        ));
        v_asset_id := null;
      end if;
    end if;

    insert into public.order_items (
      order_id, line_no, finish, sub_finish, slab, quantity, unit_price_cents, total_cents, title, artwork_asset_id, artwork
    ) values (
      v_order_id,
      (v_item->>'line_no')::int,
      v_item->>'finish',
      nullif(v_item->>'sub_finish', ''),
      v_item->>'slab',
      (v_item->>'quantity')::int,
      (v_item->>'unit_price_cents')::int,
      (v_item->>'total_cents')::int,
      v_item->>'title',
      v_asset_id,
      v_item->'artwork'
    );
  end loop;

  if jsonb_array_length(v_conflicts) > 0 then
    select string_agg(
             format('%s (%s)', c->>'asset_id',
                    case when c->>'reason' = 'missing' then 'file missing' else 'already attached to another order' end),
             '; ' order by c->>'asset_id'
           )
      into v_reason
      from jsonb_array_elements(v_conflicts) as c;

    update public.orders
       set review_required = true,
           review_reason = left('Artwork could not be attached: ' || v_reason || '. Resolve with the customer before production.', 500),
           updated_at = now()
     where id = v_order_id;

    insert into public.order_events (order_id, type, label, description, source, dedupe_key, metadata)
    values (
      v_order_id, 'note', 'Artwork could not be attached',
      'Payment cleared but the artwork file could not be attached to this order, so the line was recorded from its checkout snapshot without it. Resolve with the customer before production.',
      'system', 'artwork_conflict', jsonb_build_object('conflicts', v_conflicts)
    )
    on conflict (order_id, dedupe_key) do nothing;
  end if;

  insert into public.order_events (order_id, type, label, description, source, dedupe_key)
  values (
    v_order_id, 'received', 'Order received',
    'Payment confirmed. Artwork saved to the vault and queued for design.',
    'system', 'status:received'
  )
  on conflict (order_id, dedupe_key) do nothing;

  return jsonb_build_object(
    'id', v_order_id,
    'created', true,
    'flagged', jsonb_array_length(v_conflicts) > 0,
    'artwork_conflicts', v_conflicts
  );
end;
$$;

-- PUBLIC holds EXECUTE on new functions by default — that is the grant that matters.
revoke all on function public.create_order_from_payment(jsonb) from public;
revoke all on function public.create_order_from_payment(jsonb) from anon, authenticated;
grant execute on function public.create_order_from_payment(jsonb) to service_role;

-- ── 2. Atomic artwork claim with a time-based expiry ─────────────────────────
-- Returns 'reserved' | 'held' | 'attached' | 'missing'.
--
-- One transaction, one conditional UPDATE: only a row that is still `pending`, has no order and is
-- either unreserved, reserved by this same attempt, or reserved long enough ago that the hold has
-- lapsed can be claimed. A reservation therefore expires on its own clock instead of depending on
-- Stripe's `checkout.session.expired` webhook arriving (it is not guaranteed to).
create or replace function public.reserve_artwork_for_session(
  p_artwork_id  uuid,
  p_session_key text,
  p_ttl_minutes integer default 60
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_asset   public.artwork_assets;
  v_claimed integer;
  v_ttl     integer := greatest(1, least(coalesce(p_ttl_minutes, 60), 2880));
begin
  if p_artwork_id is null or p_session_key is null or btrim(p_session_key) = '' then
    return 'missing';
  end if;

  perform pg_advisory_xact_lock(hashtext('art:' || p_artwork_id::text));

  select * into v_asset from public.artwork_assets where id = p_artwork_id;
  if not found then
    return 'missing';
  end if;
  if v_asset.order_id is not null or v_asset.status <> 'pending' then
    return 'attached';
  end if;

  if v_asset.reserved_session_id is not null
     and v_asset.reserved_session_id <> p_session_key
     and v_asset.reserved_at is not null
     and v_asset.reserved_at >= now() - make_interval(mins => v_ttl)
  then
    return 'held';
  end if;

  update public.artwork_assets
     set reserved_session_id = p_session_key,
         reserved_at = now()
   where id = p_artwork_id
     and status = 'pending'
     and order_id is null
     and (
       reserved_session_id is null
       or reserved_session_id = p_session_key
       or reserved_at is null
       or reserved_at < now() - make_interval(mins => v_ttl)
     );
  get diagnostics v_claimed = row_count;
  if v_claimed = 1 then
    return 'reserved';
  end if;

  -- The UPDATE matched nothing, which can only mean the row changed between the SELECT and the
  -- UPDATE. Re-read so the caller is told the truth rather than a guess.
  select * into v_asset from public.artwork_assets where id = p_artwork_id;
  if not found then
    return 'missing';
  end if;
  if v_asset.order_id is not null or v_asset.status <> 'pending' then
    return 'attached';
  end if;
  return 'held';
end $$;

revoke all on function public.reserve_artwork_for_session(uuid, text, integer) from public;
revoke all on function public.reserve_artwork_for_session(uuid, text, integer) from anon, authenticated;
grant execute on function public.reserve_artwork_for_session(uuid, text, integer) to service_role;

comment on function public.reserve_artwork_for_session(uuid, text, integer) is
  'Atomically claims an artwork asset for a checkout attempt. A reservation older than p_ttl_minutes is treated as free.';

-- ── 3. One advisory-lock key for a checkout attempt's stock holds ────────────
-- Reserve / attach / release all lock `inv:<session>`, so a payment landing while the same attempt
-- is being re-reserved cannot interleave. The TTL ceiling is 1500 minutes (a 24 h session plus the
-- hold buffer) instead of 1440, which would have clipped the buffer back off.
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
  v_ttl      integer := greatest(1, least(coalesce(p_ttl_minutes, 30), 1500));
begin
  if p_session_key is null or btrim(p_session_key) = '' or p_item_id is null or p_quantity is null or p_quantity <= 0 then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtext('inv:' || p_session_key));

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

  -- Same key as reserve/attach: a release can never interleave with a re-reservation of the same
  -- attempt (which is exactly what a customer retrying "Pay" while the expiry webhook lands does).
  perform pg_advisory_xact_lock(hashtext('inv:' || p_session_key));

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

-- ── 4. Waitlist opt-out ──────────────────────────────────────────────────────
-- `unsubscribe_token_hash` is what a click is looked up by (SHA-256). `unsubscribe_token_sealed`
-- is the same token encrypted with the app key, so a later back-in-stock email can rebuild the
-- link the person already has instead of rotating it and silently breaking the older email.
alter table public.inventory_waitlist
  add column if not exists unsubscribe_token_hash   text,
  add column if not exists unsubscribe_token_sealed text;

create unique index if not exists inventory_waitlist_unsub_token_idx
  on public.inventory_waitlist (unsubscribe_token_hash)
  where unsubscribe_token_hash is not null;

comment on column public.inventory_waitlist.unsubscribe_token_hash is
  'SHA-256 of the unsubscribe token in the waitlist emails. Null for rows created before opt-out existed (a token is minted the first time one is needed).';
comment on column public.inventory_waitlist.unsubscribe_token_sealed is
  'Sealed copy of the same token (see src/lib/crypto/secretBox.ts) so restock emails can reuse the link without storing it in the clear.';

-- The denormalised counter the admin reads must not count people who opted out.
create or replace function public.sync_inventory_waitlist_count()
returns trigger language plpgsql as $$
begin
  new.waitlist_count = (
    select count(*) from public.inventory_waitlist w
     where w.item_id = new.id and w.notified_at is null and w.unsubscribed_at is null
  );
  return new;
end $$;

create or replace function public.refresh_waitlist_count()
returns trigger language plpgsql as $$
begin
  update public.inventory_items
     set waitlist_count = (
       select count(*) from public.inventory_waitlist w
        where w.item_id = coalesce(new.item_id, old.item_id)
          and w.notified_at is null
          and w.unsubscribed_at is null
     )
   where id = coalesce(new.item_id, old.item_id);
  return null;
end $$;

-- ── 5. Sealed email secrets ──────────────────────────────────────────────────
-- The magic-link body is stored with a placeholder; this column holds the sealed URL that is
-- substituted at delivery time and cleared the moment the message is sent or abandoned.
alter table public.email_outbox
  add column if not exists secret text;

comment on column public.email_outbox.secret is
  'Sealed value substituted into html/text_body at delivery (e.g. a live magic-link URL). Never the plaintext; cleared on send and on give-up.';

-- Terminal rows are pruned by age; the index keeps that sweep from scanning the whole outbox.
create index if not exists email_outbox_terminal_idx
  on public.email_outbox (created_at)
  where status in ('sent', 'failed', 'skipped');

-- ── 6. Disputes and failed refunds ───────────────────────────────────────────
-- `dispute_status` is Stripe's own vocabulary (needs_response, under_review, won, lost, …) and is
-- stored verbatim so a new Stripe status can never break an insert. A lost dispute is final.
alter table public.orders
  add column if not exists dispute_id            text,
  add column if not exists dispute_status        text,
  add column if not exists disputed_at           timestamptz,
  add column if not exists refund_failed_at      timestamptz,
  add column if not exists refund_failure_reason text;

create index if not exists orders_dispute_idx
  on public.orders (dispute_id)
  where dispute_id is not null;

comment on column public.orders.dispute_id is
  'Stripe dispute id once a cardholder has challenged this payment.';
comment on column public.orders.dispute_status is
  'Stripe dispute status, verbatim. Anything other than won/lost means the money is at risk and the order is held for review.';
comment on column public.orders.refund_failed_at is
  'Set when Stripe reported that a refund for this order failed: the customer has NOT been refunded and needs another route.';

-- ── 7. Retention indexes ─────────────────────────────────────────────────────
create index if not exists contact_messages_created_idx
  on public.contact_messages (created_at);
create index if not exists partnership_inquiries_created_idx
  on public.partnership_inquiries (created_at);
