/**
 * mediaUrl() — resolve a default public path through the admin's overrides.
 *
 * With no overrides in the database this returns the path unchanged, so the site renders
 * byte-identically to before. The client publishes the active override map via
 * setSiteMediaMap() from useSiteContent(); server modules that render at request time can do
 * the same from the /api/site-content handler. Module-level on purpose: canvas painters and
 * stop-motion loaders are framework-free and cannot use hooks.
 */

let mediaMap: Readonly<Record<string, string>> | null = null;

export function setSiteMediaMap(map: Readonly<Record<string, string>> | null): void {
  mediaMap = map && Object.keys(map).length > 0 ? map : null;
}

export function mediaUrl(defaultPath: string): string {
  return mediaMap?.[defaultPath] ?? defaultPath;
}
