import gsap from 'gsap';

/**
 * One-time intro for the flat gallery, in three phases:
 *   1. starts by itself:             the marquee streams for as long as the gallery sits below SETTLE_LINE
 *   2. SETTLE_LINE reached, timed:   sharp brake onto card 0 -> highlight -> collapse into the pile
 *   3. GROW_LINE reached, timed:     the pile grows to full size
 *
 * It animates CLONES in an overlay inside the grid; the real cards are only hidden, never re-posed.
 * The last frame uses the same pose function and measurements as the real pile, so removing the
 * overlay is a pixel match.
 *
 * Nothing is pinned and no scroll position is mapped to progress. Scroll position only (a) triggers
 * phases 2 and 3, once each, and (b) finishes the intro if the visitor scrolls past it before growth
 * has started. Growth, once started, always plays through.
 */

const SMALL = 0.44; // card scale while streaming
const SPEED = 22; // cards per second
const STREAM_S = 0.6; // minimum time the marquee is seen before it may brake
const BRAKE_CARDS = 8; // distance over which it brakes
const BRAKE_POWER = 4; // ease-out exponent: higher = sharper slowdown
const BRAKE_S = (BRAKE_POWER * BRAKE_CARDS) / SPEED; // starts exactly at marquee speed, so no jolt
// Times below are seconds since braking began.
const HIGHLIGHT = { at: BRAKE_S - 0.3, for: 0.45 };
const COLLAPSE = { at: BRAKE_S + 0.45, for: 1 };
const STACKED_AT = COLLAPSE.at + COLLAPSE.for;
const GROW_S = 1.2;
// Trigger lines: where the gallery's top edge has to get to, as a fraction of the screen height from the top.
const SETTLE_LINE = 0.45; // brake onto card 0 and stack
const GROW_LINE = 0.25; // grow the pile (higher up, so the pile is seen first)

/** How far the one-time intro has got. The caller keeps it, so a re-mount (resize, filter) resumes. */
export type EntranceStage = 'stream' | 'stacked' | 'growing';

export interface EntrancePose {
  x: number;
  y: number;
  rotation: number;
  scale: number;
  opacity: number;
  shade: number;
}

export interface EntranceMedia {
  src: string;
  poster?: string;
  video: boolean;
}

interface Options {
  grid: HTMLElement;
  cards: HTMLDivElement[];
  media: EntranceMedia[];
  eager: number; // cards the real gallery already loads at full size
  pose: (index: number, depth: number, px: number, py: number, pw: number) => EntrancePose;
  resume: EntranceStage;
  onStage: (stage: EntranceStage) => void;
  onDone: () => void;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
const span = (t: number, { at, for: length }: { at: number; for: number }) => clamp((t - at) / length);
const smooth = (t: number) => t * t * (3 - 2 * t);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mod = (v: number, n: number) => ((v % n) + n) % n;

export function mountGalleryEntrance({ grid, cards, media, eager, pose, resume, onStage, onDone }: Options): () => void {
  const first = cards[0];

  // ── Measurements, taken from the real cards ───────────────────────────────
  const total = cards.length;
  const px = first.offsetLeft;
  const py = first.offsetTop;
  const pw = first.offsetWidth;
  const ph = first.offsetHeight;
  const exactWidth = parseFloat(getComputedStyle(first).width) || pw; // card 0 is in grid flow: keep sub-pixels
  const gridWidth = grid.clientWidth;
  const spacing = pw * SMALL * 1.12;
  // Enough slots to cover the viewport on both sides, always a whole number of decks.
  const count = total * Math.max(1, Math.ceil((2 * window.innerWidth) / spacing / total + 0.5));

  /** Viewport box of the band the small marquee occupies. */
  const stageBox = () => {
    const top = grid.getBoundingClientRect().top + py + (ph * (1 - SMALL)) / 2;
    return { top, bottom: top + ph * SMALL };
  };

  const reached = (line: number) => grid.getBoundingClientRect().top <= window.innerHeight * line;

  // Growth was already triggered before a re-mount, or the page already sits past the stage
  // (restored scroll, deep link): nothing to play.
  if (resume === 'growing' || stageBox().top < 0) {
    onDone();
    return () => {};
  }

  // ── Overlay ───────────────────────────────────────────────────────────────
  const layer = document.createElement('div');
  layer.className = 'gstack-entrance';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  const pending: (() => void)[] = [];
  let ring: HTMLDivElement | null = null;

  const items = Array.from({ length: count }, (_, k) => {
    const i = k % total;
    const primary = k < total;
    const el = cards[i].cloneNode(true) as HTMLDivElement;
    el.removeAttribute('data-index');
    el.removeAttribute('draggable');
    el.style.display = '';
    el.style.position = 'absolute';
    el.style.width = `${i === 0 ? exactWidth : pw}px`;

    const m = media[i];
    let video = el.querySelector('video');
    let img = el.querySelector('img');
    if (video && !(primary && i < 4) && m.poster) {
      img = document.createElement('img');
      img.className = video.className;
      img.alt = '';
      video.replaceWith(img);
      video = null;
    }
    if (video) {
      const v = video;
      v.muted = true; // cloneNode does not carry the property React set
      pending.push(() => void v.play().catch(() => {}));
    } else if (img) {
      const target = img;
      const full = m.video ? (m.poster ?? '') : m.src;
      target.removeAttribute('src');
      target.loading = 'eager';
      target.decoding = 'async';
      pending.push(() => {
        // Stream-only cards use an optimised rendition: 40+ full-size decodes would stutter.
        if (i < eager) {
          target.src = full;
        } else {
          target.onerror = () => { target.onerror = null; target.src = full; };
          target.src = `/_next/image?url=${encodeURIComponent(full)}&w=384&q=75`;
        }
      });
    }

    if (k === 0) {
      ring = document.createElement('div');
      ring.className = 'gstack-ring';
      el.appendChild(ring);
    }
    layer.appendChild(el);

    let final: EntrancePose = { x: px, y: py, rotation: -1.5, scale: 1, opacity: 1, shade: 0 };
    if (i > 0) final = pose(i, i - 1, px, py, pw);
    return {
      el,
      shade: el.querySelector<HTMLElement>('.gstack-shade'),
      i,
      primary,
      final,
      z: i === 0 ? 40 : Math.max(0, 4 - i), // same order as the real pile
    };
  });

  grid.appendChild(layer);
  grid.dataset.entrance = 'on';

  // ── Frame ─────────────────────────────────────────────────────────────────
  let phase: 'stream' | 'settle' | 'stacked' | 'growing' | 'done' = resume === 'stacked' ? 'stacked' : 'stream';
  let drift = 0; // free-running marquee position, in cards
  let streamed = 0; // seconds the marquee has been on screen
  let elapsed = resume === 'stacked' ? STACKED_AT : 0; // seconds since braking began
  let grown = 0; // seconds since growth was triggered
  let settleCued = false; // SETTLE_LINE has been reached; latched, so scrolling back does not cancel it

  const render = () => {
    // Braking runs from `count - BRAKE_CARDS` to `count`; `count` puts card 0 dead centre.
    const offset =
      phase === 'stream' ? drift : count - BRAKE_CARDS * (1 - clamp(elapsed / BRAKE_S)) ** BRAKE_POWER;
    const highlight = smooth(span(elapsed, HIGHLIGHT));
    const collapse = span(elapsed, COLLAPSE);
    const grow = smooth(clamp(grown / GROW_S));
    const size = lerp(SMALL, 1, grow);
    const glow = highlight * (1 - grow);
    const reach = window.innerWidth + pw;

    items.forEach((it, k) => {
      const rel = mod(k - offset + count / 2, count) - count / 2;
      // Nearest cards tuck in first; every card has arrived when collapse = 1.
      const c = smooth(clamp(collapse * 1.3 - (Math.min(Math.abs(rel), 6) / 6) * 0.3));
      const f = it.final;
      const hero = k === 0;
      const x = px + lerp(rel * spacing, (f.x - px) * size, c);
      const y = py + lerp(0, (f.y - py) * size, c) - (hero ? 10 * glow : 0);
      const scale = lerp(SMALL, f.scale * size, c) * (hero ? 1 + 0.16 * glow : 1);
      const opacity = lerp(1, it.primary ? f.opacity : 0, c);
      const shown = opacity > 0.001 && Math.abs(x - px) < reach;
      it.el.style.visibility = shown ? 'visible' : 'hidden';
      if (!shown) return;
      it.el.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${f.rotation * c}deg) scale(${scale})`;
      it.el.style.opacity = String(opacity);
      it.el.style.zIndex = String(hero ? it.z : c > 0.5 ? it.z : 10);
      if (it.shade) it.shade.style.opacity = String(hero ? 0 : lerp(0.55 * highlight, f.shade, c));
    });
    if (ring) (ring as HTMLDivElement).style.opacity = String(glow);
  };

  // ── Drivers ───────────────────────────────────────────────────────────────
  let near = false; // the gallery is close to the viewport
  let ticking = false;

  const tryGrow = () => {
    if (phase !== 'stacked' || !reached(GROW_LINE)) return;
    phase = 'growing';
    onStage('growing');
  };

  const tick = (_time: number, delta: number) => {
    const dt = Math.min(delta, 50) / 1000; // a stalled or hidden tab never skips the animation ahead
    const box = stageBox();
    const vh = window.innerHeight;

    if (phase === 'stream') {
      // The stream drifts whenever it is near; the countdown only runs while it can actually be seen.
      const slack = (box.bottom - box.top) * 0.1;
      // Fully in from below and not yet gone above. A top edge cut off by a quick scroll still counts.
      const onScreen = box.bottom > 0 && box.bottom <= vh + slack;
      const step = SPEED * dt;
      if (onScreen) streamed += dt;
      settleCued ||= reached(SETTLE_LINE);
      const gap = mod(-drift - BRAKE_CARDS, total); // cards to go before the braking point
      if (settleCued && onScreen && streamed >= STREAM_S && gap <= step) {
        // The stream repeats every `total` cards, so this jump shows the same picture,
        // and it makes slot 0 (the hero) the card that arrives.
        phase = 'settle';
        elapsed = (step - gap) / SPEED;
      } else {
        drift = mod(drift + step, count);
      }
      render();
    } else if (phase === 'settle') {
      if (box.top >= vh) return; // scrolled back above it: hold the frame
      elapsed = Math.min(STACKED_AT, elapsed + dt);
      render();
      if (elapsed >= STACKED_AT) {
        phase = 'stacked';
        onStage('stacked');
        tryGrow(); // the page may already be past the growth line
        syncTicker();
      }
    } else if (phase === 'growing') {
      grown += dt;
      render();
      if (grown >= GROW_S) finish(); // the real cards are identical to the last frame
    }
  };
  const setTicking = (on: boolean) => {
    if (on === ticking) return;
    ticking = on;
    if (on) gsap.ticker.add(tick);
    else gsap.ticker.remove(tick);
  };
  // Growth plays to the end wherever the page goes; phase 1 only runs near the viewport.
  const syncTicker = () => setTicking(phase === 'growing' || (near && (phase === 'stream' || phase === 'settle')));

  // Images load, and the stream runs, only while the gallery is near the viewport.
  const io = new IntersectionObserver(([entry]) => {
    near = entry.isIntersecting;
    if (near) pending.splice(0).forEach((load) => load());
    tryGrow(); // a re-mounted pile may already be past the growth line
    syncTicker();
  }, { rootMargin: '100% 0px' });

  const onScroll = () => {
    if (grid.clientWidth !== gridWidth) return; // reflow from a resize: the re-mount re-measures
    if (phase === 'growing') return; // growth is never cut short or driven by scrolling
    if (stageBox().bottom <= 0) {
      finish(); // scrolled past: never leave a half-played intro behind
    } else {
      tryGrow();
      syncTicker();
    }
  };

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onMotion = () => {
    if (motion.matches) finish();
  };

  const teardown = () => {
    phase = 'done';
    io.disconnect();
    window.removeEventListener('scroll', onScroll);
    motion.removeEventListener('change', onMotion);
    setTicking(false);
    layer.remove();
    delete grid.dataset.entrance;
  };

  const finish = () => {
    if (phase === 'done') return;
    teardown();
    onDone();
  };

  render();
  window.addEventListener('scroll', onScroll, { passive: true });
  motion.addEventListener('change', onMotion);
  io.observe(grid);

  return () => {
    if (phase !== 'done') teardown();
  };
}
