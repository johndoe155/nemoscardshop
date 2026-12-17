-- ─────────────────────────────────────────────────────────────────────────────
-- 20261201000007_webhook_events.sql
--
-- Stripe webhook replay protection as a TABLE (P0-5 adjacent, P2-18/P2-25).
--
-- Idempotency used to live only in the orders table (unique `stripe_session_id`). That covered the
-- happy path but not the edges: a replayed `charge.refunded`, a `checkout.session.expired` for a
-- session that never created an order, and two webhook deliveries racing each other all fell
-- through to code paths with no dedupe record — which is how the same refund produced two timeline
-- events and how a concurrent delivery could 500 on a unique violation.
--
-- This table is the durable record of "we have processed event X". Insert-first (ON CONFLICT DO
-- NOTHING) is the claim: whoever inserts the row owns the processing, everybody else returns 200
-- without doing anything. That makes the handler exactly-once even under concurrent delivery, and
-- it costs one round trip.
-- ─────────────────────────────────────────────────────────────────────────────

create table if not exists public.stripe_webhook_events (
  id            text primary key,             -- Stripe event id (`evt_…`)
  type          text not null,
  api_version   text,
  -- 'processing' while a handler owns it; 'done' / 'failed' after. A long-stuck 'processing' row is
  -- recoverable (see `claimStripeEvent`) rather than blocking replays for ever.
  status        text not null default 'processing' check (status in ('processing', 'done', 'failed')),
  attempts      integer not null default 1 check (attempts >= 0),
  last_error    text,
  object_id     text,                         -- session / payment_intent / charge id, for forensics
  received_at   timestamptz not null default now(),
  processed_at  timestamptz
);

create index if not exists stripe_webhook_events_received_idx
  on public.stripe_webhook_events (received_at desc);
create index if not exists stripe_webhook_events_object_idx
  on public.stripe_webhook_events (object_id) where object_id is not null;
-- Recover stale claims: a lambda that died mid-handler must not block the retry for ever.
create index if not exists stripe_webhook_events_processing_idx
  on public.stripe_webhook_events (received_at) where status = 'processing';

alter table public.stripe_webhook_events enable row level security;

comment on table public.stripe_webhook_events is
  'Exactly-once claim table for Stripe webhook deliveries. Insert-first (ON CONFLICT DO NOTHING) decides who processes an event; pruned after 60 days by /api/cron/maintenance.';

-- Atomic claim. Returns true when THIS caller inserted the row and therefore owns the work.
-- A row stuck in 'processing' for more than 10 minutes is treated as abandoned and reclaimed, so a
-- crashed function doesn't permanently swallow an event (the handler is idempotent by design).
create or replace function public.claim_stripe_event(p_event_id text, p_type text, p_api_version text default null, p_object_id text default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  inserted boolean;
begin
  insert into public.stripe_webhook_events (id, type, api_version, object_id, status, attempts)
  values (p_event_id, p_type, p_api_version, p_object_id, 'processing', 1)
  on conflict (id) do nothing;

  inserted := found;

  if inserted then
    return true;
  end if;

  -- Already known: only re-claim if the previous attempt was abandoned or failed.
  update public.stripe_webhook_events
     set status = 'processing',
         attempts = attempts + 1,
         last_error = null
   where id = p_event_id
     and (status = 'failed' or (status = 'processing' and received_at < now() - interval '10 minutes'));

  return found;
end;
$$;

revoke all on function public.claim_stripe_event(text, text, text, text) from public;
grant execute on function public.claim_stripe_event(text, text, text, text) to service_role;

create or replace function public.finish_stripe_event(p_event_id text, p_ok boolean, p_error text default null)
returns void
language sql
security definer
set search_path = public
as $$
  update public.stripe_webhook_events
     set status = case when p_ok then 'done' else 'failed' end,
         processed_at = now(),
         last_error = case when p_ok then null else left(coalesce(p_error, 'unknown'), 1000) end
   where id = p_event_id;
$$;

revoke all on function public.finish_stripe_event(text, boolean, text) from public;
grant execute on function public.finish_stripe_event(text, boolean, text) to service_role;
