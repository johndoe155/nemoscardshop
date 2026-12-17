-- ─────────────────────────────────────────────────────────────────────────────
-- supabase/tests/atomic_cart_holds.sql
--
-- Behavioural checks for 20261206000000_atomic_cart_holds.sql (all-or-nothing cart holds,
-- per-item session release, a single-item reservation rollback, the sealed return token).
-- Run it AFTER every migration has been applied:
--
--   npm run db:test                       # needs DATABASE_URL (direct Postgres connection)
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/atomic_cart_holds.sql "$DATABASE_URL"
--
-- One transaction, rolled back at the end, so it changes nothing and can run against staging.
-- Any failed assertion raises, which aborts the transaction and makes psql exit non-zero.
-- ─────────────────────────────────────────────────────────────────────────────

begin;

create or replace function pg_temp.assert_eq(actual text, expected text, label text) returns void
language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, actual;
  end if;
  raise notice 'ok  %  (%)', label, actual;
end $$;

create or replace function pg_temp.assert_true(actual boolean, label text) returns void
language plpgsql as $$
begin
  if actual is distinct from true then
    raise exception 'FAIL %: expected true, got %', label, actual;
  end if;
  raise notice 'ok  %', label;
end $$;

create or replace function pg_temp.hold(p_session text, p_items jsonb, p_ttl integer default 30)
returns jsonb language sql as $$
  select public.reserve_inventory_for_cart(p_session, p_items, p_ttl)
$$;

-- ── Fixtures ────────────────────────────────────────────────────────────────
insert into public.inventory_items (id, sku, title, stock, reserved, price_cents, published, waitlist_open, slug)
values
  ('55555555-5555-5555-5555-555555555555', 'NCS-ATOM-A', 'Piece A', 2, 0, 5000, true, true, 'ncs-atom-a'),
  ('66666666-6666-6666-6666-666666666666', 'NCS-ATOM-B', 'Piece B', 1, 0, 7000, true, true, 'ncs-atom-b'),
  ('77777777-7777-7777-7777-777777777777', 'NCS-ATOM-C', 'Piece C', 5, 0, 9000, false, true, 'ncs-atom-c');

-- ── 1. A cart is held all or nothing ────────────────────────────────────────
-- A × 1 is available, B × 2 is not. The old per-line loop left A held and reported a failure.
select pg_temp.assert_eq((pg_temp.hold('cart-1', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":1},{"item_id":"66666666-6666-6666-6666-666666666666","quantity":2}]'::jsonb)->>'held'), 'false', 'a cart with one unavailable line is refused');
select pg_temp.assert_eq((pg_temp.hold('cart-1', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":1},{"item_id":"66666666-6666-6666-6666-666666666666","quantity":2}]'::jsonb)->>'failed_item_id'), '66666666-6666-6666-6666-666666666666', 'the failing line is named');
select pg_temp.assert_eq((pg_temp.hold('cart-1', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":1},{"item_id":"66666666-6666-6666-6666-666666666666","quantity":2}]'::jsonb)->>'reason'), 'insufficient_stock', 'and the reason is insufficient stock');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '55555555-5555-5555-5555-555555555555'), '0', 'the line that could be held is rolled back with the one that could not');
select pg_temp.assert_eq((select count(*)::text from public.inventory_reservations where session_key = 'cart-1'), '0', 'no reservation row survives a refused cart');

-- The whole cart is taken when every line fits.
select pg_temp.assert_eq((pg_temp.hold('cart-2', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":1},{"item_id":"66666666-6666-6666-6666-666666666666","quantity":1}]'::jsonb)->>'held'), 'true', 'a cart whose lines all fit is held');
select pg_temp.assert_eq((select string_agg(reserved::text, '/' order by sku) from public.inventory_items where id in ('55555555-5555-5555-5555-555555555555', '66666666-6666-6666-6666-666666666666')), '1/1', 'both counters move');
select pg_temp.assert_eq((select count(*)::text from public.inventory_reservations where session_key = 'cart-2' and released_at is null), '2', 'one reservation per line');

-- A retry of the same attempt (same quantities) only extends the TTL; it never reserves twice.
select pg_temp.assert_eq((pg_temp.hold('cart-2', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":1},{"item_id":"66666666-6666-6666-6666-666666666666","quantity":1}]'::jsonb)->>'held'), 'true', 'a retry is accepted');
select pg_temp.assert_eq((select string_agg(reserved::text, '/' order by sku) from public.inventory_items where id in ('55555555-5555-5555-5555-555555555555', '66666666-6666-6666-6666-666666666666')), '1/1', 'and reserves nothing more');
select pg_temp.assert_eq((select count(*)::text from public.inventory_reservations where session_key = 'cart-2' and released_at is null), '2', 'and adds no row');

-- An edited quantity swaps the hold.
select pg_temp.assert_eq((pg_temp.hold('cart-2', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":2},{"item_id":"66666666-6666-6666-6666-666666666666","quantity":1}]'::jsonb)->>'held'), 'true', 'the attempt may change a quantity');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '55555555-5555-5555-5555-555555555555'), '2', 'the counter follows the new quantity');
select pg_temp.assert_eq((select count(*)::text from public.inventory_reservations where session_key = 'cart-2' and released_at is null), '2', 'still one live reservation per line');

-- ── 2. Other reasons a line is refused ──────────────────────────────────────
select pg_temp.assert_eq((pg_temp.hold('cart-3', '[{"item_id":"77777777-7777-7777-7777-777777777777","quantity":1}]'::jsonb)->>'reason'), 'unpublished', 'an unpublished piece is not held');
select pg_temp.assert_eq((pg_temp.hold('cart-3', '[{"item_id":"99999999-9999-9999-9999-999999999999","quantity":1}]'::jsonb)->>'reason'), 'not_found', 'an unknown piece is not held');
select pg_temp.assert_eq((pg_temp.hold('cart-3', '[{"item_id":"55555555-5555-5555-5555-555555555555","quantity":0}]'::jsonb)->>'reason'), 'bad_request', 'a non-positive quantity is rejected');
select pg_temp.assert_eq((pg_temp.hold('cart-3', '[]'::jsonb)->>'held'), 'true', 'a cart with no stock lines holds nothing and succeeds');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '77777777-7777-7777-7777-777777777777'), '0', 'a refused line leaves its counter alone');

-- ── 3. Releasing one line never touches another ─────────────────────────────
select pg_temp.assert_eq(public.release_inventory_holds_for_session('cart-2', '55555555-5555-5555-5555-555555555555')::text, '1', 'one line of the attempt is released');
select pg_temp.assert_eq((select string_agg(reserved::text, '/' order by sku) from public.inventory_items where id in ('55555555-5555-5555-5555-555555555555', '66666666-6666-6666-6666-666666666666')), '0/1', 'the other line stays held');
select pg_temp.assert_eq(public.release_inventory_holds_for_session('cart-2')::text, '1', 'the rest of the attempt is released');
select pg_temp.assert_eq((select string_agg(reserved::text, '/' order by sku) from public.inventory_items where id in ('55555555-5555-5555-5555-555555555555', '66666666-6666-6666-6666-666666666666')), '0/0', 'every counter is back to zero');
select pg_temp.assert_eq(public.release_inventory_holds_for_session('cart-2')::text, '0', 'releasing twice is a no-op');

-- ── 4. A failed payment-time reservation only gives back its own units ──────
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '55555555-5555-5555-5555-555555555555'), '0', 'piece A starts with nothing reserved');
select pg_temp.assert_true(public.reserve_inventory_item('55555555-5555-5555-5555-555555555555', 1), 'a payment-time reservation takes one unit');
select pg_temp.assert_true(public.release_reserved_units('55555555-5555-5555-5555-555555555555', 1), 'the rollback gives that one unit back');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '55555555-5555-5555-5555-555555555555'), '0', 'and nothing else moves');
select pg_temp.assert_eq(public.release_reserved_units('55555555-5555-5555-5555-555555555555', 0)::text, 'false', 'a non-positive rollback is refused');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '55555555-5555-5555-5555-555555555555'), '0', 'and never drives the counter negative');

-- ── 5. Schema + grants ──────────────────────────────────────────────────────
select pg_temp.assert_eq((select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'checkout_carts' and column_name = 'return_token_sealed'), '1', 'checkout_carts.return_token_sealed exists');
select pg_temp.assert_eq((select to_regprocedure('public.reserve_inventory_for_checkout(text,uuid,integer,integer)')::text), null, 'the per-line reserve function is gone');
select pg_temp.assert_eq((select to_regprocedure('public.release_inventory_holds_for_session(text)')::text), null, 'the one-argument session release is gone');
select pg_temp.assert_eq((select has_function_privilege('anon', 'public.reserve_inventory_for_cart(text,jsonb,integer)', 'EXECUTE')::text), 'false', 'anon cannot hold stock');
select pg_temp.assert_eq((select has_function_privilege('anon', 'public.release_reserved_units(uuid,integer)', 'EXECUTE')::text), 'false', 'anon cannot release units');
select pg_temp.assert_eq((select has_function_privilege('anon', 'public.release_inventory_holds_for_session(text,uuid)', 'EXECUTE')::text), 'false', 'anon cannot release a session');
select pg_temp.assert_eq((select has_function_privilege('service_role', 'public.release_inventory_holds_for_session(text,uuid)', 'EXECUTE')::text), 'true', 'service_role can release a session');

\echo 'ALL SMOKE TESTS PASSED'

rollback;
