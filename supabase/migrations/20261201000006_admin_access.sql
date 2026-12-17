-- ─────────────────────────────────────────────────────────────────────────────
-- 20261201000006_admin_access.sql
--
-- Admin access hardening (P0-4, P1-8, P1-16).
--
-- 1. `admins.role` is the authority for privileged actions. Everything money- or PII-shaped
--    (refunds, settings, exports, deleting content, managing admins) is owner-only, enforced in
--    the API layer (`requireOwnerApi`). This migration adds the guardrails the database can hold
--    on its own:
--      • at most one active owner may be removed by accident — the LAST active owner cannot be
--        deactivated or demoted, which is how a shop locks itself out of `/admin`;
--      • `admins.email` is unique case-insensitively, so `Nemo@…` and `nemo@…` can't both exist
--        (the magic-link lookup lowercases, so a second row would be unreachable but still pass
--        `listAdmins`);
--      • `updated_at` is maintained by trigger rather than trusted from the client.
--
-- 2. A **separate** encryption key for TOTP secrets (`TOTP_ENCRYPTION_KEY`) is introduced by
--    `src/lib/auth/totp.ts`. Rotating SESSION_SECRET used to invalidate every session *and* make
--    every stored second factor undecryptable, locking all admins out permanently. Secrets are
--    now written with a key-version prefix and can be rotated without logging anyone out; this
--    column records which version encrypted the stored secret so a rotation can be completed
--    lazily (re-encrypt on the admin's next successful sign-in).
-- ─────────────────────────────────────────────────────────────────────────────

alter table public.admins
  add column if not exists totp_key_version text;

comment on column public.admins.totp_key_version is
  'Key version used to encrypt totp_secret_enc (see src/lib/auth/totp.ts). NULL for rows written before the separate TOTP key existed; those are re-encrypted on next successful sign-in.';

-- Case-insensitive uniqueness for the admin allowlist.
create unique index if not exists admins_email_lower_idx on public.admins (lower(email));

-- Self-maintaining timestamps.
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists admins_touch_updated_at on public.admins;
create trigger admins_touch_updated_at
  before update on public.admins
  for each row execute function public.touch_updated_at();

-- ── Never leave the shop ownerless ───────────────────────────────────────────
-- Deactivating, demoting or deleting the last active owner would make settings, refunds and admin
-- management permanently unreachable (there is no self-service recovery path). The database
-- refuses it, so no script, route or dashboard edit can do it either.
create or replace function public.admins_keep_an_owner()
returns trigger
language plpgsql
as $$
declare
  remaining_active_owners integer;
begin
  if tg_op = 'DELETE' then
    if old.role = 'owner' and old.is_active then
      select count(*) into remaining_active_owners
        from public.admins
       where role = 'owner' and is_active and id <> old.id;
      if remaining_active_owners = 0 then
        raise exception 'Cannot delete the last active owner (%). Promote another admin to owner first.', old.email
          using errcode = 'check_violation';
      end if;
    end if;
    return old;
  end if;

  -- UPDATE: only care when this row stops being an active owner.
  if old.role = 'owner' and old.is_active
     and (new.role <> 'owner' or new.is_active = false) then
    select count(*) into remaining_active_owners
      from public.admins
     where role = 'owner' and is_active and id <> old.id;
    if remaining_active_owners = 0 then
      raise exception 'Cannot remove the last active owner (%). Promote another admin to owner first.', old.email
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists admins_keep_an_owner on public.admins;
create trigger admins_keep_an_owner
  before update or delete on public.admins
  for each row execute function public.admins_keep_an_owner();

-- ── Admin access audit view ──────────────────────────────────────────────────
-- Convenience for the audit screen: the admin allowlist without any secret material. `select *`
-- on `admins` (which is what `/api/admin/settings` used to return) exposes `totp_secret_enc`; the
-- app now selects explicit columns, and this view is the safe shape for reporting.
create or replace view public.admin_directory
with (security_invoker = true) as
select
  id,
  email,
  display_name,
  role,
  is_active,
  totp_enabled,
  totp_key_version,
  last_login_at,
  created_at,
  updated_at
from public.admins;

comment on view public.admin_directory is
  'Admin allowlist WITHOUT secret material. Never select totp_secret_enc into an API response.';
