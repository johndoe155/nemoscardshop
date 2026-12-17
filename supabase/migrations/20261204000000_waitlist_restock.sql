-- ─────────────────────────────────────────────────────────────────────────────
-- Waitlist restock announcements
--
-- The waitlist has always promised "we'll email you the moment it's back". Nothing
-- ever did: `markWaitlistNotified` had no callers, no restock sweep existed, and a
-- row's only state was "notified_at is null" — which cannot distinguish "never
-- told" from "told about the last restock, then sold out again".
--
-- Three additions:
--   1. `notified_kind`  — WHAT the row was told (confirmation vs back-in-stock).
--   2. `last_sold_out_at` — when the item last went sold out, so a restock knows who
--      is still waiting (anyone notified BEFORE the last sell-out re-joined since).
--   3. an unsubscribed flag — a restock email is marketing-adjacent; it must be
--      possible to opt out without deleting the row (which would let a re-signup
--      resurrect the address).
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.inventory_waitlist
  add column if not exists notified_kind text,
  add column if not exists unsubscribed_at timestamptz;

alter table public.inventory_items
  add column if not exists last_sold_out_at timestamptz;

-- The sweep reads "who is still waiting for this item" — never-notified, or notified
-- before the item last sold out. Both halves are covered by (item_id, notified_at).
create index if not exists inventory_waitlist_pending_idx
  on public.inventory_waitlist (item_id, notified_at);

comment on column public.inventory_waitlist.notified_kind is
  'confirmation | back_in_stock — what the last email about this row said.';
comment on column public.inventory_items.last_sold_out_at is
  'When stock last reached zero (set by the stock write path); the clock waitlist re-announcements are keyed on.';

-- Record the sell-out moment whenever stock falls to zero, whatever wrote the stock.
create or replace function public.touch_inventory_sold_out()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.stock = 0 and (old.stock is null or old.stock > 0) then
    new.last_sold_out_at := now();
  end if;
  return new;
end $$;

drop trigger if exists inventory_items_sold_out on public.inventory_items;
create trigger inventory_items_sold_out
  before update of stock on public.inventory_items
  for each row execute function public.touch_inventory_sold_out();
