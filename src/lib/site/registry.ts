import { slabCards } from "@/data/slabCards";
import { galleryData } from "@/data/gallery";

/**
 * Site-content registry — the single source of truth for what the admin can change at
 * /admin/content. Two registries:
 *
 *   SITE_CLAIMS       numeric/factual claims shown on the public site (counts, ratings…).
 *   SITE_MEDIA_SLOTS  every image the site renders. `key` IS the default public path the code
 *                     renders when no override exists — applying the migration + this module
 *                     changes nothing on its own.
 *
 * Both registries are safe to import from client and server code (pure data, no secrets,
 * no Node APIs).
 */

/* ------------------------------------------------------------------ *
 * Claims
 * ------------------------------------------------------------------ */

export interface ClaimDef {
  key: string;
  label: string;
  description: string;
  defaultValue: string;
  maxLength: number;
}

export const SITE_CLAIMS: readonly ClaimDef[] = [
  {
    key: "slabs_forged",
    label: "Slabs forged",
    description: "Shown in the About stats, the footer, How It Works and the share-card description.",
    defaultValue: "2,847",
    maxLength: 24,
  },
  {
    key: "communities",
    label: "Communities served",
    description: "Shown in the About stats grid and How It Works step 5.",
    defaultValue: "12",
    maxLength: 12,
  },
  {
    key: "avg_rating",
    label: "Average rating",
    description: "Shown in the About stats grid and How It Works step 5.",
    defaultValue: "4.9/5",
    maxLength: 12,
  },
  {
    key: "communities_note",
    label: "Hero social-proof line",
    description: "The small line under the hero primary CTA (“… communities, zero complaints”).",
    defaultValue: "20+ communities, zero complaints",
    maxLength: 60,
  },
] as const;

export const SITE_CLAIM_KEYS = SITE_CLAIMS.map((c) => c.key) as [string, ...string[]];
export const SITE_CLAIM_MAP: Readonly<Record<string, ClaimDef>> = Object.fromEntries(SITE_CLAIMS.map((c) => [c.key, c]));

export function defaultClaimValues(): Record<string, string> {
  return Object.fromEntries(SITE_CLAIMS.map((c) => [c.key, c.defaultValue]));
}

/* ------------------------------------------------------------------ *
 * Media slots
 * ------------------------------------------------------------------ */

export interface MediaSlot {
  /** The default public path the site renders today — and the override key in the database. */
  key: string;
  label: string;
  group: string;
  /** Where it shows up, so the admin knows what they are changing. */
  description: string;
}

const curated: MediaSlot[] = [
  // ── Brand & share card ──────────────────────────────────────────────
  // The favicon / app-icon set is intentionally NOT a slot: it is a static set in public/ that must
  // stay in step as a whole (see "Site icons" in the README).
  { key: "/logo-mark-orange.svg", label: "Logo mark (orange)", group: "Brand & Share", description: "The main logo mark used across nav, footer and admin." },
  { key: "/logo-wordmark.svg", label: "Wordmark", group: "Brand & Share", description: "NEMO'S CARD SHOP wordmark." },
  { key: "/logo-wordmark-animated.svg", label: "Wordmark (animated)", group: "Brand & Share", description: "Animated wordmark (preloader / hero signature)." },
  { key: "/logo-reference.png", label: "Reference artwork", group: "Brand & Share", description: "Canvas preload + the reference slab printed in comps." },

  // ── Hero ────────────────────────────────────────────────────────────
  { key: "/hero/desktop/background.webp", label: "Desktop background", group: "Hero", description: "Full-bleed hero backdrop (desktop)." },
  { key: "/hero/desktop/mountain.webp", label: "Desktop mountain", group: "Hero", description: "Parallax mountain layer (desktop)." },
  { key: "/hero/desktop/cloud.webp", label: "Desktop cloud", group: "Hero", description: "Parallax cloud layer (desktop)." },
  { key: "/hero/mobile/background.webp", label: "Mobile background", group: "Hero", description: "Full-bleed hero backdrop (mobile)." },
  { key: "/hero/mobile/mountain.webp", label: "Mobile mountain", group: "Hero", description: "Parallax mountain layer (mobile)." },
  { key: "/hero/mobile/cloud.webp", label: "Mobile cloud", group: "Hero", description: "Parallax cloud layer (mobile)." },

  // ── Mascot (static poses) ───────────────────────────────────────────
  { key: "/mascot/front.png", label: "Mascot (front)", group: "Mascot & Stop-Motion", description: "Front-facing Nemo (multiple placements)." },
  { key: "/mascot/thumbs-up.png", label: "Mascot (thumbs up)", group: "Mascot & Stop-Motion", description: "Celebration pose." },
  { key: "/mascot/idle.png", label: "Mascot (idle)", group: "Mascot & Stop-Motion", description: "Idle pose." },
  { key: "/mascot/side.png", label: "Mascot (side)", group: "Mascot & Stop-Motion", description: "Side/three-quarter pose." },
  { key: "/mascot/stamping.png", label: "Mascot (stamping)", group: "Mascot & Stop-Motion", description: "Seal/stamp animation pose." },

  // ── About loop illustrations ────────────────────────────────────────
  { key: "/about-loop/01-lamp.svg", label: "Loop (lamp)", group: "About Loop", description: "About-section illustration 1 of 4." },
  { key: "/about-loop/02-glasses.svg", label: "Loop (glasses)", group: "About Loop", description: "About-section illustration 2 of 4." },
  { key: "/about-loop/03-controller.svg", label: "Loop (controller)", group: "About Loop", description: "About-section illustration 3 of 4." },
  { key: "/about-loop/04-nft-coin.svg", label: "Loop (NFT coin)", group: "About Loop", description: "About-section illustration 4 of 4." },

  // ── NEMO'S wordmark letters ──────────────────────────────────────────
  { key: "/nemo-word/e.svg", label: "Wordmark letter (E)", group: "Wordmark Letters", description: "Footer wordmark letter sprite." },
  { key: "/nemo-word/m.svg", label: "Wordmark letter (M)", group: "Wordmark Letters", description: "Footer wordmark letter sprite." },
  { key: "/nemo-word/o.svg", label: "Wordmark letter (O)", group: "Wordmark Letters", description: "Footer wordmark letter sprite." },
  { key: "/nemo-word/apostrophe.svg", label: "Wordmark (apostrophe)", group: "Wordmark Letters", description: "Footer wordmark letter sprite." },
  { key: "/nemo-word/s.svg", label: "Wordmark letter (S)", group: "Wordmark Letters", description: "Footer wordmark letter sprite." },
];

// ── Mascot stop-motion frames + cap sprites (two rendition widths) ─────────
const frameSlots: MediaSlot[] = [];
for (const width of [800, 1280] as const) {
  frameSlots.push(
    { key: `/mascot/frames/nemo-poster-${width}.webp`, label: `Poster frame (${width}w)`, group: "Mascot & Stop-Motion", description: "Still shown before the stop-motion paints; frame 01's bitmap." },
  );
  for (const id of ["02", "03", "04", "05", "06", "07", "08"]) {
    frameSlots.push({ key: `/mascot/frames/nemo-${id}-${width}.webp`, label: `Frame ${id} (${width}w)`, group: "Mascot & Stop-Motion", description: "Stop-motion frame for the footer mascot's turntable." });
  }
  for (const n of [1, 2, 3, 4, 5]) {
    frameSlots.push({ key: `/mascot/cap/cap-0${n}-${width}.webp`, label: `Cap sprite 0${n} (${width}w)`, group: "Mascot & Stop-Motion", description: "Floating cap stop-motion layer." });
  }
  frameSlots.push({ key: `/mascot/cap/cap-shadow-${width}.webp`, label: `Cap shadow (${width}w)`, group: "Mascot & Stop-Motion", description: "Drop shadow under the hovering cap." });
}

// ── Card backs (one per Forge finish) ──────────────────────────────────────
const backSlots: MediaSlot[] = ["base", "holo", "sparkle", "cracked-ice", "star"].map((style) => ({
  key: `/backs/${style}.jpg`,
  label: `Card back (${style})`,
  group: "Card Backs",
  description: "Full-bleed back print shown when a slab flips.",
}));

// ── Gallery photographs (keys shared with the About pin sequence) ──────────
const gallerySlots: MediaSlot[] = galleryData.map((card) => ({
  key: card.image,
  label: card.name,
  group: "Gallery",
  description: `Gallery photograph: ${card.collection}.`,
}));

// ── Slab card art panels (the Forge deck) ──────────────────────────────────
const seenCardArt = new Set<string>();
const cardSlots: MediaSlot[] = [];
for (const card of slabCards) {
  if (seenCardArt.has(card.art)) continue;
  seenCardArt.add(card.art);
  cardSlots.push({
    key: card.art,
    label: card.title,
    group: "Slab Cards",
    description: `Card face: ${card.collection}.`,
  });
}

export const SITE_MEDIA_SLOTS: readonly MediaSlot[] = [...curated, ...frameSlots, ...backSlots, ...gallerySlots, ...cardSlots];

export const SITE_MEDIA_GROUPS: readonly string[] = [...new Set(SITE_MEDIA_SLOTS.map((s) => s.group))];
export const SITE_MEDIA_KEYS = new Set(SITE_MEDIA_SLOTS.map((s) => s.key));
export const SITE_MEDIA_MAP: Readonly<Record<string, MediaSlot>> = Object.fromEntries(SITE_MEDIA_SLOTS.map((s) => [s.key, s]));
