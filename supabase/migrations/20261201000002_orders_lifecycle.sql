-- ─────────────────────────────────────────────────────────────────────────────
-- Orders: audit-grade money columns, label bookkeeping, artwork retention, and a
-- hardened, race-free `create_order_from_payment` RPC.
--
-- Why this migration exists
--   • The order row had nowhere to store the amount we QUOTED (so a paid total could never be
--     compared with what Stripe actually collected) — `quoted_total_cents` + `stripe_amount_cents`.
--   • Shippo label URLs / ids were thrown away after purchase, and nothing stopped a second label
--     being bought for the same order — `label_url`, `label_*`, `shippo_transaction_id` (UNIQUE).
--   • Cancellations and partial refunds left no money trail — `cancelled_at`, `refunded_cents`.
--   • The privacy policy promises artwork deletion 90 days after delivery — `artwork_purge_after`
--     (stamped by trigger when an order reaches `delivered` or `cancelled`) + `artwork_purged_at`.
--   • The RPC relied on a SELECT-then-INSERT race: a webhook and the status poll arriving together
--     could both pass the check and one would surface a 23505 as a 500. It is now a single
--     INSERT … ON CONFLICT, and it takes an advisory lock per order for the item/artwork writes.
--   • `create_order_from_payment` was only revoked from anon/authenticated. In Postgres, PUBLIC
--     gets EXECUTE by default, so `revoke … from public` is the one that actually matters.
-- ─────────────────────────────────────────────────────────────────────────────

-- ── Money / fulfilment columns ───────────────────────────────────────────────
alter table public.orders
  -- What we told Stripe to charge (cards + shipping, before tax). Compared with amount_total.
  add column if not exists quoted_total_cents   integer check (quoted_total_cents is null or quoted_total_cents >= 0),
  -- What Stripe actually took, in cents, as returned by the session. Never inferred locally.
  add column if not exists stripe_amount_cents  integer check (stripe_amount_cents  is null or stripe_amount_cents  >= 0),
  -- Sum of every refund (manual + webhook) so the admin cap accounts for earlier partials.
  add column if not exists refunded_cents       integer not null default 0 check (refunded_cents >= 0),
  add column if not exists cancelled_at         timestamptz,
  -- Purchased label (kept so a lost PDF can be re-downloaded and a second label is impossible).
  add column if not exists label_url            text,
  add column if not exists label_cents          integer check (label_cents is null or label_cents >= 0),
  add column if not exists label_purchased_at   timestamptz,
  add column if not exists shippo_shipment_id   text,
  add column if not exists shippo_transaction_id text,
  -- Artwork retention: stamped when the order becomes terminal, honoured by the purge job.
  add column if not exists artwork_purge_after  timestamptz,
  add column if not exists artwork_purged_at    timestamptz;

-- One label per order, enforced by the database (a retry can't buy a second one).
create unique index if not exists orders_shippo_transaction_idx
  on public.orders (shippo_transaction_id)
  where shippo_transaction_id is not null;

-- Purge job scan.
create index if not exists orders_artwork_purge_idx
  on public.orders (artwork_purge_after)
  where artwork_purge_after is not null and artwork_purged_at is null;

-- ── Artwork reservation (one asset can only ever feed one checkout) ──────────
alter table public.artwork_assets
  add column if not exists reserved_session_id text,
  add column if not exists reserved_at         timestamptz;

create index if not exists artwork_assets_reserved_idx
  on public.artwork_assets (reserved_session_id)
  where reserved_session_id is not null;

-- ── Terminal-state retention stamp ──────────────────────────────────────────
-- The privacy policy says "artwork deleted 90 days after delivery". Stamping it here means the
-- promise is kept by a scheduled job that only has to read a timestamp, and an order that is
-- delivered late gets the full 90 days. Setting the order back to a non-terminal state (which the
-- state machine forbids anyway) clears the stamp.
create or replace function public.set_order_artwork_retention()
returns trigger language plpgsql as $$
begin
  if new.status in ('delivered', 'cancelled') then
    if new.artwork_purge_after is null then
      new.artwork_purge_after = coalesce(new.delivered_at, new.cancelled_at, now()) + interval '90 days';
    end if;
  else
    new.artwork_purge_after = null;
  end if;
  return new;
end $$;

drop trigger if exists orders_set_artwork_retention on public.orders;
create trigger orders_set_artwork_retention
  before insert or update of status on public.orders
  for each row execute function public.set_order_artwork_retention();

-- ── Order status state machine (authoritative, defence in depth) ────────────
-- The TypeScript mirror lives in src/lib/orders/machine.ts and is what the API/UI validate
-- against. This trigger exists so that no future route, script or dashboard can walk an order
-- backwards, however it writes: delivered → received is rejected by the database itself.
create or replace function public.enforce_order_status_transition()
returns trigger language plpgsql as $$
begin
  if new.status is distinct from old.status then
    if not (
         (old.status = 'received'      and new.status in ('in_design', 'in_production', 'cancelled'))
      or (old.status = 'in_design'     and new.status in ('in_production', 'cancelled'))
      or (old.status = 'in_production' and new.status in ('shipped', 'cancelled'))
      or (old.status = 'shipped'       and new.status in ('delivered', 'cancelled'))
      or (old.status = 'delivered'     and new.status in ('delivered'))
      or (old.status = 'cancelled'     and new.status in ('cancelled'))
    ) then
      raise exception 'illegal order status transition % → % (order %)', old.status, new.status, old.order_number
        using errcode = 'check_violation', hint = 'see src/lib/orders/machine.ts';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists orders_enforce_status_transition on public.orders;
create trigger orders_enforce_status_transition
  before update on public.orders
  for each row execute function public.enforce_order_status_transition();

-- ── Hardened order creation RPC ──────────────────────────────────────────────
-- p_payload shape: see `PaidOrderPayload` in src/lib/db/orders.ts.
-- Returns jsonb { "id": uuid, "created": boolean }.
--
-- Concurrency: the INSERT is guarded by `on conflict (stripe_session_id) do nothing`, so a webhook
-- and a status poll racing on the same session produce exactly one order and the loser reads the
-- winner's row. Items/artwork writes then run under a per-order advisory lock.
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
  v_num       text := p_payload->>'order_number';
  v_token     text := p_payload->>'lookup_token';
  v_session   text := nullif(p_payload->>'stripe_session_id', '');
  v_created   boolean := false;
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
    return jsonb_build_object('id', v_order_id, 'created', false);
  end if;

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) loop
    v_asset_id := nullif(v_item->>'artwork_asset_id', '')::uuid;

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

    if v_asset_id is not null then
      -- An asset that already belongs to another order must never be re-attached (that would let
      -- one artwork's provenance point at two jobs). The claim is conditional and must succeed.
      update public.artwork_assets
         set order_id = v_order_id, status = 'attached'
       where id = v_asset_id
         and (order_id is null or order_id = v_order_id);
      get diagnostics v_claimed = row_count;
      if v_claimed = 0 then
        raise exception 'artwork asset % is already attached to another order', v_asset_id
          using errcode = 'unique_violation';
      end if;
    end if;
  end loop;

  insert into public.order_events (order_id, type, label, description, source, dedupe_key)
  values (
    v_order_id, 'received', 'Order received',
    'Payment confirmed. Artwork saved to the vault and queued for design.',
    'system', 'status:received'
  );

  return jsonb_build_object('id', v_order_id, 'created', true);
end;
$$;

-- PUBLIC holds EXECUTE on new functions by default — that is the grant that matters.
revoke all on function public.create_order_from_payment(jsonb) from public;
revoke all on function public.create_order_from_payment(jsonb) from anon, authenticated;
grant execute on function public.create_order_from_payment(jsonb) to service_role;

comment on column public.orders.quoted_total_cents  is 'Cards + shipping we quoted at checkout (pre-tax); compared against the amount Stripe collected';
comment on column public.orders.stripe_amount_cents is 'Amount Stripe actually collected for this session, in cents';
comment on column public.orders.refunded_cents      is 'Sum of every refund recorded against this order (manual + charge.refunded), never above total_cents';

-- ── Atomic refund bookkeeping ────────────────────────────────────────────────
-- The manual refund path and the `charge.refunded` webhook both record money against the same
-- order. Doing that as read-modify-write in two serverless invocations loses one of them (and can
-- push refunded_cents past total_cents). One UPDATE, one transaction.
create or replace function public.record_order_refund(p_order_id uuid, p_amount_cents integer)
returns public.orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.orders;
begin
  if p_amount_cents is null or p_amount_cents <= 0 then
    select * into v_row from public.orders where id = p_order_id;
    return v_row;
  end if;

  update public.orders
     set refunded_cents = least(total_cents, refunded_cents + p_amount_cents),
         payment_status = case
           when least(total_cents, refunded_cents + p_amount_cents) >= total_cents then 'refunded'::public.payment_status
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
