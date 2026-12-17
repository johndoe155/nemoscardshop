/**
 * Carrier vocabulary shared by manual tracking entry, Shippo label purchase and the customer
 * tracking link. Tokens follow Shippo's carrier tokens so the admin UI can pass them straight
 * through.
 */

export interface CarrierDef {
  token: string;
  label: string;
  trackingUrl: (trackingNumber: string) => string;
}

export const CARRIERS: readonly CarrierDef[] = [
  { token: "usps", label: "USPS", trackingUrl: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}` },
  { token: "ups", label: "UPS", trackingUrl: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}` },
  { token: "fedex", label: "FedEx", trackingUrl: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}` },
  { token: "dhl_express", label: "DHL Express", trackingUrl: (n) => `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}` },
  { token: "dhl_ecommerce", label: "DHL eCommerce", trackingUrl: (n) => `https://www.dhl.com/global-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}` },
  { token: "canada_post", label: "Canada Post", trackingUrl: (n) => `https://www.canadapost-postescanada.com/track-reperage/en#/search?searchFor=${encodeURIComponent(n)}` },
  { token: "royal_mail", label: "Royal Mail", trackingUrl: (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${encodeURIComponent(n)}` },
  { token: "deutsche_post", label: "Deutsche Post", trackingUrl: (n) => `https://www.deutschepost.de/de/s/sendungsverfolgung.html?piececode=${encodeURIComponent(n)}` },
  { token: "australia_post", label: "Australia Post", trackingUrl: (n) => `https://auspost.com.au/mypost/track/results/${encodeURIComponent(n)}` },
  { token: "sendle", label: "Sendle", trackingUrl: (n) => `https://track.sendle.com/tracking?tracking_ids=${encodeURIComponent(n)}` },
  { token: "other", label: "Other carrier", trackingUrl: () => "" },
];

export function carrierDef(token: string | null | undefined): CarrierDef | undefined {
  if (!token) return undefined;
  const t = token.trim().toLowerCase();
  return CARRIERS.find((c) => c.token === t) ?? CARRIERS.find((c) => c.label.toLowerCase() === t);
}

export function carrierLabel(token: string | null | undefined): string {
  return carrierDef(token)?.label ?? (token ? token.replace(/_/g, " ") : "Carrier");
}

/** Best tracking link: the carrier's own page when we know the carrier, else what the provider gave us. */
export function trackingUrlFor(carrier: string | null | undefined, trackingNumber: string, providerUrl?: string | null): string | null {
  const def = carrierDef(carrier);
  if (def && def.token !== "other") return def.trackingUrl(trackingNumber);
  if (providerUrl && /^https:\/\//i.test(providerUrl)) return providerUrl;
  return null;
}
