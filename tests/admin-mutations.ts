/**
 * Every mutating endpoint under `/api/admin` (POST / PATCH / PUT / DELETE), with the path shape the
 * route file lives at and whether it is owner-only.
 *
 * Two tests read this list: `route-contracts.test.ts` proves it matches what the route files
 * actually export (so a new admin mutation cannot be added without a test), and
 * `admin-mutation-routes.test.ts` drives each entry as a route. `admin-routes.test.ts` covers the
 * three order/settings routes in depth; they are listed here so the list stays complete.
 */
export const ADMIN_MUTATIONS: ReadonlyArray<{ method: "POST" | "PATCH" | "PUT" | "DELETE"; path: string; ownerOnly: boolean }> = [
  { method: "POST", path: "/api/admin/admins", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/admins", ownerOnly: true },
  { method: "POST", path: "/api/admin/auth/totp", ownerOnly: false },
  { method: "POST", path: "/api/admin/data-requests", ownerOnly: true },
  { method: "POST", path: "/api/admin/gallery", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/gallery/bulk", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/gallery/:id", ownerOnly: true },
  { method: "DELETE", path: "/api/admin/gallery/:id", ownerOnly: true },
  { method: "POST", path: "/api/admin/gallery/upload-url", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/inquiries/:id", ownerOnly: false },
  { method: "POST", path: "/api/admin/inventory", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/inventory", ownerOnly: true },
  { method: "DELETE", path: "/api/admin/inventory", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/marquee-foil", ownerOnly: true },
  { method: "PATCH", path: "/api/admin/messages/:id", ownerOnly: false },
  { method: "POST", path: "/api/admin/orders/:id/label", ownerOnly: true },
  { method: "POST", path: "/api/admin/orders/:id/note", ownerOnly: false },
  { method: "POST", path: "/api/admin/orders/:id/refund", ownerOnly: true },
  { method: "POST", path: "/api/admin/orders/:id/status", ownerOnly: false },
  { method: "POST", path: "/api/admin/orders/:id/tracking", ownerOnly: false },
  { method: "POST", path: "/api/admin/outbox", ownerOnly: false },
  { method: "PATCH", path: "/api/admin/settings", ownerOnly: true },
  { method: "PUT", path: "/api/admin/site-content/claims", ownerOnly: true },
  { method: "DELETE", path: "/api/admin/site-content/claims", ownerOnly: true },
  { method: "POST", path: "/api/admin/site-content/media", ownerOnly: true },
  { method: "DELETE", path: "/api/admin/site-content/media", ownerOnly: true },
  { method: "POST", path: "/api/admin/site-content/upload-url", ownerOnly: true },
  { method: "POST", path: "/api/admin/subscribers", ownerOnly: false },
];
