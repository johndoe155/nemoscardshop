import { forwardRef } from 'react';
import { mediaUrl } from '@/lib/site/media';
import { N_HEIGHT_PER_R, WORD_GLYPHS, layoutWord } from '@/lib/nemoWordLayout';

/**
 * The E, M, O, ' and S of NEMO'S, placed beside the badge's own N (the first letter, already on the canvas).
 * Geometry and spacing: lib/nemoWordLayout.ts. Motion: lib/nemoWord.ts. Look: components/eraserWipe.css.
 *
 * Sits inside the orb so it shares its centre and its --ew-r (the N's final size). Each glyph is an <img> of its SVG in
 * public/nemo-word/ (e.svg, m.svg, o.svg, apostrophe.svg, s.svg), so the artwork stays vector at any size; replace a file
 * to change a letter. Decorative: the orb is aria-hidden.
 */
const LAYOUT = layoutWord();

export const NemoWord = forwardRef<HTMLDivElement>(function NemoWord(_, ref) {
  return (
    <div
      ref={ref}
      className="ew-word"
      aria-hidden="true"
      style={{ ['--ew-u' as string]: `calc(var(--ew-r) * ${N_HEIGHT_PER_R})` }}
    >
      {WORD_GLYPHS.map((g, i) => {
        const p = LAYOUT.glyphs[i];
        return (
          <span
            key={g.char}
            className="ew-word__g"
            data-glyph={g.char}
            style={{
              left: `calc(var(--ew-u) * ${p.x.toFixed(4)})`,
              top: `calc(var(--ew-u) * ${p.y.toFixed(4)})`,
              width: `calc(var(--ew-u) * ${p.w.toFixed(4)})`,
              height: `calc(var(--ew-u) * ${p.h.toFixed(4)})`,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={mediaUrl(g.src)} alt="" draggable={false} decoding="async" />
          </span>
        );
      })}
    </div>
  );
});
