'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

const TICK_MS = 250;

export type RedirectState = 'running' | 'paused' | 'done';

/**
 * A pausable countdown that ends in `onElapsed`. It stops while the tab is hidden, and `pause()` holds it until `resume()`.
 * Resuming never leaves less than `resumeFloorMs`, so a visitor who paused with a second to go is not sent away the moment
 * they resume. The interval is cleared on every state change and on unmount, so nothing outlives the page.
 */
export function useAutoRedirect(totalMs: number, onElapsed: () => void, resumeFloorMs = 10_000) {
  const [paused, setPaused] = useState(false);
  const [hidden, setHidden] = useState(() => typeof document !== 'undefined' && document.hidden);
  const [done, setDone] = useState(false);
  const [remaining, setRemaining] = useState(totalMs);
  const left = useRef(totalMs);

  // Always call the latest callback without restarting the countdown when its identity changes.
  const elapsedRef = useRef(onElapsed);
  useEffect(() => {
    elapsedRef.current = onElapsed;
  });

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const running = !paused && !hidden && !done;
  useEffect(() => {
    if (!running) return;
    const base = left.current;
    const t0 = performance.now();
    const remainingNow = () => Math.max(0, base - (performance.now() - t0));
    const id = window.setInterval(() => {
      const ms = remainingNow();
      left.current = ms;
      setRemaining(ms);
      if (ms <= 0) {
        window.clearInterval(id);
        setDone(true);
        elapsedRef.current();
      }
    }, TICK_MS);
    return () => {
      window.clearInterval(id);
      left.current = remainingNow();
    };
  }, [running]);

  const pause = useCallback(() => setPaused(true), []);
  const resume = useCallback(() => {
    left.current = Math.max(left.current, resumeFloorMs);
    setRemaining(left.current);
    setPaused(false);
  }, [resumeFloorMs]);

  const state: RedirectState = done ? 'done' : paused ? 'paused' : 'running';
  return { state, seconds: Math.ceil(remaining / 1000), progress: remaining / totalMs, pause, resume };
}
