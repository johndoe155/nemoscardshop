'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useThree } from '@react-three/fiber';

/**
 * WebGL context-loss handling shared by every <Canvas> on the site (hero, Pit, Forge).
 *
 * Browsers, iOS Safari above all, drop a canvas's GL context under memory or GPU pressure. Without handling, the canvas
 * goes blank or freezes and nothing ever tells the user or the page. The pieces:
 *
 *   useContextRecovery(label)  in the component that renders the <Canvas>. Tracks loss, gives the browser a few seconds to
 *                              restore the context, then rebuilds the canvas (new key = new renderer = new GL context) a
 *                              limited number of times, then gives up so the caller can show a fallback.
 *   <ContextGuard />           inside the <Canvas>. Listens for 'webglcontextlost' / 'webglcontextrestored' and reports them.
 *
 * Wire-up in the owner:
 *   const recovery = useContextRecovery('name');
 *   recovery.gaveUp ? <Fallback /> : (
 *     <Canvas key={recovery.canvasKey} frameloop={recovery.contextLost ? 'never' : 'always'} ...>
 *       <ContextGuard label="name" onLost={recovery.onLost} onRestored={recovery.onRestored} />
 *       ...
 *     </Canvas>
 *   )
 */

/** How long a lost context gets to come back on its own before the canvas is rebuilt from scratch. */
export const CONTEXT_RESTORE_TIMEOUT_MS = 3000;
/** Rebuilds attempted after a context is lost for good; once spent, `gaveUp` turns true. */
export const MAX_CANVAS_REBUILDS = 2;

export interface ContextRecovery {
  /** true from 'webglcontextlost' until the context is restored or the canvas rebuilt: pause the frameloop meanwhile. */
  contextLost: boolean;
  /** pass as `key` to <Canvas>: bumping it throws the renderer away and builds a new one. */
  canvasKey: number;
  /** restoring and rebuilding both failed: stop rendering the canvas and show a fallback instead. */
  gaveUp: boolean;
  onLost: () => void;
  onRestored: () => void;
}

export function useContextRecovery(label: string): ContextRecovery {
  const [contextLost, setContextLost] = useState(false);
  const [canvasKey, setCanvasKey] = useState(0);
  const [gaveUp, setGaveUp] = useState(false);
  const rebuilds = useRef(0);
  const restoreTimer = useRef<number | null>(null);

  const clearRestoreTimer = useCallback(() => {
    if (restoreTimer.current !== null) {
      window.clearTimeout(restoreTimer.current);
      restoreTimer.current = null;
    }
  }, []);

  const onLost = useCallback(() => {
    setContextLost(true);
    clearRestoreTimer();
    // If the browser does not hand the context back in time (common under memory pressure), rebuild the canvas;
    // after a couple of failed rebuilds stop trying and let the caller show its fallback.
    restoreTimer.current = window.setTimeout(() => {
      restoreTimer.current = null;
      if (rebuilds.current >= MAX_CANVAS_REBUILDS) {
        console.warn(`[${label}] WebGL context could not be recovered; giving up`);
        setGaveUp(true);
        return;
      }
      rebuilds.current += 1;
      console.warn(`[${label}] WebGL context not restored; rebuilding canvas (${rebuilds.current}/${MAX_CANVAS_REBUILDS})`);
      setContextLost(false);
      setCanvasKey((k) => k + 1);
    }, CONTEXT_RESTORE_TIMEOUT_MS);
  }, [clearRestoreTimer, label]);

  const onRestored = useCallback(() => {
    clearRestoreTimer();
    setContextLost(false);
  }, [clearRestoreTimer]);

  useEffect(() => clearRestoreTimer, [clearRestoreTimer]);

  return { contextLost, canvasKey, gaveUp, onLost, onRestored };
}

/**
 * Lives inside <Canvas>. Reports WebGL context loss / restoration, and restarts the render loop whenever the frameloop goes
 * back to 'always': the loop stops by itself while frameloop is 'never' and needs a nudge to start again.
 *
 * three already calls preventDefault() on 'webglcontextlost' (which is what allows the browser to restore the context later)
 * and skips rendering while the context is gone; we do it as well so that does not depend on the three version. Textures,
 * programs and buffers are re-uploaded by three itself after 'webglcontextrestored'.
 */
export function ContextGuard({
  label,
  onLost,
  onRestored,
}: {
  label: string;
  onLost: () => void;
  onRestored: () => void;
}) {
  const gl = useThree((s) => s.gl);
  const frameloop = useThree((s) => s.frameloop);
  const invalidate = useThree((s) => s.invalidate);

  useEffect(() => {
    const el = gl.domElement;
    const handleLost = (e: Event) => {
      e.preventDefault();
      console.warn(`[${label}] WebGL context lost; waiting for the browser to restore it`);
      onLost();
    };
    const handleRestored = () => {
      console.info(`[${label}] WebGL context restored`);
      onRestored();
      invalidate();
    };
    el.addEventListener('webglcontextlost', handleLost, false);
    el.addEventListener('webglcontextrestored', handleRestored, false);
    return () => {
      el.removeEventListener('webglcontextlost', handleLost, false);
      el.removeEventListener('webglcontextrestored', handleRestored, false);
    };
  }, [gl, invalidate, label, onLost, onRestored]);

  useEffect(() => {
    if (frameloop === 'always') invalidate();
  }, [frameloop, invalidate]);

  return null;
}
