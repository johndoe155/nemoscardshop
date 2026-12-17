-- ─────────────────────────────────────────────────────────────────────────────
-- Transactional email outbox + admin hardening index.
--
-- Why this migration exists
--   • Emails were fire-and-forget: `sendEmail` swallowed failures, and a webhook that saw a
--     `duplicate` outcome (because the status poll had already created the order) sent nothing at
--     all — a paid customer could silently never receive a confirmation. Every transactional email
--     is now written to `email_outbox` inside the flush that follows the mutation, sent by
--     `flushEmailOutbox()`, retried by the cron job, and visible at /admin/messages.
--   • `dedupe_key` is UNIQUE, so the same logical email can never be enqueued twice (webhook replay,
--     double-clicked admin action, cron racing the request path).
-- ─────────────────────────────────────────────────────────────────────────────

do $$ begin
  create type public.email_outbox_status as enum ('pending', 'sent', 'failed', 'skipped');
exception when duplicate_object then null; end $$;

create table if not exists public.email_outbox (
  id              uuid primary key default gen_random_uuid(),
  -- Logical identity of the message ("order_confirmation:NMO-ABC123"). Unique: never sent twice.
  dedupe_key      text not null unique,
  to_email        text not null,
  reply_to        text,
  subject         text not null,
  html            text not null,
  text_body       text not null,
  headers         jsonb,
  kind            text not null default 'transactional',
  status          public.email_outbox_status not null default 'pending',
  attempts        integer not null default 0 check (attempts >= 0),
  max_attempts    integer not null default 5 check (max_attempts > 0),
  last_error      text,
  provider_id     text,
  next_attempt_at timestamptz not null default now(),
  sent_at         timestamptz,
  order_id        uuid references public.orders(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists email_outbox_pending_idx
  on public.email_outbox (next_attempt_at)
  where status = 'pending';
create index if not exists email_outbox_order_idx
  on public.email_outbox (order_id, created_at desc)
  where order_id is not null;
create index if not exists email_outbox_created_idx on public.email_outbox (created_at desc);

drop trigger if exists email_outbox_set_updated_at on public.email_outbox;
create trigger email_outbox_set_updated_at before update on public.email_outbox
  for each row execute function public.set_updated_at();

alter table public.email_outbox enable row level security;

comment on table public.email_outbox is
  'Transactional email outbox. Rows are inserted in the same request as the state change, sent immediately (best effort), and retried by /api/cron/email-retry until max_attempts is reached.';

-- ── 2FA policy ───────────────────────────────────────────────────────────────
-- Owners must have TOTP enabled (enforced at sign-in and surfaced in the admin). Nothing to add
-- to the schema for that, but we make "who has 2FA" cheap to query for the admin screen.
create index if not exists admins_active_role_idx on public.admins (role, is_active);
