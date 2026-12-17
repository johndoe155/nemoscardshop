/**
 * A minimal window / document for the hero tests (vitest runs in a node environment here). Only what the hero code touches:
 * addEventListener (with capture), scrollY / scrollTo, location.hash, setInterval, and the root element's classList.
 */
type Handler = (e: unknown) => void;
interface Reg {
  fn: Handler;
  capture: boolean;
}

export class FakeWindow {
  scrollY = 0;
  innerHeight = 800;
  location = { hash: '' };
  scrollToCalls: Array<{ top: number }> = [];
  private regs = new Map<string, Reg[]>();
  private timers = new Map<number, () => void>();
  private nextTimer = 1;

  addEventListener(type: string, fn: Handler, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    const list = this.regs.get(type) ?? [];
    if (!list.some((r) => r.fn === fn && r.capture === capture)) list.push({ fn, capture });
    this.regs.set(type, list);
  }
  removeEventListener(type: string, fn: Handler, opts?: boolean | { capture?: boolean }) {
    const capture = typeof opts === 'boolean' ? opts : !!opts?.capture;
    this.regs.set(type, (this.regs.get(type) ?? []).filter((r) => !(r.fn === fn && r.capture === capture)));
  }
  scrollTo(arg: { top: number }) {
    this.scrollToCalls.push({ top: arg.top });
    this.scrollY = arg.top;
  }
  setInterval(fn: () => void) {
    const id = this.nextTimer++;
    this.timers.set(id, fn);
    return id;
  }
  clearInterval(id: number) {
    this.timers.delete(id);
  }
  /** Fire every live interval once (the controller's watchdog is a 1 s interval). */
  fireIntervals(times = 1) {
    for (let i = 0; i < times; i++) Array.from(this.timers.values()).forEach((fn) => fn());
  }
  get liveIntervals() {
    return this.timers.size;
  }
  /** Number of registered listeners, for one event type or all of them. */
  count(type?: string) {
    if (type) return (this.regs.get(type) ?? []).length;
    let n = 0;
    this.regs.forEach((l) => (n += l.length));
    return n;
  }
  dispatch(type: string, ev: Record<string, unknown> = {}) {
    const e = {
      defaultPrevented: false,
      stopped: false,
      cancelable: true,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.stopped = true;
      },
      ...ev,
    } as Record<string, unknown> & { defaultPrevented: boolean; stopped: boolean };
    (this.regs.get(type) ?? []).slice().forEach((r) => r.fn(e));
    return e;
  }
}

export function fakeDocument() {
  const classes = new Set<string>();
  return {
    classes,
    visibilityState: 'visible' as 'visible' | 'hidden',
    documentElement: {
      classList: {
        add: (c: string) => classes.add(c),
        remove: (c: string) => classes.delete(c),
        contains: (c: string) => classes.has(c),
      },
    },
  };
}

export class FakeResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}
