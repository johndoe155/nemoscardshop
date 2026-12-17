import "server-only";
import { db, unwrap, DbError } from "./client";
import type { AdminRow } from "./database.types";

export async function findAdminByEmail(email: string): Promise<AdminRow | null> {
  const { data, error } = await db().from("admins").select("*").eq("email", email.trim().toLowerCase()).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export async function getAdmin(id: string): Promise<AdminRow | null> {
  const { data, error } = await db().from("admins").select("*").eq("id", id).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data;
}

export async function listAdmins(): Promise<AdminRow[]> {
  const { data, error } = await db().from("admins").select("*").order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data ?? [];
}

export async function createAdmin(input: { email: string; displayName: string; role?: "owner" | "staff" }): Promise<AdminRow> {
  const { data, error } = await db()
    .from("admins")
    .upsert(
      {
        email: input.email.trim().toLowerCase(),
        display_name: input.displayName,
        role: input.role ?? "staff",
        is_active: true,
      },
      { onConflict: "email" }
    )
    .select("*")
    .single();
  return unwrap({ data, error }, "createAdmin") as AdminRow;
}

export async function updateAdmin(
  id: string,
  patch: Partial<Pick<AdminRow, "display_name" | "role" | "is_active" | "totp_secret_enc" | "totp_enabled" | "totp_key_version" | "last_login_at">>
): Promise<AdminRow> {
  const { data, error } = await db()
    .from("admins")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  return unwrap({ data, error }, "updateAdmin") as AdminRow;
}

/**
 * The only shape an admin row may take in an API response.
 *
 * `select("*")` on `admins` returns `totp_secret_enc` — the AES-GCM ciphertext of a live second
 * factor. `/api/admin/settings` (readable by any staff member) returned it verbatim, and the TOTP
 * route returned the whole row after enable/disable. Combined with a leaked TOTP_ENCRYPTION_KEY
 * (env dump, log) that is a working second factor for every admin. Nothing outside `src/lib/auth`
 * needs the ciphertext, so responses get this projection instead.
 */
export interface AdminSummary {
  id: string;
  email: string;
  displayName: string;
  role: "owner" | "staff";
  isActive: boolean;
  totpEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export function toAdminSummary(row: AdminRow): AdminSummary {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    totpEnabled: row.totp_enabled,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}

/**
 * Admin allowlist for the UI. Deliberately selects explicit columns rather than `*`, so a future
 * secret column can never leak through this path by default.
 */
export async function listAdminDirectory(): Promise<AdminSummary[]> {
  const { data, error } = await db()
    .from("admins")
    .select("id, email, display_name, role, is_active, totp_enabled, last_login_at, created_at")
    .order("created_at", { ascending: true });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return (data ?? []).map((row) => ({
    id: row.id as string,
    email: row.email as string,
    displayName: row.display_name as string,
    role: row.role as "owner" | "staff",
    isActive: row.is_active as boolean,
    totpEnabled: row.totp_enabled as boolean,
    lastLoginAt: (row.last_login_at as string | null) ?? null,
    createdAt: row.created_at as string,
  }));
}

/** Number of ACTIVE owners — the lockout guard mirrors the database trigger. */
export async function countActiveOwners(): Promise<number> {
  const { count, error } = await db().from("admins").select("id", { count: "exact", head: true }).eq("role", "owner").eq("is_active", true);
  if (error) throw new DbError(error.message, error.code, error.hint);
  return count ?? 0;
}

/**
 * Marks one TOTP time step as spent. Returns true for the FIRST caller and false for every replay.
 *
 * `claim_admin_totp_step` inserts into `admin_totp_used` (primary key: admin + step) and reports
 * whether the row was actually inserted, so the check and the write are one atomic statement — two
 * simultaneous requests with the same code cannot both win.
 */
export async function claimAdminTotpStep(adminId: string, timeStep: number): Promise<boolean> {
  const { data, error } = await db().rpc("claim_admin_totp_step", { p_admin_id: adminId, p_time_step: timeStep });
  if (error) throw new DbError(error.message, error.code, error.hint);
  return data === true;
}

/** Owner-initiated 2FA reset: clears the secret and the flag in one statement. */
export async function resetAdminTotp(id: string): Promise<AdminRow> {
  const { data, error } = await db()
    .from("admins")
    .update({ totp_secret_enc: null, totp_enabled: false, totp_key_version: null, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .maybeSingle();
  return unwrap({ data, error }, "resetAdminTotp") as AdminRow;
}

export async function touchLogin(id: string): Promise<void> {
  const { error } = await db().from("admins").update({ last_login_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id);
  if (error) throw new DbError(error.message, error.code, error.hint);
}

/* ── Magic-link tokens (single use, 15 min) ────────────────────────────────── */

export async function createLoginToken(input: { adminId: string; tokenHash: string; expiresAt: string; ipHash: string | null }): Promise<void> {
  const { error } = await db()
    .from("admin_login_tokens")
    .insert({ admin_id: input.adminId, token_hash: input.tokenHash, expires_at: input.expiresAt, ip_hash: input.ipHash, kind: "magic_link" });
  if (error) throw new DbError(error.message, error.code, error.hint);
}

/** Atomically consumes the token (marks used) and returns the admin it belongs to. */
export async function consumeLoginToken(tokenHash: string): Promise<AdminRow | null> {
  const { data: token, error } = await db().from("admin_login_tokens").select("*").eq("token_hash", tokenHash).maybeSingle();
  if (error) throw new DbError(error.message, error.code, error.hint);
  if (!token || token.consumed_at) return null;
  if (new Date(token.expires_at).getTime() < Date.now()) return null;

  const { data: consumed, error: consumeError } = await db()
    .from("admin_login_tokens")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", token.id)
    .is("consumed_at", null)
    .select("id")
    .maybeSingle();
  if (consumeError) throw new DbError(consumeError.message, consumeError.code, consumeError.hint);
  if (!consumed) return null; // raced with another request — treat as invalid

  return getAdmin(token.admin_id);
}
