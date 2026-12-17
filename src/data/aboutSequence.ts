/**
 * The About image sequence: eight frames, shown in order as the image shrinks (lib/useAboutImagePin.ts).
 *
 * Each path is a photo in public/about-sequence/. To swap one, replace its `src`. Keep exactly eight entries (the hook
 * divides the scroll range by this length). Any aspect ratio is safe: the stage is a 4 / 5 portrait and every frame is
 * cover-fitted into it, so a photo with another ratio is cropped to the centre rather than stretched.
 */
export const ABOUT_SEQUENCE = [
  { src: '/about-sequence/about-04.jpg' }, // 1: the resting image
  { src: '/about-sequence/about-03.jpg' },
  { src: '/about-sequence/about-02.jpg' },
  { src: '/about-sequence/about-01.jpg' },
  { src: '/about-sequence/about-05.jpg' },
  { src: '/about-sequence/about-06.jpg' },
  { src: '/about-sequence/about-07.jpg' },
  { src: '/about-sequence/about-08.jpg' }, // 8: the frame the sequence locks onto
] as const;
