-- ── 5. One atomic, all-or-nothing stock hold for a checkout attempt ──────────
-- The checkout route used to call `reserve_inventory_for_checkout` once per line. Each call is its
-- own transaction, so a two-line cart whose second piece had just sold out left the first piece
-- held until the catch-all release ran — and if the process died between the two calls the first
-- hold stayed on the shelf for its whole TTL, making stock that was actually free read "sold out".
--
-- This takes the WHOLE cart in one transaction: either every line is held or none is. It also
-- supersedes the old per-line function, whose signature let a caller keep half a cart.
--
-- Return shape: `held` (every line reserved), `failed_item_id` (which line could not be), `reason`
-- ('not_found' | 'unpublished' | 'insufficient_stock' | 'bad_request'). The caller turns that into
-- the same 400/409 answers it already gives, using `available_units` for the "only N left" message.
-- A failure returns a value rather than raising: the partial work is rolled back by the function's
-- own subtransaction, and the route has a result to turn into a customer-facing message.

create or replace function public.reserve_inventory_for_cart(
  p_session_key text,
  p_items       jsonb,
  p_ttl_minutes integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ttl      integer := greatest(1, least(coalesce(p_ttl_minutes, 30), 1500));
  v_line     record;
  v_item     public.inventory_items;
  v_existing public.inventory_reservations;
  v_failed   uuid := null;
  v_reason   text := null;
  v_updated  integer;
begin
  if p_session_key is null or btrim(p_session_key) = '' then
    return jsonb_build_object('held', false, 'failed_item_id', null, 'reason', 'bad_request');
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    return jsonb_build_object('held', true, 'failed_item_id', null, 'reason', null);
  end if;

  perform pg_advisory_xact_lock(hashtext('inv:' || p_session_key));

  -- Everything between here and the exception handler is one subtransaction. The first line that
  -- cannot be held raises, which rolls back the lines already held above it — all or nothing.
  begin
    for v_line in
      select (e->>'item_id')::uuid as item_id, (e->>'quantity')::integer as quantity
        from jsonb_array_elements(p_items) as e
       order by (e->>'item_id')
    loop
      if v_line.item_id is null or v_line.quantity is null or v_line.quantity <= 0 then
        v_failed := null; v_reason := 'bad_request';
        raise exception 'inventory_hold_failed' using errcode = 'P0001';
      end if;

      -- Anything that timed out on this item goes back on the shelf before we count.
      perform public.release_expired_inventory_holds(v_line.item_id);

      select * into v_item from public.inventory_items where id = v_line.item_id;
      if not found then
        v_failed := v_line.item_id; v_reason := 'not_found';
        raise exception 'inventory_hold_failed' using errcode = 'P0001';
      end if;
      if not v_item.published then
        v_failed := v_line.item_id; v_reason := 'unpublished';
        raise exception 'inventory_hold_failed' using errcode = 'P0001';
      end if;

      -- Does this attempt already hold this item? A retry must not reserve twice.
      select * into v_existing
        from public.inventory_reservations
       where session_key = p_session_key
         and item_id = v_line.item_id
         and released_at is null
       for update;

      if found then
        if v_existing.quantity = v_line.quantity then
          update public.inventory_reservations
             set expires_at = now() + make_interval(mins => v_ttl)
           where id = v_existing.id;
          continue;
        end if;
        -- The quantity changed: free the old hold before taking the new one.
        update public.inventory_items
           set reserved = greatest(0, reserved - v_existing.quantity)
         where id = v_line.item_id;
        update public.inventory_reservations set released_at = now() where id = v_existing.id;
      end if;

      update public.inventory_items
         set reserved = reserved + v_line.quantity
       where id = v_line.item_id
         and published
         and stock - reserved >= v_line.quantity;
      get diagnostics v_updated = row_count;
      if v_updated <> 1 then
        v_failed := v_line.item_id; v_reason := 'insufficient_stock';
        raise exception 'inventory_hold_failed' using errcode = 'P0001';
      end if;

      insert into public.inventory_reservations (session_key, item_id, quantity, expires_at)
      values (p_session_key, v_line.item_id, v_line.quantity, now() + make_interval(mins => v_ttl));
    end loop;
  exception
    when sqlstate 'P0001' then
      -- The subtransaction is gone; `v_failed` / `v_reason` were assigned before the raise and
      -- survive it (PL/pgSQL variables are not transactional).
      null;
  end;

  if v_reason is not null then
    return jsonb_build_object('held', false, 'failed_item_id', v_failed, 'reason', v_reason);
  end if;
  return jsonb_build_object('held', true, 'failed_item_id', null, 'reason', null);
end $$;

revoke all on function public.reserve_inventory_for_cart(text, jsonb, integer) from public;
revoke all on function public.reserve_inventory_for_cart(text, jsonb, integer) from anon, authenticated;
grant execute on function public.reserve_inventory_for_cart(text, jsonb, integer) to service_role;

comment on function public.reserve_inventory_for_cart(text, jsonb, integer) is
  'All-or-nothing stock hold for one checkout attempt. Returns {held, failed_item_id, reason}; when held is false nothing is held at all.';

drop function if exists public.reserve_inventory_for_checkout(text, uuid, integer, integer);

-- ── 6. Release ONLY a line this attempt just took ───────────────────────────
-- The per-line reserve used to be undone by releasing every hold on the session. That was wrong in
-- both directions: a customer who already had a live Stripe session (a retry, or an error after the
-- session existed) lost the stock that session was still selling, and a failure on line 3 gave
-- back lines 1 and 2 even when the first POST had already created a session for them.
--
-- The attempt now holds a whole cart atomically (above) and a later failure does not release
-- anything at all: a session that exists keeps its stock until Stripe says it expired, and an
-- attempt that never reached Stripe lets its holds lapse with the TTL. This function exists for
-- the one case where a hold is genuinely abandoned — the route calls it only when no Stripe session
-- was ever created for the attempt — and takes an optional item id so a single line can be released.
create or replace function public.release_inventory_holds_for_session(
  p_session_key text,
  p_item_id     uuid default null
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
  if p_session_key is null then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtext('inv:' || p_session_key));

  for r in
    select * from public.inventory_reservations
     where session_key = p_session_key
       and released_at is null
       and committed_at is null
       and (p_item_id is null or item_id = p_item_id)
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

revoke all on function public.release_inventory_holds_for_session(text, uuid) from public;
revoke all on function public.release_inventory_holds_for_session(text, uuid) from anon, authenticated;
grant execute on function public.release_inventory_holds_for_session(text, uuid) to service_role;

drop function if exists public.release_inventory_holds_for_session(text);

-- ── 7. Undo ONE reservation that could not be recorded ──────────────────────
-- `reserve_inventory_for_order` (the payment-time fallback) moved `reserved` with a conditional
-- UPDATE and then inserted the ledger row. When the INSERT failed it called
-- `release_order_inventory(order_id)`, which released EVERY unreleased reservation on the order —
-- so a duplicate line in a multi-line cart (unique `(order_id, item_id)`) silently put the other,
-- already-reserved lines back on the shelf for a paid order, and the shop could oversell them.
--
-- The rollback now only gives back the units this one call took.
create or replace function public.release_reserved_units(p_item_id uuid, p_quantity integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_updated integer;
begin
  if p_item_id is null or p_quantity is null or p_quantity <= 0 then
    return false;
  end if;
  update public.inventory_items
     set reserved = greatest(0, reserved - p_quantity)
   where id = p_item_id;
  get diagnostics v_updated = row_count;
  return v_updated = 1;
end $$;

revoke all on function public.release_reserved_units(uuid, integer) from public;
revoke all on function public.release_reserved_units(uuid, integer) from anon, authenticated;
grant execute on function public.release_reserved_units(uuid, integer) to service_role;

-- ── 8. The buyer's return token, sealed ─────────────────────────────────────
-- `return_token_hash` alone meant the raw token could never be read back, so a retry that needed to
-- re-issue the cookie (a lost response) had to MINT A NEW TOKEN — which invalidated the cookie a
-- browser already held whenever the attempt was replayed. The sealed copy lets the server hand the
-- SAME token back on a replay without storing it in the clear (AES-256-GCM under a key derived from
-- SESSION_SECRET, see src/lib/crypto/secretBox.ts — the same construction as the waitlist opt-out
-- token). `authoriseCheckoutReturn` still compares the SHA-256 hash in constant time.
alter table public.checkout_carts
  add column if not exists return_token_sealed text;

comment on column public.checkout_carts.return_token_sealed is
  'Sealed copy of the return token (AES-256-GCM, key derived from SESSION_SECRET) so a replayed checkout attempt re-issues the same cookie instead of rotating the token. Never returned to a browser.';
