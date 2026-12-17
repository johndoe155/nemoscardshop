'use client';
import { useRef, type CSSProperties } from 'react';
import { ABOUT_LOOP, ABOUT_LOOP_STEP_MS } from '@/data/aboutLoop';
import { useAboutLoop } from '@/lib/useAboutLoop';
import { mediaUrl } from '@/lib/site/media';
import './aboutLoop.css';

/**
 * A small looping line-art sequence, centred directly above the "Real Person" block in the About column. It is rendered inside the
 * About image's slot (components/About.tsx), out of the flow and bottom-aligned, so the pinned photo covers it by default and it
 * adds no layout height of its own (see aboutLoop.css). Nothing but the artwork: no plate, no labels. The four SVG files are stacked
 * in one square stage and cut through in order with no fade (keyframes: aboutLoop.css; reveal / pause logic: lib/useAboutLoop.ts;
 * frames and interval: data/aboutLoop.ts). Purely decorative, so hidden from assistive tech.
 */
export function AboutLoop() {
  const loopRef = useRef<HTMLDivElement>(null);
  useAboutLoop(loopRef);

  return (
    <div
      ref={loopRef}
      className="about-loop"
      data-state="pending"
      data-run="false"
      aria-hidden="true"
      style={{ '--about-loop-step': `${ABOUT_LOOP_STEP_MS}ms` } as CSSProperties}
    >
      {/* The artwork is drawn in a dark ink. This filter repaints whatever it is applied to in the site's paper cream, keeping the
          shape (the source alpha) exactly: still vector, redrawn at the true size by the browser. Same technique as the founder
          portrait's glint filter in About.tsx. */}
      <svg width="0" height="0" focusable="false" className="about-loop__defs">
        <filter id="about-loop-cream" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feFlood floodColor="#F5F3EF" result="cream" />
          <feComposite in="cream" in2="SourceAlpha" operator="in" />
        </filter>
      </svg>

      {/* The frames are plain <img> pointing at the .svg files: the browser draws them as vectors at the stage's true size. */}
      <div className="about-loop__stage">
        {ABOUT_LOOP.map((frame, i) => (
          <img
            key={frame.src}
            src={mediaUrl(frame.src)}
            width={400}
            height={400}
            alt=""
            draggable={false}
            decoding="async"
            className="about-loop__frame"
            data-frame={i + 1}
          />
        ))}
      </div>
    </div>
  );
}
