-- ─────────────────────────────────────────────────────────────────────────────
-- Nemo's Card Shop — initial schema
--
-- Apply with:  supabase db push        (or: npm run db:push)
-- Regenerate TS types afterwards:  npm run db:types
--
-- Conventions
--   • money is stored as integer cents, currency in `currency`
--   • emails are stored lower-case (CHECK-enforced on orders) so lookups are exact
--   • Row Level Security is enabled on every table with NO policies: anon/authenticated
--     roles are denied by default; only the service-role key (server-only) can read/write.
--     If the Supabase client is ever used from the browser, add explicit policies first.
-- ─────────────────────────────────────────────────────────────────────────────

create extension if not exists pgcrypto;

-- ── Enums ────────────────────────────────────────────────────────────────────
do $$ begin
  create type public.order_status as enum ('received', 'in_design', 'in_production', 'shipped', 'delivered', 'cancelled');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.payment_status as enum ('paid', 'refunded', 'partially_refunded', 'failed');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.event_source as enum ('system', 'admin', 'carrier', 'stripe');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.artwork_source as enum ('upload', 'nft');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.artwork_status as enum ('pending', 'attached', 'orphaned');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.inquiry_status as enum ('new', 'contacted', 'quoted', 'won', 'lost');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.subscriber_status as enum ('pending', 'confirmed', 'unsubscribed');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.message_status as enum ('new', 'read', 'answered', 'archived');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.admin_role as enum ('owner', 'staff');
exception when duplicate_object then null; end $$;

-- ── updated_at trigger ───────────────────────────────────────────────────────
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ── Orders ───────────────────────────────────────────────────────────────────
create table if not exists public.orders (
  id                       uuid primary key default gen_random_uuid(),
  -- Non-guessable: NMO- + 6 Crockford-base32 chars (see src/lib/tokens.ts)
  order_number             text not null unique check (order_number ~ '^NMO-[0-9A-HJKMNP-TV-Z]{6}$'),
  -- Capability token for the tracking link in emails (alternative to email for lookup)
  lookup_token             text not null unique check (length(lookup_token) >= 32),
  status                   public.order_status not null default 'received',
  payment_status           public.payment_status not null default 'paid',
  email                    text not null check (email = lower(email)),
  customer_name            text not null,
  phone                    text,
  ship_to                  jsonb not null,
  country                  char(2) not null check (country = upper(country) and length(country) = 2),
  subtotal_cents           integer not null check (subtotal_cents >= 0),
  shipping_cents           integer not null default 0 check (shipping_cents >= 0),
  tax_cents                integer not null default 0 check (tax_cents >= 0),
  total_cents              integer not null check (total_cents >= 0),
  currency                 text not null default 'usd',
  stripe_session_id        text unique,
  stripe_payment_intent_id text unique,
  stripe_charge_id         text,
  shipping_carrier         text,
  tracking_number          text,
  tracking_url             text,
  notes                    text,
  production_due_at        timestamptz,
  shipped_at               timestamptz,
  delivered_at             timestamptz,
  -- { terms: true, ip: true, refundPolicy: true, acceptedAt, policyVersion, ipHash }
  consent                  jsonb not null,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now()
);
create index if not exists orders_status_idx        on public.orders (status);
create index if not exists orders_created_at_idx    on public.orders (created_at desc);
create index if not exists orders_email_idx         on public.orders (email);
create index if not exists orders_tracking_idx      on public.orders (tracking_number) where tracking_number is not null;
drop trigger if exists orders_set_updated_at on public.orders;
create trigger orders_set_updated_at before update on public.orders
  for each row execute function public.set_updated_at();

create table if not exists public.order_items (
  id                uuid primary key default gen_random_uuid(),
  order_id          uuid not null references public.orders(id) on delete cascade,
  line_no           integer not null check (line_no > 0),
  finish            text not null check (finish in ('base', 'holo', 'sparkle', 'cracked-ice', 'star')),
  sub_finish        text check (sub_finish in ('plain', 'silver', 'gold')),
  slab              text not null check (slab in ('standard', 'premium', 'vault')),
  quantity          integer not null check (quantity between 1 and 500),
  unit_price_cents  integer not null check (unit_price_cents >= 0),
  total_cents       integer not null check (total_cents >= 0),
  title             text not null,
  artwork_asset_id  uuid,
  -- Snapshot of the artwork reference at order time (storage path, NFT contract/token, name)
  artwork           jsonb,
  unique (order_id, line_no)
);
create index if not exists order_items_order_idx on public.order_items (order_id);
create index if not exists order_items_artwork_idx on public.order_items (artwork_asset_id) where artwork_asset_id is not null;

create table if not exists public.order_events (
  id              uuid primary key default gen_random_uuid(),
  order_id        uuid not null references public.orders(id) on delete cascade,
  -- received | in_design | in_production | shipped | delivered | cancelled | refunded | payment_failed
  -- | in_transit | out_for_delivery | exception | note
  type            text not null,
  label           text,
  description     text,
  source          public.event_source not null default 'system',
  actor_admin_id  uuid,
  carrier_status  text,
  -- Idempotency key: unique per order, so webhook retries never duplicate a timeline entry
  dedupe_key      text not null,
  metadata        jsonb,
  occurred_at     timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  unique (order_id, dedupe_key)
);
create index if not exists order_events_order_idx on public.order_events (order_id, occurred_at);

-- ── Artwork ──────────────────────────────────────────────────────────────────
create table if not exists public.artwork_assets (
  id                uuid primary key default gen_random_uuid(),
  storage_bucket    text not null,
  storage_path      text not null,
  original_filename text,
  content_type      text,
  size_bytes        integer,
  source_kind       public.artwork_source not null,
  source_url        text,
  nft_contract      text,
  nft_token_id      text,
  nft_collection    text,
  nft_name          text,
  status            public.artwork_status not null default 'pending',
  order_id          uuid,
  created_at        timestamptz not null default now(),
  unique (storage_bucket, storage_path)
);
create index if not exists artwork_assets_order_idx on public.artwork_assets (order_id) where order_id is not null;

alter table public.order_items
  drop constraint if exists order_items_artwork_asset_id_fkey;
alter table public.order_items
  add constraint order_items_artwork_asset_id_fkey foreign key (artwork_asset_id) references public.artwork_assets(id) on delete set null;

alter table public.artwork_assets
  drop constraint if exists artwork_assets_order_id_fkey;
alter table public.artwork_assets
  add constraint artwork_assets_order_id_fkey foreign key (order_id) references public.orders(id) on delete set null;

-- ── Partnership inquiries ────────────────────────────────────────────────────
create table if not exists public.partnership_inquiries (
  id              uuid primary key default gen_random_uuid(),
  project_name    text not null,
  collection_size text not null,
  intended_use    text not null,
  budget_range    text not null,
  timeline        text not null,
  collection_link text,
  email           text not null check (email = lower(email)),
  x_handle        text,
  message         text,
  status          public.inquiry_status not null default 'new',
  notes           text,
  ip_hash         text,
  user_agent      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists partnership_inquiries_status_idx on public.partnership_inquiries (status, created_at desc);
drop trigger if exists partnership_inquiries_set_updated_at on public.partnership_inquiries;
create trigger partnership_inquiries_set_updated_at before update on public.partnership_inquiries
  for each row execute function public.set_updated_at();

-- ── Newsletter (double opt-in) ───────────────────────────────────────────────
create table if not exists public.email_subscribers (
  id                     uuid primary key default gen_random_uuid(),
  email                  text not null unique check (email = lower(email)),
  status                 public.subscriber_status not null default 'pending',
  -- SHA-256 of the raw token that is emailed; the raw token is never stored
  confirm_token_hash     text,
  confirm_token_expires_at timestamptz,
  confirmed_at           timestamptz,
  unsubscribed_at        timestamptz,
  consent_source         text,
  consent_ip_hash        text,
  consent_user_agent     text,
  provider               text,
  provider_synced_at     timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);
create index if not exists email_subscribers_token_idx on public.email_subscribers (confirm_token_hash) where confirm_token_hash is not null;
drop trigger if exists email_subscribers_set_updated_at on public.email_subscribers;
create trigger email_subscribers_set_updated_at before update on public.email_subscribers
  for each row execute function public.set_updated_at();

-- ── Contact ──────────────────────────────────────────────────────────────────
create table if not exists public.contact_messages (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  email        text not null check (email = lower(email)),
  order_number text,
  subject      text,
  message      text not null,
  status       public.message_status not null default 'new',
  notes        text,
  ip_hash      text,
  user_agent   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists contact_messages_status_idx on public.contact_messages (status, created_at desc);
drop trigger if exists contact_messages_set_updated_at on public.contact_messages;
create trigger contact_messages_set_updated_at before update on public.contact_messages
  for each row execute function public.set_updated_at();

-- ── Gallery (finished-card photos managed from /admin/gallery) ───────────────
create table if not exists public.gallery_items (
  id            uuid primary key default gen_random_uuid(),
  title         text not null,
  collection    text not null,
  finish        text not null check (finish in ('base', 'holo', 'sparkle', 'cracked-ice', 'star')),
  sub_finish    text check (sub_finish in ('plain', 'silver', 'gold')),
  type          text not null check (type in ('1/1', 'batch')),
  media_kind    text not null check (media_kind in ('image', 'video')),
  storage_bucket text,
  storage_path  text,
  -- For media hosted outside the bucket (e.g. the seeded static /gallery/*.jpg photos)
  media_url     text,
  poster_path   text,
  quote         text,
  commissioner  text,
  price_label   text,
  year          integer,
  published     boolean not null default true,
  sort_order    integer not null default 0,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (storage_path is not null or media_url is not null)
);
create index if not exists gallery_items_published_idx on public.gallery_items (published, sort_order);
drop trigger if exists gallery_items_set_updated_at on public.gallery_items;
create trigger gallery_items_set_updated_at before update on public.gallery_items
  for each row execute function public.set_updated_at();

-- ── Inventory (drops / shop items) ───────────────────────────────────────────
create table if not exists public.inventory_items (
  id              uuid primary key default gen_random_uuid(),
  sku             text not null unique check (sku = upper(sku)),
  title           text not null,
  stock           integer not null default 0 check (stock >= 0),
  reserved        integer not null default 0 check (reserved >= 0),
  price_cents     integer not null default 0 check (price_cents >= 0),
  published       boolean not null default true,
  waitlist_open   boolean not null default false,
  waitlist_count  integer not null default 0 check (waitlist_count >= 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
drop trigger if exists inventory_items_set_updated_at on public.inventory_items;
create trigger inventory_items_set_updated_at before update on public.inventory_items
  for each row execute function public.set_updated_at();

-- ── Admins + magic-link tokens ───────────────────────────────────────────────
create table if not exists public.admins (
  id               uuid primary key default gen_random_uuid(),
  email            text not null unique check (email = lower(email)),
  display_name     text not null default '',
  role             public.admin_role not null default 'staff',
  is_active        boolean not null default true,
  -- AES-256-GCM encrypted TOTP secret (key derived from SESSION_SECRET). Never logged.
  totp_secret_enc  text,
  totp_enabled     boolean not null default false,
  last_login_at    timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
drop trigger if exists admins_set_updated_at on public.admins;
create trigger admins_set_updated_at before update on public.admins
  for each row execute function public.set_updated_at();

create table if not exists public.admin_login_tokens (
  id           uuid primary key default gen_random_uuid(),
  admin_id     uuid not null references public.admins(id) on delete cascade,
  token_hash   text not null unique,
  kind         text not null default 'magic_link' check (kind = 'magic_link'),
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  ip_hash      text,
  created_at   timestamptz not null default now()
);
create index if not exists admin_login_tokens_admin_idx on public.admin_login_tokens (admin_id, created_at desc);

-- ── Audit trail ──────────────────────────────────────────────────────────────
create table if not exists public.audit_logs (
  id              uuid primary key default gen_random_uuid(),
  actor_admin_id  uuid,
  actor_email     text,
  action          text not null,
  entity_type     text not null,
  entity_id       text not null,
  entity_label    text,
  before          jsonb,
  after           jsonb,
  ip_hash         text,
  created_at      timestamptz not null default now()
);
create index if not exists audit_logs_entity_idx on public.audit_logs (entity_type, entity_id, created_at desc);
create index if not exists audit_logs_created_idx on public.audit_logs (created_at desc);

-- ── Shop settings (singleton row id = 1) ─────────────────────────────────────
create table if not exists public.shop_settings (
  id                            integer primary key check (id = 1),
  production_days_min           integer not null default 7 check (production_days_min >= 0),
  production_days_max           integer not null default 12 check (production_days_max > 0),
  partnership_response_hours    integer not null default 48 check (partnership_response_hours > 0),
  support_email                 text not null default 'support@nemoscardshop.us',
  free_shipping_countries       text[] not null default array['US'],
  international_shipping_cents  integer not null default 1500 check (international_shipping_cents >= 0),
  updated_at                    timestamptz not null default now(),
  check (production_days_min <= production_days_max)
);
drop trigger if exists shop_settings_set_updated_at on public.shop_settings;
create trigger shop_settings_set_updated_at before update on public.shop_settings
  for each row execute function public.set_updated_at();

insert into public.shop_settings
  (id, production_days_min, production_days_max, partnership_response_hours, support_email, free_shipping_countries, international_shipping_cents)
values
  (1, 7, 12, 48, 'support@nemoscardshop.us', array['US'], 1500)
on conflict (id) do nothing;

-- ── Row Level Security: enabled everywhere, no policies = deny all but service role ──
alter table public.orders                 enable row level security;
alter table public.order_items            enable row level security;
alter table public.order_events           enable row level security;
alter table public.artwork_assets         enable row level security;
alter table public.partnership_inquiries  enable row level security;
alter table public.email_subscribers      enable row level security;
alter table public.contact_messages       enable row level security;
alter table public.gallery_items          enable row level security;
alter table public.inventory_items        enable row level security;
alter table public.admins                 enable row level security;
alter table public.admin_login_tokens     enable row level security;
alter table public.audit_logs             enable row level security;
alter table public.shop_settings          enable row level security;

-- ── RPC: atomic, idempotent order creation (called only by the Stripe webhook path) ──
-- p_payload shape: see `PaidOrderPayload` in src/lib/db/orders.ts.
-- Returns jsonb { "id": uuid, "created": boolean }. A retried webhook (same stripe_session_id)
-- returns the existing order with created = false — no duplicate rows, ever.
create or replace function public.create_order_from_payment(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id  uuid;
  v_item      jsonb;
  v_num       text := p_payload->>'order_number';
  v_token     text := p_payload->>'lookup_token';
begin
  if p_payload->>'stripe_session_id' is not null then
    select id into v_order_id from public.orders where stripe_session_id = p_payload->>'stripe_session_id';
  end if;
  if v_order_id is null and v_num is not null then
    select id into v_order_id from public.orders where order_number = v_num;
  end if;
  if v_order_id is not null then
    return jsonb_build_object('id', v_order_id, 'created', false);
  end if;

  if v_token is null or v_token = '' then
    v_token := encode(gen_random_bytes(24), 'hex');
  end if;

  insert into public.orders (
    order_number, lookup_token, status, payment_status,
    email, customer_name, phone, ship_to, country,
    subtotal_cents, shipping_cents, tax_cents, total_cents, currency,
    stripe_session_id, stripe_payment_intent_id, stripe_charge_id,
    shipping_carrier, tracking_number, tracking_url,
    production_due_at, consent
  ) values (
    v_num, v_token, 'received', 'paid',
    lower(p_payload->>'email'), p_payload->>'customer_name', nullif(p_payload->>'phone', ''),
    p_payload->'ship_to', upper(p_payload->>'country'),
    (p_payload->>'subtotal_cents')::int, (p_payload->>'shipping_cents')::int,
    coalesce(nullif(p_payload->>'tax_cents', '')::int, 0), (p_payload->>'total_cents')::int,
    coalesce(p_payload->>'currency', 'usd'),
    nullif(p_payload->>'stripe_session_id', ''), nullif(p_payload->>'stripe_payment_intent_id', ''), nullif(p_payload->>'stripe_charge_id', ''),
    nullif(p_payload->>'shipping_carrier', ''), nullif(p_payload->>'tracking_number', ''), nullif(p_payload->>'tracking_url', ''),
    nullif(p_payload->>'production_due_at', '')::timestamptz,
    p_payload->'consent'
  )
  returning id into v_order_id;

  for v_item in select * from jsonb_array_elements(coalesce(p_payload->'items', '[]'::jsonb)) loop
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
      nullif(v_item->>'artwork_asset_id', '')::uuid,
      v_item->'artwork'
    );

    if nullif(v_item->>'artwork_asset_id', '') is not null then
      update public.artwork_assets
         set order_id = v_order_id, status = 'attached'
       where id = (v_item->>'artwork_asset_id')::uuid;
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

revoke all on function public.create_order_from_payment(jsonb) from anon, authenticated;
grant execute on function public.create_order_from_payment(jsonb) to service_role;
