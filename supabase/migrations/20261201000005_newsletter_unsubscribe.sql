-- ─────────────────────────────────────────────────────────────────────────────
-- Newsletter: a real unsubscribe token, separate from the confirmation token.
--
-- Why this migration exists
--   • The confirmation email's "unsubscribe" link pointed at /newsletter/confirm?unsubscribe=1, and
--     that endpoint CONFIRMED the subscriber — the exact opposite of what the link said. That is a
--     CAN-SPAM / GDPR failure, not a bug.
--   • Consent records must survive the confirmation token being rotated: a confirmed subscriber's
--     confirmation hash is cleared on confirmation, so there was nothing stable to unsubscribe with.
--
-- `unsubscribe_token_hash` is minted on first subscribe and KEPT for the life of the subscriber.
-- The raw token only ever exists in emails; the database stores the SHA-256. Unsubscribing clears
-- nothing (we must be able to honour repeat clicks and keep the suppression record).
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.email_subscribers
  add column if not exists unsubscribe_token_hash text,
  add column if not exists unsubscribe_source     text,
  -- Set when the provider sync fails so the retry job knows what still has to be pushed.
  add column if not exists provider_sync_error    text;

create unique index if not exists email_subscribers_unsub_token_idx
  on public.email_subscribers (unsubscribe_token_hash)
  where unsubscribe_token_hash is not null;

create index if not exists email_subscribers_status_idx
  on public.email_subscribers (status, created_at desc);

comment on column public.email_subscribers.unsubscribe_token_hash is
  'SHA-256 of the long-lived unsubscribe token embedded in every newsletter email. Never cleared.';
