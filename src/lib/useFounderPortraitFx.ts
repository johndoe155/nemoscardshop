import { useEffect, type RefObject } from 'react';

/**
 * Drives the founder portrait's two states by flipping data attributes on its container (no React re-renders):
 *   data-engaged="true"  -> hover (mouse/pen) or press-and-hold (touch); CSS stops the shiver and starts the glint.
 *   data-inview="false"  -> card is off-screen; CSS pauses the shiver so it costs nothing.
 * Everything visual lives in globals.css (.founder-portrait / .founder-shiver / .founder-glint).
 */
export function useFounderPortraitFx(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    let engaged = false;
    let touchId: number | null = null; // the finger that is currently holding the portrait

    const set = (on: boolean) => {
      if (engaged === on) return;
      engaged = on;
      el.dataset.engaged = on ? 'true' : 'false';
    };
    const release = () => {
      touchId = null;
      set(false);
    };
    const isOutside = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };

    const onEnter = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') set(true);
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (touchId !== null) return; // ignore extra fingers
        touchId = e.pointerId;
      }
      set(true);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        // Touch pointers are implicitly captured, so pointerleave won't fire while the finger is still down.
        if (e.pointerId === touchId && isOutside(e)) release();
      } else {
        set(true); // re-engage if a pointercancel dropped the state while the mouse is still over the card
      }
    };
    const onUp = (e: PointerEvent) => {
      // A mouse click-release is still hovering, so only touch ends the state on pointerup.
      if (e.pointerType === 'touch' && e.pointerId === touchId) release();
    };
    const onCancel = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId === touchId) release();
      } else {
        set(false);
      }
    };
    const onLeave = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        if (e.pointerId === touchId) release();
      } else {
        set(false);
      }
    };
    // Long-press must not open the image/context menu or start a text selection.
    const onContextMenu = (e: Event) => {
      if (touchId !== null || (e as PointerEvent).pointerType === 'touch') e.preventDefault();
    };
    const onSelectStart = (e: Event) => {
      if (touchId !== null) e.preventDefault();
    };

    el.addEventListener('pointerenter', onEnter);
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onCancel);
    el.addEventListener('pointerleave', onLeave);
    el.addEventListener('contextmenu', onContextMenu);
    el.addEventListener('selectstart', onSelectStart);
    window.addEventListener('blur', release);

    // Pause the shiver while the card is off-screen.
    let io: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(([entry]) => {
        el.dataset.inview = entry.isIntersecting ? 'true' : 'false';
        if (!entry.isIntersecting) release();
      });
      io.observe(el);
    }

    return () => {
      el.removeEventListener('pointerenter', onEnter);
      el.removeEventListener('pointerdown', onDown);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
      el.removeEventListener('pointercancel', onCancel);
      el.removeEventListener('pointerleave', onLeave);
      el.removeEventListener('contextmenu', onContextMenu);
      el.removeEventListener('selectstart', onSelectStart);
      window.removeEventListener('blur', release);
      io?.disconnect();
    };
  }, [ref]);
}
