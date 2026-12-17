/**
 * The About line-art loop: four frames cut through in order, 1 -> 2 -> 3 -> 4 -> 1 (components/AboutLoop.tsx).
 *
 * The files are the supplied vector artwork, untouched, in /public/about-loop. They are drawn in a dark ink (#44453f), so the loop
 * recolours them to the site's paper cream at low opacity with an SVG filter (components/AboutLoop.tsx, aboutLoop.css); the files
 * themselves are never edited. Every frame is a 400 x 400 viewBox, so the stage is square and a swap can never change the box.
 *
 * Keep exactly four entries: the frame keyframes in aboutLoop.css are written for four (one 25% window each). To reorder, reorder
 * this array and rename nothing else.
 */
export const ABOUT_LOOP = [
  { src: '/about-loop/01-lamp.svg' },
  { src: '/about-loop/02-glasses.svg' },
  { src: '/about-loop/03-controller.svg' },
  { src: '/about-loop/04-nft-coin.svg' },
] as const;

/** How long each frame holds before the hard cut to the next. */
export const ABOUT_LOOP_STEP_MS = 400;
