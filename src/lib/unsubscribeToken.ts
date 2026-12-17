import { z } from "zod";

/**
 * Reads the token out of an unsubscribe request.
 *
 * A person clicking a link sends it as `?token=…`. An RFC 8058 one-click unsubscribe is a POST to
 * that same URL with the body `List-Unsubscribe=One-Click` — the token stays in the query string —
 * but a few providers send it in the body instead (form-encoded or JSON), so both are accepted.
 */
const tokenSchema = z.string().trim().regex(/^[a-f0-9]{32,128}$/i, "That link looks incomplete");

export async function readUnsubscribeToken(req: Request): Promise<string | null> {
  const fromQuery = new URL(req.url).searchParams.get("token");
  if (fromQuery) return tokenSchema.safeParse(fromQuery).data ?? null;

  if (req.method !== "POST") return null;
  const raw = await req.text().catch(() => "");
  if (!raw) return null;

  const contentType = req.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      const body = JSON.parse(raw) as { token?: unknown };
      return typeof body.token === "string" ? (tokenSchema.safeParse(body.token).data ?? null) : null;
    }
    const form = new URLSearchParams(raw);
    const token = form.get("token");
    return token ? (tokenSchema.safeParse(token).data ?? null) : null;
  } catch {
    return null;
  }
}
