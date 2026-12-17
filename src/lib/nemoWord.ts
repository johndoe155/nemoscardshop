import { cubicBezier } from '@/lib/cubicBezier';
import { N_HEIGHT_PER_R, layoutWord } from '@/lib/nemoWordLayout';

/**
 * NEMO'S intro: once the badge has opened to full screen, E, M, O, ' and S rise into place beside the N, one after the
 * other, like a wave running down a cord that has been pulled from one end.
 * (Markup: components/ui/NemoWord.tsx, look: components/eraserWipe.css, owner: lib/eraserExpand.ts, which calls play()
 * when its state reaches `expanded` and retreat() / reset() on the way back.)
 *
 * Anchor
 *   The word is centred across the viewport and on the hero's dark gap vertically (lib/heroGap.ts), not on the badge: the badge comes to rest wherever the outro leaves it (on a phone,
 *   well off to one side), and the word must sit in the middle of the full canvas. play() / refit() are therefore given the
 *   offset from the badge's centre to that point; the glyph container is shifted by it, and the N glides there
 *   too (sideways and, if the badge rests off the middle line, up or down).
 *
 * Motion
 *   beat     WORD_DELAY_S after the fill has finished, so the canvas lands first and the word is its own moment.
 *   N        glides left (N_SLIDE_S) to its slot in the lockup, making room; it is the handle of the cord.
 *   E        starts LEAD_S after the N moves, rising TRAVEL_U from below with a soft overshoot, settling flat.
 *   M O ' S  follow at STAGGER_S, the gap tightening along the cord (STAGGER_DECAY) so the wave quickens towards the tip;
 *            each one travels a little further (TRAVEL_GAIN), takes a little longer (DUR_GAIN) and trails a lean that
 *            unwinds as it lands (LEAN_DEG), which is what makes it read as a whip and not as a row of stepped fades.
 *
 * State machine, same shape as the expansion's: one clock t in 0..T_IN, everything drawn is a pure function of t.
 *   play() runs it forward, retreat() runs it back (faster, letters leave in reverse order: S first), from wherever it is,
 *   so a reversal mid-wave retraces the same path and cannot stack or skip. reset() is the synchronous way out.
 * Sharpness: glyphs are <img> vectors laid out at their final size; only translate / rotate move, and at rest every inline
 * style is cleared and the N's offset is snapped to whole device pixels. Reduced motion: lands in its final state at once.
 */

/* ------------------------------------------------------------------------------------------------------ tuning */
/** Pause after the expansion completes before anything moves (s). */
export const WORD_DELAY_S = 0.28;
/** The N's glide to its slot: when it starts, how long it takes (s). */
export const N_SLIDE_S = 0.95;
/** E starts this long after the N starts to move (s). */
export const LEAD_S = 0.12;
/** Gap between one letter starting and the next (s), shrinking by STAGGER_DECAY per letter. */
export const STAGGER_S = 0.095;
export const STAGGER_DECAY = 0.9;
/** How long each letter takes to land (s), growing by DUR_GAIN per letter along the cord. */
export const LETTER_S = 0.95;
export const DUR_GAIN = 0.05;
/** How far below its place a letter starts, in N heights (u), growing by TRAVEL_GAIN per letter. */
export const TRAVEL_U = 0.85;
export const TRAVEL_GAIN = 0.1;
/** Lean at the start (degrees, clockwise), unwinding as the letter lands; grows by LEAN_GAIN per letter. */
export const LEAN_DEG = 7;
export const LEAN_GAIN = 0.12;
/** A letter is fully opaque by this share of its own travel. */
const FADE_DONE_AT = 0.3;
/** The way back runs this many times faster than the way in. */
export const RETREAT_SPEED = 1.9;
/** Curves: letters ease out with a soft overshoot (the whip's crack and settle); the N uses the site's soft out. */
const LETTER_EASE = cubicBezier(0.2, 1.18, 0.36, 1);
const N_EASE = cubicBezier(0.22, 1, 0.36, 1);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The EMO'S letter motion as pure functions, so any row of letters can reuse it exactly.
 * cordTimings: start / duration of each of `count` letters on one clock (first letter starts at `delay`), with the stagger
 * tightening and the duration growing along the cord. cordLetterFrame: the style of letter `i` at its own progress `p`
 * (0..1): it rises from below with a soft overshoot, trailing a lean that unwinds as it lands, fading in over its first
 * FADE_DONE_AT of travel. Run p forward for the intro, backward for the outro.
 */
export function cordTimings(count: number, delay = 0) {
  const starts: number[] = [];
  const durs: number[] = [];
  let at = delay;
  let step = STAGGER_S;
  for (let i = 0; i < count; i++) {
    starts.push(at);
    durs.push(LETTER_S * (1 + DUR_GAIN * i));
    at += step;
    step *= STAGGER_DECAY;
  }
  return { starts, durs, end: Math.max(delay, ...starts.map((s, i) => s + durs[i])) };
}

export function cordLetterFrame(p: number, i: number, unit: number): { opacity: string; transform: string } {
  if (p <= 0) return { opacity: '0', transform: '' };
  if (p >= 1) return { opacity: '1', transform: '' };
  const e = LETTER_EASE(p); // may pass 1: the overshoot
  const rise = (1 - e) * TRAVEL_U * (1 + TRAVEL_GAIN * i) * unit;
  const lean = (1 - e) * LEAN_DEG * (1 + LEAN_GAIN * i);
  return {
    opacity: clamp(p / FADE_DONE_AT, 0, 1).toFixed(3),
    transform: `translate3d(0,${rise.toFixed(2)}px,0) rotate(${lean.toFixed(2)}deg)`,
  };
}

/** Vector from the badge's centre to the point the word is centred on (screen centre across, the hero's gap down), CSS px. */
export interface WordOffset {
  x: number;
  y: number;
}

export interface NemoWord {
  /** Clock 0..1 (0 = hidden, 1 = fully spelled). */
  readonly progress: number;
  /** Run the intro forward. `unitPx` is the N's height on screen (1 u); `off` is the badge centre -> the word's centre, px. */
  play(unitPx: number, off: WordOffset): void;
  /** Run it back from wherever it is. */
  retreat(): void;
  /** The stage changed: redraw at the new size. */
  refit(unitPx: number, off: WordOffset): void;
  /** Hidden, N back on the centre, every inline style gone. */
  reset(): void;
  destroy(): void;
}

export interface NemoWordElements {
  /** The orb (provides the N's body, which glides). */
  orb: HTMLElement;
  /** The glyph container (components/ui/NemoWord.tsx): children [data-glyph] in reading order after the N. */
  word: HTMLElement;
}

export function createNemoWord({ orb, word }: NemoWordElements): NemoWord {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const body = orb.querySelector<HTMLElement>('.ew-orb__body');
  const glyphs = Array.from(word.querySelectorAll<HTMLElement>('[data-glyph]'));
  const slot = layoutWord();

  // Start time and duration of each letter on the clock, and the clock's length.
  const { starts, durs } = cordTimings(glyphs.length, WORD_DELAY_S + LEAD_S);
  const T_IN = Math.max(WORD_DELAY_S + N_SLIDE_S, ...starts.map((s, i) => s + durs[i]));

  // The eased curves spend their last stretch moving by less than a pixel. When the word is sent back, the clock is taken
  // from the point where nothing visibly moves any more, so the retreat starts at once instead of after a dead pause.
  const settledAt = (ease: (x: number) => number) => {
    let p = 1;
    while (p > 0 && Math.abs(ease(p - 0.01) - 1) < 0.004) p -= 0.01;
    return p;
  };
  const T_SETTLED = Math.max(
    WORD_DELAY_S + N_SLIDE_S * settledAt(N_EASE),
    ...starts.map((s, i) => s + durs[i] * settledAt(LETTER_EASE))
  );

  let t = 0;
  let dir: -1 | 0 | 1 = 0;
  let raf = 0;
  let lastT = 0;
  let unit = 0;
  let off: WordOffset = { x: 0, y: 0 };
  let on = false;

  const snap = (v: number) => {
    const d = window.devicePixelRatio || 1;
    return Math.round(v * d) / d;
  };

  const render = (k: number) => {
    const show = k > 0;
    if (show !== on) {
      on = show;
      if (show) word.setAttribute('data-on', '');
      else word.removeAttribute('data-on');
    }
    const moving = k > 0 && k < T_IN;
    word.toggleAttribute('data-moving', moving);

    // The glyph container sits on the viewport's centre (it is a child of the badge, so it is shifted by the offset).
    if (k <= 0) {
      word.style.removeProperty('--ew-wx');
      word.style.removeProperty('--ew-wy');
    } else {
      word.style.setProperty('--ew-wx', `${snap(off.x).toFixed(2)}px`);
      word.style.setProperty('--ew-wy', `${snap(off.y).toFixed(2)}px`);
    }

    // The N: out to its slot in the lockup, which is centred on the viewport.
    if (body) {
      if (k <= 0) body.style.removeProperty('translate');
      else {
        const e = N_EASE(clamp((k - WORD_DELAY_S) / N_SLIDE_S, 0, 1));
        const dx = (off.x + slot.n.dx * unit) * e;
        const dy = off.y * e;
        body.style.translate = moving ? `${dx.toFixed(2)}px ${dy.toFixed(2)}px` : `${snap(dx).toFixed(2)}px ${snap(dy).toFixed(2)}px`;
      }
    }

    glyphs.forEach((g, i) => {
      const f = cordLetterFrame(clamp((k - starts[i]) / durs[i], 0, 1), i, unit);
      g.style.opacity = f.opacity;
      g.style.transform = f.transform;
    });
  };

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  const loop = (now: number) => {
    raf = 0;
    if (dir === 0) return;
    const dt = clamp((now - lastT) / 1000, 0, 0.05);
    lastT = now;
    t = clamp(t + dir * dt * (dir > 0 ? 1 : RETREAT_SPEED), 0, T_IN);
    if ((dir > 0 && t >= T_IN) || (dir < 0 && t <= 0)) {
      dir = 0;
      render(t);
      return;
    }
    render(t);
    raf = requestAnimationFrame(loop);
  };

  const run = (next: 1 | -1) => {
    dir = next;
    if (!raf) {
      lastT = performance.now();
      raf = requestAnimationFrame(loop);
    }
  };

  return {
    get progress() {
      return t / T_IN;
    },
    play(unitPx, offset) {
      unit = unitPx;
      off = offset;
      if (reduce.matches) {
        stop();
        dir = 0;
        t = T_IN;
        render(t);
        return;
      }
      run(1);
    },
    retreat() {
      if (t <= 0 && dir === 0) return;
      if (reduce.matches) {
        this.reset();
        return;
      }
      t = Math.min(t, T_SETTLED);
      run(-1);
    },
    refit(unitPx, offset) {
      unit = unitPx;
      off = offset;
      if (t > 0) render(t);
    },
    reset() {
      stop();
      dir = 0;
      t = 0;
      render(0);
    },
    destroy() {
      this.reset();
    },
  };
}

/** The N's height on screen for a badge of radius R (CSS px). */
export const unitFromRadius = (r: number) => r * N_HEIGHT_PER_R;
