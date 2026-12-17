'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { ambience } from '@/lib/ambience';
import './ambienceToggle.css';

/**
 * Fixed bottom-right sound toggle. Pure view: all playback logic lives in lib/ambience.ts, a page-lifetime
 * singleton, so this component can re-render, remount (StrictMode) or sit through route changes without ever
 * touching the audio. Mounted once, in the root layout.
 *
 *   aria-pressed  = sound is ON (state === 'playing'); the accessible name stays constant, per the toggle-button pattern
 *   data-pulse    = the track is genuinely audible (playing, data buffered, volume > 0) → the two-ring pulse runs
 *   data-pending  = sound is wanted but not audible yet (buffering / start in flight) → the disc breathes until it
 *                   is, so "on, but silent" is never shown as if it were playing. aria-busy mirrors it.
 *   data-on       = solid disc (on) / hollow disc (off). No glyph: the disc is the control (see ambienceToggle.css).
 */
export function AmbienceToggle() {
  const { state, audible, pending } = useSyncExternalStore(
    ambience.subscribe,
    ambience.getSnapshot,
    ambience.getServerSnapshot,
  );

  useEffect(() => {
    ambience.init();
  }, []);

  const on = state === 'playing';

  return (
    <button
      type="button"
      className="amb-toggle"
      data-ambience-toggle=""
      data-on={on}
      data-pulse={on && audible}
      data-pending={on && pending}
      aria-label="Background sound"
      aria-pressed={on}
      aria-busy={on && pending}
      title={on ? 'Quiet, please' : 'Put the sound on'}
      onClick={() => ambience.toggle()}
    >
      {/* The disc is the button's ::before; the rings are siblings so each gets its own independent transform/opacity timeline */}
      <span className="amb-ring amb-ring--a" aria-hidden="true" />
      <span className="amb-ring amb-ring--b" aria-hidden="true" />
    </button>
  );
}
