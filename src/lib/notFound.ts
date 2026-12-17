/**
 * The 404 page's logic, kept free of React and the DOM so it can be unit-tested (tests/not-found.test.ts):
 * the "did you mean" lookup and the path shown in the copy.
 */

// ---- "Did you mean" ----------------------------------------------------------------------------------------------

export interface Suggestion {
  label: string;
  href: string;
}

const ROUTES: Record<string, Suggestion> = {
  shop: { label: 'Shop', href: '/shop' },
  forge: { label: 'the Forge', href: '/#forge' },
  vault: { label: 'the Vault', href: '/#gallery' },
  status: { label: 'order tracking', href: '/#status' },
  contact: { label: 'Contact', href: '/contact' },
  terms: { label: 'Terms', href: '/terms' },
  privacy: { label: 'Privacy', href: '/privacy' },
  'shipping-returns': { label: 'Shipping & Returns', href: '/shipping-returns' },
  'ip-policy': { label: 'the IP Policy', href: '/ip-policy' },
};

/** Names people actually guess. */
const ALIASES: Record<string, string> = {
  store: 'shop', stock: 'shop', products: 'shop', product: 'shop', inventory: 'shop', buy: 'shop', cart: 'shop', checkout: 'shop',
  cards: 'vault', card: 'vault', slabs: 'vault', slab: 'vault', gallery: 'vault', collection: 'vault',
  create: 'forge', custom: 'forge', order: 'forge', upload: 'forge', preview: 'forge',
  track: 'status', tracking: 'status', orders: 'status', 'order-status': 'status',
  help: 'contact', support: 'contact', 'contact-us': 'contact', about: 'contact',
  tos: 'terms', 'terms-of-service': 'terms',
  'privacy-policy': 'privacy',
  shipping: 'shipping-returns', returns: 'shipping-returns', refund: 'shipping-returns', refunds: 'shipping-returns', 'shipping-and-returns': 'shipping-returns',
  ip: 'ip-policy', rights: 'ip-policy', copyright: 'ip-policy', dmca: 'ip-policy', 'ip-rights': 'ip-policy',
};

/** Edit distance where swapping two neighbouring letters (the commonest typo) costs one edit, not two. */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The one page the visitor most likely meant, judged from the first part of the path, or null. */
export function suggestFor(path: string): Suggestion | null {
  const first = path.toLowerCase().split(/[?#]/)[0].split('/').filter(Boolean)[0];
  if (!first || first.length > 40) return null;
  const alias = ALIASES[first];
  if (alias) return ROUTES[alias];
  if (ROUTES[first]) return ROUTES[first];
  let best: [string, number] | null = null;
  for (const name of Object.keys(ROUTES)) {
    const d = editDistance(first, name);
    if (d <= (name.length <= 6 ? 1 : 2) && (!best || d < best[1])) best = [name, d];
  }
  return best ? ROUTES[best[0]] : null;
}

/** The requested path, decoded where it can be and trimmed to something that reads well in a line of copy. */
export function displayPath(path: string, max = 40): string {
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    /* a malformed escape: show the path as it came */
  }
  // eslint-disable-next-line no-control-regex
  const clean = decoded.replace(/[\u0000-\u001f\u007f]/g, '');
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean || '/';
}
