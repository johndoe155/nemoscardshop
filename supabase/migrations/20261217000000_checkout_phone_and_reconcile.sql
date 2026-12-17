-- ─────────────────────────────────────────────────────────────────────────────
-- 20261217000000_checkout_phone_and_reconcile.sql
--
-- Two launch blockers, one additive migration (safe on a database that already has
-- 20261203000000_launch_blockers.sql and 20261206000000_atomic_cart_holds.sql).
--
--   1. order phone  — the checkout form collects a phone number and writes it to the Stripe
--                     Customer, but the order is built in the webhook from the Stripe Session, and
--                     the session had phone collection disabled. `customer_details.phone` was
--                     therefore empty and `orders.ship_to.phone` (what the shipping label uses) was
--                     null. The form value is now persisted on the cart so the webhook always has
--                     it; Stripe's own phone field is enabled as well.
--   2. reconcile — the payment reconciliation sweep asks for "sessions that were never turned into an
--                   order", i.e. stripe_session_id IS NOT NULL AND completed_at IS NULL AND not yet
--                   checked. `reconciled_at` is how a settled-or-dead session leaves that work list:
--                   without it, every abandoned cart would be re-asked about Stripe every day for a
--                   week and could crowd a genuinely paid, order-less session out of the batch. The
--                   index matches the sweep's predicate so the daily run does not scan the table.
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.checkout_carts add column if not exists phone text;
alter table public.checkout_carts add column if not exists reconciled_at timestamptz;

comment on column public.checkout_carts.phone is
  'Phone number entered on the shop''s own checkout form. Carried onto the order (and the shipping label) when Stripe returns no customer_details.phone. Pruned with the cart.';
comment on column public.checkout_carts.reconciled_at is
  'Last time the payment reconciliation sweep resolved this cart''s Stripe session (order settled, or session expired and therefore no longer payable). NULL means it is still on the sweep''s work list.';

create index if not exists checkout_carts_reconcile_idx
  on public.checkout_carts (created_at)
  where stripe_session_id is not null and completed_at is null and reconciled_at is null;
