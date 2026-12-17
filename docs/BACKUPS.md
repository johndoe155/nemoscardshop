# Database Backup & Disaster Recovery Guide

This document outlines the backup policy, retention schedule, point-in-time recovery (PITR), and disaster recovery procedures for Nemo's Card Shop Postgres database (Supabase) and encrypted artwork asset storage.

---

## 1. Automated Backups & PITR

All database tables (orders, order items, events, audit logs, inquiries, messages, settings, newsletter subscribers) are hosted on managed PostgreSQL with high availability.

### Supabase Managed Backups — verify, do not assume

What Supabase backs up, how long it keeps it, and whether point-in-time recovery exists at all
depend on the project's **plan** and on **add-ons**, and they change. Nothing in this repository can
see or enforce any of it, so treat the following as questions to answer in the dashboard, not as
facts about your deployment:

| Question | Where to look | What this repo assumes |
| --- | --- | --- |
| Are daily snapshots taken, and how long are they kept? | Dashboard → Database → Backups | Nothing. A restore point older than the retention window does not exist. |
| Is Point-in-Time Recovery enabled, and what is its window? | Dashboard → Database → Point-in-time recovery (it is an add-on on some plans) | Nothing. Without PITR the finest-grained recovery is the last snapshot. |
| Are there monthly / long-term archives? | Dashboard → Database → Backups (and the plan page) | Nothing. If tax or accounting needs a 12-month archive and the plan does not provide one, the `pg_dump` runbook in section 2 is the only thing producing it — schedule it. |

Record the answers here when you have checked them, and re-check after any plan change:

```
Plan:                         Checked on (UTC):
Daily snapshots / retention:  
PITR enabled / window:        
Long-term archive:            
```

If the answer to PITR is "no" or "unknown", set up the scheduled `pg_dump` below **before** launch:
managed snapshots alone mean that a mistake discovered on Monday can only be undone to a point up to
24 hours old.

## 2. Manual Backup Runbook (CLI / pg_dump)

For offline cold storage or migration between environments, run `pg_dump` via a secure runner with read-only database credentials.

### Export Database Schema & Data
```bash
# Set your production database connection string
export DATABASE_URL="postgresql://postgres:[PASSWORD]@[HOST]:5432/postgres"

# Create timestamped encrypted compressed dump
DATE=$(date +%Y%m%d_%H%M%S)
pg_dump "$DATABASE_URL" \
  --format=custom \
  --no-owner \
  --no-privileges \
  --file="nshop_backup_${DATE}.dump"
```

### Export Specific Tables
```bash
# Backup only financial and order records
pg_dump "$DATABASE_URL" \
  --table=orders \
  --table=order_items \
  --table=order_events \
  --table=audit_logs \
  --format=custom \
  --file="nshop_orders_${DATE}.dump"
```

---

## 3. Restoration Runbook

### Restore from Custom Dump (`.dump`)
```bash
# Restore into target database
pg_restore \
  --clean \
  --if-exists \
  --no-owner \
  --no-privileges \
  --dbname="$DATABASE_URL" \
  nshop_backup_YYYYMMDD_HHMMSS.dump
```

### Emergency Verification Checklist Post-Restore
1. Verify every migration has been applied. There is no `supabase/config.toml` in this repository, so
   `supabase migration list` only works after you link the CLI to the project
   (`supabase link --project-ref <ref>`, needs the database password). The check that needs nothing
   but `psql` and a connection string:
   ```bash
   psql "$DATABASE_URL" -At -c \
     "select version from supabase_migrations.schema_migrations order by version;"
   ```
   Every file in `supabase/migrations/` must appear, from `20261129000000_init.sql` through the
   latest (`20261206000000_atomic_cart_holds.sql`). A restore that stops at the init migration is
   missing the order lifecycle, inventory, outbox and webhook-claim tables; one that stops before
   `launch_blockers` is missing checkout-time stock holds, `checkout_carts`, revocable admin
   sessions, TOTP replay protection, outbox claim leases and the signed-upload ledger; one that stops
   before `launch_blockers_round2` is missing the atomic artwork claim, the order review/conflict
   columns, dispute and refund-failure tracking, waitlist opt-out tokens and the sealed-secret column
   on the outbox; one that stops before `atomic_cart_holds` still has the per-line
   `reserve_inventory_for_checkout` and no `reserve_inventory_for_cart`, no
   `release_inventory_holds_for_session` / `release_reserved_units`, and no
   `checkout_carts.return_token_sealed` — the app will fail at runtime rather than degrade quietly.
   The full order is: `init` → `artwork_provenance` → `site_content` → `orders_lifecycle` →
   `inventory_and_media` → `email_outbox` → `newsletter_unsubscribe` → `admin_access` →
   `webhook_events` → `launch_blockers` → `waitlist_restock` → `launch_blockers_round2` →
   `atomic_cart_holds`.
   If the restore is a `pg_restore` of a dump taken by section 2, the migration history travels with
   the dump; if it is a Supabase snapshot/PITR restore it is already correct. A restore into an empty
   database needs `supabase db push` (or `psql -f` over the files in order) first.
2. Confirm Row-Level Security (RLS) remains enabled on all tables:
   ```sql
   SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public';
   ```
3. Test public order lookup rate-limiting: verify `order_events` and `orders` join correctly.
4. Test Stripe webhook idempotency: replay the same `checkout.session.completed` event twice
   (`stripe events resend <evt_id>`). The second delivery must answer `{ "duplicate": true }` and
   create no second order — `stripe_webhook_events` holds the claim.
5. Confirm no order is stuck unpaid with money taken: `select order_number, payment_status from
   orders where payment_status <> 'paid' and stripe_session_id is not null order by created_at desc limit 20;`

---

## 4. Storage Bucket Backup & Asset Mirroring

Customer artwork submitted through the Forge lives in **Supabase Storage**, not in S3. The bucket
names are configuration, not constants, and the ones this deployment actually uses are:

| Bucket | Env var | Default | Visibility | Contents |
| --- | --- | --- | --- | --- |
| Customer artwork | `SUPABASE_ARTWORK_BUCKET` | `customer-artwork` | **private** (signed URLs only) | originals uploaded in the Forge |
| Gallery | `SUPABASE_GALLERY_BUCKET` | `gallery-media` | public | published slab photos/videos + posters |
| Site media | `SUPABASE_SITE_MEDIA_BUCKET` | `site-media` | public | logos, OG card, mascot frames, hero media |

(The previous version of this document named `artwork-private` / `nshop-artwork-*` buckets and an
`aws s3 sync` against them. Those buckets do not exist, and Supabase Storage has no `aws s3`
endpoint — anyone following that runbook would have "verified" a backup pipeline that never ran.)

* **Cross-region replication:** *not enabled by default.* It requires a Supabase project on a paid
  plan with the Storage replication add-on; enable it in the dashboard and record the date here.
* **Off-site copy** (works today, no AWS account needed): Supabase Storage exposes an S3-compatible
  endpoint, so an Rclone job against it is the portable option.
  ```bash
  # rclone.conf:
  #   [supabase]
  #   type = s3
  #   provider = Other
  #   access_key_id = <project-ref>
  #   secret_access_key = <service-role-key>
  #   endpoint = https://<project-ref>.supabase.co/storage/v1/s3
  #   region = <project region>
  rclone sync supabase:$SUPABASE_ARTWORK_BUCKET s3remote:nshop-artwork-cold --s3-sse aws:kms
  rclone sync supabase:$SUPABASE_GALLERY_BUCKET s3remote:nshop-gallery-cold
  ```
* **What is worth backing up:** the *gallery* and *site-media* buckets (they are the shop's
  content). Customer artwork is deliberately **not** archived: the privacy policy promises it is
  deleted 90 days after the order completes, so keeping an off-site copy would contradict the
  published policy *and* create a second place to breach.
* **Retention of customer artwork** is enforced in code, not by hand: `orders.artwork_purge_after`
  is stamped 90 days after the order becomes terminal (`ARTWORK_RETENTION_DAYS`), and
  `GET /api/cron/retention` (run daily as part of `/api/cron/daily`, guarded by `CRON_SECRET`) queues the storage object for
  deletion. The same job sweeps uploads that never became an order after
  `ORPHAN_UPLOAD_TTL_HOURS` (default **24 h**, see `.env.example`) — both Forge artwork that was
  never attached to an order and signed-upload URLs that were minted but never registered — and
  retries any failed object deletion with exponential backoff, so a Storage outage cannot silently
  leave customer files behind.
* **Erasure requests** (DSAR delete) go through the same queue, so the object is gone even if
  Storage is briefly unavailable.
