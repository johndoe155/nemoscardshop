-- ─────────────────────────────────────────────────────────────────────────────
-- supabase/tests/launch_blockers_round2.sql
--
-- Behavioural checks for 20261205000000_launch_blockers_round2.sql (atomic artwork claim,
-- paid-but-flagged orders, the single inventory lock key, waitlist opt-out, sealed secrets,
-- dispute / failed-refund columns). Run it AFTER every migration has been applied:
--
--   npm run db:test                       # needs DATABASE_URL (direct Postgres connection)
--   psql -v ON_ERROR_STOP=1 -f supabase/tests/launch_blockers_round2.sql "$DATABASE_URL"
--
-- It runs inside ONE transaction that is rolled back at the end, so it changes nothing and can be
-- run against staging. It needs a database that does not already hold the fixed fixture ids below.
-- Roles `anon`, `authenticated` and `service_role` must exist (they do on Supabase).
--
-- Any failed assertion raises, which aborts the transaction and makes psql exit non-zero.
-- ─────────────────────────────────────────────────────────────────────────────

begin;

-- Functional smoke test for the round-2 launch-blocker migration. Run against a database that has
-- every migration applied. Any failed assertion raises and aborts.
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

-- ── Fixtures ────────────────────────────────────────────────────────────────
insert into public.artwork_assets (id, storage_bucket, storage_path, source_kind, status)
values
  ('11111111-1111-1111-1111-111111111111', 'customer-artwork', 'a/free.png', 'upload', 'pending'),
  ('22222222-2222-2222-2222-222222222222', 'customer-artwork', 'a/taken.png', 'upload', 'pending'),
  ('33333333-3333-3333-3333-333333333333', 'customer-artwork', 'a/expired.png', 'upload', 'pending');

insert into public.inventory_items (id, sku, title, stock, reserved, price_cents, published, waitlist_open, slug)
values ('44444444-4444-4444-4444-444444444444', 'NCS-TEST-1', 'Test piece', 2, 0, 5000, true, true, 'ncs-test-1');

-- ── 2. Atomic artwork claim ─────────────────────────────────────────────────
select pg_temp.assert_eq(public.reserve_artwork_for_session('11111111-1111-1111-1111-111111111111', 'sess-A', 60), 'reserved', 'claim a free asset');
select pg_temp.assert_eq(public.reserve_artwork_for_session('11111111-1111-1111-1111-111111111111', 'sess-B', 60), 'held', 'a second attempt is refused');
select pg_temp.assert_eq(public.reserve_artwork_for_session('11111111-1111-1111-1111-111111111111', 'sess-A', 60), 'reserved', 'the same attempt may re-claim');
select pg_temp.assert_eq(public.reserve_artwork_for_session('99999999-9999-9999-9999-999999999999', 'sess-A', 60), 'missing', 'an unknown asset is missing');
select pg_temp.assert_eq(public.reserve_artwork_for_session(null, 'sess-A', 60), 'missing', 'a null asset is missing');

-- A lapsed hold is free again, without any webhook.
update public.artwork_assets set reserved_at = now() - interval '2 hours'
 where id = '11111111-1111-1111-1111-111111111111';
select pg_temp.assert_eq(public.reserve_artwork_for_session('11111111-1111-1111-1111-111111111111', 'sess-B', 60), 'reserved', 'a lapsed hold is re-claimable');
select pg_temp.assert_eq(public.reserve_artwork_for_session('11111111-1111-1111-1111-111111111111', 'sess-A', 60), 'held', 'the new holder keeps it');

-- TTL is clamped, never trusted verbatim.
select pg_temp.assert_eq(public.reserve_artwork_for_session('33333333-3333-3333-3333-333333333333', 'sess-C', 100000), 'reserved', 'an absurd TTL is accepted and clamped');
update public.artwork_assets set reserved_at = now() - interval '25 hours'
 where id = '33333333-3333-3333-3333-333333333333';
select pg_temp.assert_eq(public.reserve_artwork_for_session('33333333-3333-3333-3333-333333333333', 'sess-D', 100000), 'held', 'a 25-hour-old hold is still inside the 2880-minute ceiling');
update public.artwork_assets set reserved_at = now() - interval '49 hours'
 where id = '33333333-3333-3333-3333-333333333333';
select pg_temp.assert_eq(public.reserve_artwork_for_session('33333333-3333-3333-3333-333333333333', 'sess-D', 100000), 'reserved', 'the ceiling is enforced: a 49-hour-old hold is free');

-- ── 1. Paid-but-flagged order ───────────────────────────────────────────────
-- Order 1 takes the "taken" asset, so order 2 cannot have it.
select public.create_order_from_payment(jsonb_build_object(
  'order_number', 'NMO-AAAAAA', 'lookup_token', 'tok-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'stripe_session_id', 'cs_test_1',
  'email', 'Buyer@Example.com', 'customer_name', 'Buyer One', 'country', 'us',
  'ship_to', jsonb_build_object('line1', '1 Main St'), 'subtotal_cents', 5000, 'shipping_cents', 0,
  'tax_cents', 0, 'total_cents', 5000, 'currency', 'usd',
  'consent', jsonb_build_object('terms', true),
  'items', jsonb_build_array(jsonb_build_object(
    'line_no', 1, 'finish', 'holo', 'slab', 'standard', 'quantity', 1, 'unit_price_cents', 5000,
    'total_cents', 5000, 'title', 'Taken art', 'artwork_asset_id', '22222222-2222-2222-2222-222222222222',
    'artwork', jsonb_build_object('name', 'Taken art')))));

select pg_temp.assert_eq((select status::text from public.artwork_assets where id = '22222222-2222-2222-2222-222222222222'), 'attached', 'asset attached to order 1');
select pg_temp.assert_eq(public.reserve_artwork_for_session('22222222-2222-2222-2222-222222222222', 'sess-Z', 60), 'attached', 'an attached asset cannot be claimed');

-- Order 2 pays for a line whose asset already belongs to order 1.
select public.create_order_from_payment(jsonb_build_object(
  'order_number', 'NMO-BBBBBB', 'lookup_token', 'tok-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'stripe_session_id', 'cs_test_2',
  'email', 'buyer2@example.com', 'customer_name', 'Buyer Two', 'country', 'us',
  'ship_to', jsonb_build_object('line1', '2 Main St'), 'subtotal_cents', 9000, 'shipping_cents', 0,
  'tax_cents', 0, 'total_cents', 9000, 'currency', 'usd',
  'consent', jsonb_build_object('terms', true),
  'items', jsonb_build_array(
    jsonb_build_object('line_no', 1, 'finish', 'holo', 'slab', 'standard', 'quantity', 1, 'unit_price_cents', 4000,
                       'total_cents', 4000, 'title', 'Free art', 'artwork_asset_id', '33333333-3333-3333-3333-333333333333',
                       'artwork', jsonb_build_object('name', 'Free art')),
    jsonb_build_object('line_no', 2, 'finish', 'base', 'slab', 'standard', 'quantity', 1, 'unit_price_cents', 5000,
                       'total_cents', 5000, 'title', 'Taken art', 'artwork_asset_id', '22222222-2222-2222-2222-222222222222',
                       'artwork', jsonb_build_object('name', 'Taken art'))))) into _r;

select pg_temp.assert_true(((select create_order_from_payment from _r)->>'created')::boolean, 'a conflicting paid order is still created');
select pg_temp.assert_true(((select create_order_from_payment from _r)->>'flagged')::boolean, 'and is flagged for review');
select pg_temp.assert_eq((select create_order_from_payment from _r)->'artwork_conflicts'->0->>'reason', 'already_attached', 'the conflict names the reason');
select pg_temp.assert_eq((select count(*)::text from public.order_items where order_id = ((select create_order_from_payment from _r)->>'id')::uuid), '2', 'both lines are written');
select pg_temp.assert_eq((select count(*)::text from public.order_items where order_id = ((select create_order_from_payment from _r)->>'id')::uuid and artwork_asset_id is not null), '1', 'only the free asset is referenced');
select pg_temp.assert_eq((select review_required::text from public.orders where id = ((select create_order_from_payment from _r)->>'id')::uuid), 'true', 'the order is on a review hold');
select pg_temp.assert_eq((select count(*)::text from public.order_events where order_id = ((select create_order_from_payment from _r)->>'id')::uuid and dedupe_key = 'artwork_conflict'), '1', 'a conflict event is recorded');
select pg_temp.assert_eq((select order_id::text from public.artwork_assets where id = '22222222-2222-2222-2222-222222222222'), (select id::text from public.orders where stripe_session_id = 'cs_test_1'), 'the contested asset still belongs to order 1');

-- A retry of the same session is a no-op.
select public.create_order_from_payment(jsonb_build_object(
  'order_number', 'NMO-BBBBBB', 'stripe_session_id', 'cs_test_2', 'email', 'buyer2@example.com',
  'customer_name', 'Buyer Two', 'country', 'us', 'ship_to', jsonb_build_object('line1', '2 Main St'),
  'subtotal_cents', 9000, 'shipping_cents', 0, 'tax_cents', 0, 'total_cents', 9000,
  'consent', jsonb_build_object('terms', true), 'items', jsonb_build_array())) into _r2;
select pg_temp.assert_eq((select create_order_from_payment from _r2)->>'created', 'false', 'a replayed session creates nothing');
select pg_temp.assert_eq((select count(*)::text from public.orders), '2', 'still exactly two orders');

-- An asset that no longer exists is a conflict too, not a rollback.
select public.create_order_from_payment(jsonb_build_object(
  'order_number', 'NMO-CCCCCC', 'lookup_token', 'tok-cccccccccccccccccccccccccccccccc', 'stripe_session_id', 'cs_test_3',
  'email', 'buyer3@example.com', 'customer_name', 'Buyer Three', 'country', 'us',
  'ship_to', jsonb_build_object('line1', '3 Main St'), 'subtotal_cents', 1000, 'shipping_cents', 0,
  'tax_cents', 0, 'total_cents', 1000, 'currency', 'usd', 'consent', jsonb_build_object('terms', true),
  'items', jsonb_build_array(jsonb_build_object(
    'line_no', 1, 'finish', 'base', 'slab', 'standard', 'quantity', 1, 'unit_price_cents', 1000,
    'total_cents', 1000, 'title', 'Vanished', 'artwork_asset_id', '88888888-8888-8888-8888-888888888888',
    'artwork', jsonb_build_object('name', 'Vanished'))))) into _r3;
select pg_temp.assert_eq((select create_order_from_payment from _r3)->'artwork_conflicts'->0->>'reason', 'missing', 'a missing asset is reported as missing');
select pg_temp.assert_eq((select count(*)::text from public.order_items where order_id = ((select create_order_from_payment from _r3)->>'id')::uuid), '1', 'the line is still written from its snapshot');

-- ── 3. Stock holds: one lock key, a TTL above the session length ─────────────
-- `reserve_inventory_for_checkout` (one item) was replaced by `reserve_inventory_for_cart` (a whole
-- cart, all or nothing) in 20261206000000_atomic_cart_holds.sql; `pg_temp.hold` wraps one line.
create or replace function pg_temp.hold(p_session text, p_item uuid, p_quantity integer, p_ttl integer)
returns boolean language sql as $$
  select (public.reserve_inventory_for_cart(
    p_session, jsonb_build_array(jsonb_build_object('item_id', p_item, 'quantity', p_quantity)), p_ttl
  )->>'held')::boolean
$$;

select pg_temp.assert_true(pg_temp.hold('sess-S', '44444444-4444-4444-4444-444444444444', 2, 1450), 'two of two units are held');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '44444444-4444-4444-4444-444444444444'), '2', 'reserved counter moves');
select pg_temp.assert_eq((select (expires_at > now() + interval '1449 minutes')::text from public.inventory_reservations where session_key = 'sess-S' and released_at is null), 'true', 'the 1450-minute TTL is not clipped to 1440');
select pg_temp.assert_eq(pg_temp.hold('sess-T', '44444444-4444-4444-4444-444444444444', 1, 30)::text, 'false', 'a third unit cannot be held');
select pg_temp.assert_true(pg_temp.hold('sess-S', '44444444-4444-4444-4444-444444444444', 1, 30), 'the same attempt may change its quantity');
select pg_temp.assert_eq((select reserved::text from public.inventory_items where id = '44444444-4444-4444-4444-444444444444'), '1', 'the counter follows the new quantity');
select pg_temp.assert_eq((select count(*)::text from public.inventory_reservations where session_key = 'sess-S' and released_at is null), '1', 'one live reservation per (session, item)');

-- Attach to a paid order, commit, then make sure the session release ignores committed rows.
select public.attach_inventory_holds_to_order('sess-S', (select id from public.orders where stripe_session_id = 'cs_test_1'));
select public.commit_order_inventory((select id from public.orders where stripe_session_id = 'cs_test_1'));
select pg_temp.assert_eq((select (stock || '/' || reserved) from public.inventory_items where id = '44444444-4444-4444-4444-444444444444'), '1/0', 'committed units leave the shelf');
select pg_temp.assert_eq(public.release_inventory_holds_for_session('sess-S')::text, '0', 'a committed hold is not released by a session release');
select public.release_order_inventory((select id from public.orders where stripe_session_id = 'cs_test_1'));
select pg_temp.assert_eq((select (stock || '/' || reserved) from public.inventory_items where id = '44444444-4444-4444-4444-444444444444'), '2/0', 'cancelling the order puts committed stock back');

-- An expired hold is swept by the next reservation.
select pg_temp.assert_true(pg_temp.hold('sess-U', '44444444-4444-4444-4444-444444444444', 2, 30), 'hold all stock');
update public.inventory_reservations set expires_at = now() - interval '1 minute' where session_key = 'sess-U';
select pg_temp.assert_true(pg_temp.hold('sess-V', '44444444-4444-4444-4444-444444444444', 1, 30), 'the lapsed hold is swept and the unit is available');

-- ── 4. Waitlist opt-out ─────────────────────────────────────────────────────
insert into public.inventory_waitlist (item_id, email, unsubscribe_token_hash, unsubscribe_token_sealed)
values ('44444444-4444-4444-4444-444444444444', 'waiter@example.com', 'hash-1', 's1.1.abc.def');
select pg_temp.assert_eq((select waitlist_count::text from public.inventory_items where id = '44444444-4444-4444-4444-444444444444'), '1', 'the waitlist counter counts a new signup');
update public.inventory_waitlist set unsubscribed_at = now() where unsubscribe_token_hash = 'hash-1';
select pg_temp.assert_eq((select waitlist_count::text from public.inventory_items where id = '44444444-4444-4444-4444-444444444444'), '0', 'opting out decrements the counter');
select pg_temp.assert_eq((select count(*)::text from public.inventory_waitlist where unsubscribe_token_hash = 'hash-1'), '1', 'the token lookup still finds the opted-out row');

-- ── 5/6. New columns ────────────────────────────────────────────────────────
select pg_temp.assert_eq((select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'email_outbox' and column_name = 'secret'), '1', 'email_outbox.secret exists');
select pg_temp.assert_eq((select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'orders' and column_name in ('dispute_id', 'dispute_status', 'disputed_at', 'refund_failed_at', 'refund_failure_reason')), '5', 'the dispute / failed-refund columns exist');
select pg_temp.assert_eq((select count(*)::text from pg_indexes where schemaname = 'public' and indexname in ('contact_messages_created_idx', 'partnership_inquiries_created_idx', 'orders_dispute_idx', 'inventory_waitlist_unsub_token_idx', 'email_outbox_terminal_idx')), '5', 'the retention / lookup indexes exist');

-- Grants: only service_role may execute the money-touching functions.
select pg_temp.assert_eq((select has_function_privilege('anon', 'public.create_order_from_payment(jsonb)', 'EXECUTE')::text), 'false', 'anon cannot create orders');
select pg_temp.assert_eq((select has_function_privilege('anon', 'public.reserve_artwork_for_session(uuid,text,integer)', 'EXECUTE')::text), 'false', 'anon cannot claim artwork');
select pg_temp.assert_eq((select has_function_privilege('service_role', 'public.reserve_inventory_for_cart(text,jsonb,integer)', 'EXECUTE')::text), 'true', 'service_role can reserve stock');

\echo 'ALL SMOKE TESTS PASSED'

rollback;
