/** Date formatting for the public timeline (client-safe, UTC-stable). */

const short = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const long = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const withTime = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC", timeZoneName: "short" });

export function toUtcDay(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

export function formatShortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : short.format(d);
}

export function formatLongDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : long.format(d);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : withTime.format(d);
}

/** "Today" / "Yesterday" / "Mar 12" — for timeline rows that happened recently. */
export function formatRelativeDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const today = toUtcDay(new Date().toISOString());
  const day = toUtcDay(iso);
  if (day === today) return "Today";
  const yesterday = toUtcDay(new Date(Date.now() - 86_400_000).toISOString());
  if (day === yesterday) return "Yesterday";
  return short.format(d);
}

export function formatWindow(win: { start: string; end: string } | null | undefined): string {
  if (!win) return "—";
  const s = short.format(new Date(`${win.start}T00:00:00Z`));
  const e = short.format(new Date(`${win.end}T00:00:00Z`));
  return win.start === win.end ? s : `${s} – ${e}`;
}
