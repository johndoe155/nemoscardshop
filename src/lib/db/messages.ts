import "server-only";
import { db, unwrap, DbError } from "./client";
import type { ContactMessageRow, MessageStatus } from "./database.types";

export interface CreateMessageInput {
  name: string;
  email: string;
  orderNumber: string | null;
  subject: string | null;
  message: string;
  ipHash: string | null;
  userAgent: string | null;
}

export async function createMessage(input: CreateMessageInput): Promise<ContactMessageRow> {
  const { data, error } = await db()
    .from("contact_messages")
    .insert({
      name: input.name,
      email: input.email.toLowerCase(),
      order_number: input.orderNumber,
      subject: input.subject,
      message: input.message,
      status: "new",
      ip_hash: input.ipHash,
      user_agent: input.userAgent,
    })
    .select("*")
    .single();
  return unwrap({ data, error }, "createMessage") as ContactMessageRow;
}

export async function getMessage(id: string): Promise<ContactMessageRow | null> {
  const { data, error } = await db().from("contact_messages").select("*").eq("id", id).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export interface MessageListOptions {
  status?: MessageStatus | "all";
  page?: number;
  pageSize?: number;
}

export interface MessagePage {
  rows: ContactMessageRow[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Paginated read for the admin inbox.
 *
 * This used to be `.limit(500)` with no page control: once the shop passed 500 contact messages the
 * oldest silently disappeared from the screen with nothing to indicate it. `total` is an exact count
 * for the same filter, so the pager can say how much is really there.
 */
export async function listMessagesPage(options: MessageListOptions = {}): Promise<MessagePage> {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? 25));
  const from = (page - 1) * pageSize;

  let query = db().from("contact_messages").select("*", { count: "exact" });
  if (options.status && options.status !== "all") query = query.eq("status", options.status);
  const { data, error, count } = await query.order("created_at", { ascending: false }).range(from, from + pageSize - 1);
  if (error) throw new DbError(error.message, error.code, error.hint);
  const rows = data ?? [];
  return { rows, total: count ?? rows.length, page, pageSize };
}

export async function updateMessage(id: string, patch: { status?: MessageStatus; notes?: string | null }): Promise<ContactMessageRow> {
  const { data, error } = await db()
    .from("contact_messages")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  return unwrap({ data, error }, "updateMessage") as ContactMessageRow;
}
