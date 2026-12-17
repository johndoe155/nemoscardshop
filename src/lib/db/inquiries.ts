import "server-only";
import { db, unwrap, DbError } from "./client";
import type { InquiryRow, InquiryStatus } from "./database.types";

export interface CreateInquiryInput {
  projectName: string;
  collectionSize: string;
  intendedUse: string;
  budgetRange: string;
  timeline: string;
  collectionLink: string | null;
  email: string;
  xHandle: string | null;
  message: string | null;
  ipHash: string | null;
  userAgent: string | null;
}

export async function createInquiry(input: CreateInquiryInput): Promise<InquiryRow> {
  const { data, error } = await db()
    .from("partnership_inquiries")
    .insert({
      project_name: input.projectName,
      collection_size: input.collectionSize,
      intended_use: input.intendedUse,
      budget_range: input.budgetRange,
      timeline: input.timeline,
      collection_link: input.collectionLink,
      email: input.email.toLowerCase(),
      x_handle: input.xHandle,
      message: input.message,
      status: "new",
      ip_hash: input.ipHash,
      user_agent: input.userAgent,
    })
    .select("*")
    .single();
  return unwrap({ data, error }, "createInquiry") as InquiryRow;
}

export async function getInquiry(id: string): Promise<InquiryRow | null> {
  const { data, error } = await db().from("partnership_inquiries").select("*").eq("id", id).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export interface InquiryListOptions {
  status?: InquiryStatus | "all";
  page?: number;
  pageSize?: number;
}

export interface InquiryPage {
  rows: InquiryRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Paginated read for the partnership pipeline.
 *
 * Replaces a `.limit(500)` read with no page control, which hid every inquiry older than the newest
 * 500 with no indication that anything was missing.
 */
export async function listInquiriesPage(options: InquiryListOptions = {}): Promise<InquiryPage> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25));
  const from = (page - 1) * pageSize;

  let query = db().from("partnership_inquiries").select("*", { count: "exact" });
  if (options.status && options.status !== "all") query = query.eq("status", options.status);
  const { data, error, count } = await query.order("created_at", { ascending: false }).range(from, from + pageSize - 1);
  if (error) throw new DbError(error.message, error.code, error.hint);
  const rows = data ?? [];
  return { rows, total: count ?? rows.length, page, pageSize };
}

export async function updateInquiry(id: string, patch: { status?: InquiryStatus; notes?: string | null }): Promise<InquiryRow> {
  const { data, error } = await db()
    .from("partnership_inquiries")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  return unwrap({ data, error }, "updateInquiry") as InquiryRow;
}
