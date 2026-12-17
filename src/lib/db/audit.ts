import "server-only";
import { db, DbError } from "./client";
import type { AdminRow, AuditLogRow } from "./database.types";

/** Everything the audit trail can be about. Also the filter list on /admin/audit. */
export const AUDIT_ENTITY_TYPES = [
  "order",
  "order_label",
  "inquiry",
  "message",
  "gallery_item",
  "marquee_card",
  "inventory_item",
  "settings",
  "admin",
  "admin_user",
  "refund",
  "site_claim",
  "site_media",
  "subscriber",
  "email_outbox",
  "artwork",
  "data_request",
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

export interface AuditInput {
  actor: Pick<AdminRow, "id" | "email"> | null;
  action: string;
  entityType: AuditEntityType;
  entityId: string;
  entityLabel?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  ipHash?: string | null;
}

/**
 * Append-only audit trail ("who changed what, when"). Failures are logged, never thrown: an audit
 * hiccup must not roll back a refund that Stripe already processed.
 */
export async function writeAudit(input: AuditInput): Promise<void> {
  try {
    const { error } = await db().from("audit_logs").insert({
      actor_admin_id: input.actor?.id ?? null,
      actor_email: input.actor?.email ?? null,
      action: input.action,
      entity_type: input.entityType,
      entity_id: input.entityId,
      entity_label: input.entityLabel ?? null,
      before: (input.before ?? null) as never,
      after: (input.after ?? null) as never,
      ip_hash: input.ipHash ?? null,
    });
    if (error) console.error("[audit] write failed", error.message);
  } catch (err) {
    console.error("[audit] write failed", err);
  }
}

export interface AuditListOptions {
  entityType?: string;
  entityId?: string;
  page?: number;
  pageSize?: number;
}

export interface AuditPage {
  rows: AuditLogRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Paginated read for /admin/audit — "who changed what, when".
 *
 * The trail is append-only and grows forever, so it is always read a page at a time with an exact
 * total. A failure throws: an audit screen that quietly renders an empty table is worse than one
 * that says the trail could not be read.
 */
export async function listAuditPage(options: AuditListOptions = {}): Promise<AuditPage> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25));
  const from = (page - 1) * pageSize;

  let query = db().from("audit_logs").select("*", { count: "exact" });
  if (options.entityType) query = query.eq("entity_type", options.entityType);
  if (options.entityId) query = query.eq("entity_id", options.entityId);
  const { data, error, count } = await query.order("created_at", { ascending: false }).range(from, from + pageSize - 1);
  if (error) throw new DbError(error.message, error.code, error.hint);
  const rows = data ?? [];
  return { rows, total: count ?? rows.length, page, pageSize };
}
