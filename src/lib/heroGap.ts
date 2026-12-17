/**
 * Where the dark gap in the hero sits, between the baseline of the last headline line ("SLABS.") and the top edge of the
 * CTA row: the vertical position the NEMO'S lockup aligns to on the expanded footer canvas (lib/eraserExpand.ts).
 *
 * The hero is long gone from the screen when the footer opens, so this is read from layout, not from where the hero
 * happens to be: `offsetTop` ignores transforms (the pinned intro's scrub, parallax, the magnetic buttons), and the
 * hero's stage is pinned to the top of the viewport at scroll 0, so the hero-relative position is the viewport position the
 * visitor saw there. The baseline comes from a zero-size inline probe sat on the last line (removed in the same tick, never
 * painted), so the gap is measured from the glyphs' feet rather than the line box, whose descender space would skew it.
 * Works the same on phones (the slot the signature is drawn in) and from lg up (the padding above the CTAs).
 *
 * Hooks (Hero.tsx): [data-hero] the pin wrapper, [data-hero-title] the h1, [data-hero-cta] the CTA row.
 */

/** Distance from `el`'s top edge to `root`'s padding edge, summed through the offset-parent chain. null if root is not an ancestor. */
function offsetWithin(el: HTMLElement, root: HTMLElement): number | null {
  let y = 0;
  let node: HTMLElement | null = el;
  while (node && node !== root) {
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return node === root ? y : null;
}

/** Distance from the top of the document to `el`, summed the same way. */
function offsetFromDocument(el: HTMLElement): number {
  let y = 0;
  let node: HTMLElement | null = el;
  while (node) {
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return y;
}

/** The gap's vertical centre in viewport px as the hero shows at scroll 0, or null when the hero is not on the page. */
export function measureHeroGapCenter(): number | null {
  const hero = document.querySelector<HTMLElement>('[data-hero]');
  const title = hero?.querySelector<HTMLElement>('[data-hero-title]');
  const cta = hero?.querySelector<HTMLElement>('[data-hero-cta]');
  const section = title?.closest('section') as HTMLElement | null;
  if (!hero || !title || !cta || !section) return null;

  const host = title.querySelector<HTMLElement>('.foil-text') ?? title;
  const probe = document.createElement('span');
  probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline;pointer-events:none';
  host.appendChild(probe);
  const baseline = offsetWithin(probe, section);
  probe.remove();
  const ctaTop = offsetWithin(cta, section);
  if (baseline === null || ctaTop === null || ctaTop < baseline) return null;

  const y = offsetFromDocument(hero) + section.offsetTop + (baseline + ctaTop) / 2;
  return Number.isFinite(y) ? y : null;
}
