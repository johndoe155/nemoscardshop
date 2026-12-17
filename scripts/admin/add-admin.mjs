#!/usr/bin/env node
import { readFileSync, existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

/**
 * Create (or repair) an admin, so a shop can be bootstrapped from a terminal.
 *
 * What was wrong before — all three killed the script on a fresh install:
 *   1. it imported `dotenv`, which is NOT a dependency of this project → ERR_MODULE_NOT_FOUND;
 *   2. it upserted into `admin_users`, a table that does not exist (the schema is `admins`);
 *   3. it wrote `role: "admin"`, which is not a value of the `admin_role` enum ('owner' | 'staff'),
 *      so even with a correct table the insert would have been rejected.
 *
 * Usage
 *   node --env-file-if-exists=.env.local scripts/admin/add-admin.mjs <email> [display name] [--owner|--staff]
 *   npm run admin:add -- nemo@nemoscardshop.us "Nemo" --owner
 *
 * Behaviour
 *   • the FIRST admin ever created is forced to `owner` — without an owner nobody can reach settings,
 *     refunds or admin management, and there is no in-app way to fix that (P0-4);
 *   • re-running for an existing email reactivates them and updates the role instead of failing;
 *   • never touches an existing TOTP secret;
 *   • prints the exact sign-in URL — admins sign in with a magic link, there is no password to share.
 */

function loadEnv() {
  for (const file of [".env.local", ".env"]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = rawValue.replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv();

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const positional = args.filter((a) => !a.startsWith("--"));

const email = positional[0]?.trim().toLowerCase();
const displayName = (positional[1] ?? "").trim();
const roleFlag = flags.has("--owner") ? "owner" : flags.has("--staff") ? "staff" : null;

if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error("Usage: node scripts/admin/add-admin.mjs <email> [display name] [--owner|--staff]");
  process.exit(1);
}

const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error("Missing SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) / SUPABASE_SERVICE_ROLE_KEY.");
  console.error("Run: npm run admin:add -- <email> --owner   (which loads .env.local for you)");
  process.exit(1);
}

const supabase = createClient(url, key, { auth: { persistSession: false } });
const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000").replace(/\/+$/, "");

async function main() {
  const { count: activeOwners, error: countError } = await supabase
    .from("admins")
    .select("id", { count: "exact", head: true })
    .eq("role", "owner")
    .eq("is_active", true);
  if (countError) throw new Error(`Reading the admin table failed: ${countError.message}`);

  const { data: existing, error: readError } = await supabase.from("admins").select("id, email, role, is_active, display_name").eq("email", email).maybeSingle();
  if (readError) throw new Error(`Reading ${email} failed: ${readError.message}`);

  // The very first admin must be an owner, otherwise the shop has nobody who can manage it.
  const role = roleFlag ?? (activeOwners === 0 ? "owner" : "staff");
  if (activeOwners === 0 && role !== "owner") {
    throw new Error("There is no active owner yet — the first admin must be created with --owner.");
  }

  const name = displayName || existing?.display_name || email.split("@")[0];

  if (existing) {
    const { data, error } = await supabase
      .from("admins")
      .update({ display_name: name, role, is_active: true, updated_at: new Date().toISOString() })
      .eq("id", existing.id)
      .select("id, email, role, is_active")
      .single();
    if (error) throw new Error(`Updating ${email} failed: ${error.message}`);
    console.log(`✓ Updated admin: ${data.email} (${data.role}${data.is_active ? "" : ", inactive"}→active)`);
  } else {
    const { data, error } = await supabase
      .from("admins")
      .insert({ email, display_name: name, role, is_active: true })
      .select("id, email, role, is_active")
      .single();
    if (error) throw new Error(`Creating ${email} failed: ${error.message}`);
    console.log(`✓ Created admin: ${data.email} (${data.role})`);
  }

  console.log("");
  console.log("Next steps");
  console.log(`  1. Sign in at ${appUrl}/admin/login using ${email}`);
  console.log("  2. Open Settings → Two-factor and enrol an authenticator app (owners should not skip this).");
  console.log("  3. Add the rest of the team from Settings → Admins, or re-run this script with --staff.");
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}`);
  process.exit(1);
});
