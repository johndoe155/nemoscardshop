/**
 * Nemo's Card Shop — persistent background sound.
 *
 * One module-level singleton that owns a single HTMLAudioElement for the life of the page. It is deliberately
 * independent of React: the toggle button (components/AmbienceToggle.tsx) is only a view that subscribes to it, so
 * route changes, re-renders and hot reloads never restart or double up the track. (lib/sounds.ts is the separate,
 * procedural Web Audio layer for UI effects and is untouched.)
 *
 * ── State machine ────────────────────────────────────────────────────────────────────────────────────────────────
 * `state` records INTENT. `audio.paused` is never used to infer what the user wants; it is only used mechanically.
 *
 *   idle              never started (autoplay blocked / nothing tried yet). Unlock listeners armed.
 *   playing           the user (or the first-interaction unlock) wants sound and nobody has taken it away.
 *   muted_by_user     the user toggled sound off. Nothing but the toggle can leave this state. Persisted.
 *   paused_by_system  we (or the OS) paused a `playing` track: tab hidden, window blurred, page hide/unload, audio
 *                     focus stolen. Resumes by itself when the page is back. Unlock listeners armed as a safety net.
 *
 *     idle ─(unlock / toggle)─▶ playing ─(toggle)─▶ muted_by_user ─(toggle)─▶ playing
 *                                  │ ▲
 *               (hide/blur/pagehide)│ │(visible/focus/pageshow, or any interaction if play() is still blocked)
 *                                  ▼ │
 *                            paused_by_system ─(toggle)─▶ playing
 *
 * `audible` is separate and is computed from the media element itself, never from our own bookkeeping: not paused,
 * not ended, enough data to keep going, not muted AND an output level that can actually be heard (volume > 0). It is
 * re-evaluated on every relevant media event (`playing`, `pause`, `waiting`, `volumechange`, `timeupdate`, …), so it
 * drives the ring pulse and can never claim sound while the element is silent. `pending` (= intent `playing`, not yet
 * audible) is the honest in-between: the click was accepted but sound has not started (buffering, play() in flight).
 *
 * ── Volume fade ──────────────────────────────────────────────────────────────────────────────────────────────────
 * Every (re)start begins at volume 0 and ramps up. The ramp is the one place that could leave the element running at
 * volume 0 forever, so it is built to be unable to: one clock (performance.now) for start and every step, elapsed time
 * and the written volume both clamped to their valid ranges, every write guarded, timer-driven (no dependence on
 * requestAnimationFrame cadence), and a `timeupdate` self-heal that lands any running track on the target level if a
 * ramp ever dies. (HTMLMediaElement.volume throws IndexSizeError outside 0..1; see `setElementVolume`.)
 *
 * ── Races ────────────────────────────────────────────────────────────────────────────────────────────────────────
 * Every play() request and every pause takes a new `playToken`. A play() promise that settles after a newer request
 * (rapid toggling, tab switching mid-start) sees a stale token and is ignored, so a late `AbortError` /
 * `NotAllowedError` can never flip the state of a newer decision, and a late success can never un-mute the user.
 *
 * ── Loading ──────────────────────────────────────────────────────────────────────────────────────────────────────
 * The MP3 URL is attached to the element only once the page has finished loading (or at the first play request,
 * whichever is first). A media element with a `src` holds back `window.load` until its first bytes arrive, which on a
 * slow link would stall everything that waits for `load` (the preloader progress, hero gate…) and compete with the
 * site's own assets. A muted visitor never downloads the file at all.
 */

export type AmbienceState = 'idle' | 'playing' | 'muted_by_user' | 'paused_by_system';

export interface AmbienceSnapshot {
  state: AmbienceState;
  /** The track is genuinely advancing AND can be heard right now (drives the ring pulse). */
  audible: boolean;
  /** Sound is wanted (`state === 'playing'`) but is not audible yet: buffering / start in flight. */
  pending: boolean;
  /** The source could not be loaded / decoded (after retries). The control stays usable and retries on demand. */
  failed: boolean;
}

export const AMBIENCE_CONFIG = {
  src: '/audio/ambience.mp3',
  /**
   * Playback volume, 0..1. The shipped track is mastered very quietly (peaks ≈ -31 dBFS), and HTMLMediaElement
   * cannot amplify past 1.0, so the default is full scale; lower it if you swap in a louder file.
   * (iOS ignores element volume entirely and always plays at the device volume.)
   */
  volume: 1,
  /** Gentle fade-in on every (re)start so the loop never pops in. Cancelled by any pause. */
  fadeInMs: 700,
  /** localStorage key remembering an explicit "off" across reloads. */
  storageKey: 'nemo:ambience',
  /** Stalled for this long while we want playback → reload the source and try again. */
  stallRecoveryMs: 5000,
  /** Back-off between automatic reload attempts after a media error. Length = max attempts. */
  errorRetryMs: [1500, 5000, 15000],
} as const;

const SERVER_SNAPSHOT: AmbienceSnapshot = { state: 'idle', audible: false, pending: false, failed: false };

/** Below this element volume the track is treated as silent (the ring must not pulse for a muted-by-gain track). */
const AUDIBLE_MIN_VOLUME = 0.02;
/** Fade tick. Timer-driven on purpose: a busy render loop (WebGL) must not decide whether the ramp finishes. */
const FADE_STEP_MS = 30;

/** Events that can satisfy browser autoplay policy. pointerdown/keydown/mousedown count on desktop; touch needs
 *  pointerup/touchend/click (a touch `pointerdown` is NOT an activation), so all of them are tried, last one wins. */
const UNLOCK_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'] as const;

type PlayResult = 'ok' | 'blocked' | 'aborted' | 'error' | 'stale';

class AmbienceController {
  private audio: HTMLAudioElement | null = null;
  private state: AmbienceState = 'idle';
  private audible = false;
  private failed = false;
  private snapshot: AmbienceSnapshot = SERVER_SNAPSHOT;
  private listeners = new Set<() => void>();

  private volume: number = AMBIENCE_CONFIG.volume;
  private initialised = false;
  private destroyed = false;

  /** Bumped by every play request and every pause; a settling play() whose token is old is ignored. */
  private playToken = 0;
  /** A pessimistic (non-user) start is in flight; used to de-duplicate resume triggers that fire together. */
  private attempting = false;
  private autoplayTried = false;

  private unlockArmed = false;
  private fadeTimer: ReturnType<typeof setTimeout> | null = null;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private errorRetries = 0;
  /** Consecutive AbortErrors we did not cause ourselves; bounded so a misbehaving engine cannot loop us. */
  private abortRetries = 0;

  /** False where the platform ignores `audio.volume` (iOS always plays at device volume): the fade is skipped there. */
  private hasVolumeControl = true;
  /** The MP3 URL is attached lazily (see "Loading" in the header). */
  private sourceAttached = false;
  /** performance.now() of the last sign of download progress; lets stall recovery tell "slow" from "dead". */
  private lastProgressAt = 0;

  private teardown: Array<() => void> = [];

  // ── external-store plumbing (React useSyncExternalStore) ────────────────────────────────────────────────────────

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): AmbienceSnapshot => this.snapshot;

  getServerSnapshot = (): AmbienceSnapshot => SERVER_SNAPSHOT;

  private publish() {
    const pending = this.state === 'playing' && !this.audible;
    const s = this.snapshot;
    if (s.state === this.state && s.audible === this.audible && s.pending === pending && s.failed === this.failed) return;
    this.snapshot = { state: this.state, audible: this.audible, pending, failed: this.failed };
    this.listeners.forEach((fn) => fn());
  }

  private setState(next: AmbienceState) {
    if (this.state !== next) {
      this.state = next;
      // Unlock listeners are armed exactly while we are waiting for a gesture to (re)start playback.
      if (next === 'idle' || next === 'paused_by_system') this.armUnlock();
      else this.disarmUnlock();
    }
    this.publish();
  }

  // ── lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────────

  /** Idempotent. Safe to call from every mount (React StrictMode, hot reload, several consumers). */
  init() {
    if (this.initialised || this.destroyed || typeof window === 'undefined') return;
    this.initialised = true;

    const audio = new Audio();
    audio.preload = 'auto';
    audio.loop = true; // gapless on every engine that supports it; `ended` below is the safety net
    audio.muted = false;
    this.hasVolumeControl = this.detectVolumeControl(audio);
    this.setElementVolumeOn(audio, this.volume);
    try {
      // Keeps Cast / AirPlay pickers from adopting a background loop.
      (audio as HTMLAudioElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    } catch {
      /* not supported: irrelevant */
    }
    // No `src` yet: see "Loading" in the header. ensureSource() attaches it after window.load or at the first play.
    this.audio = audio;

    this.bindMedia(audio);
    this.bindLifecycle();

    // An explicit "off" survives reloads: stay muted, don't even arm the unlock (and never download the file).
    if (this.readPersistedMute()) {
      this.state = 'muted_by_user';
      this.publish();
      return;
    }

    // idle: arm the first-interaction unlock right away (a tap during the preloader must work), and make one quiet
    // attempt once the page has loaded, in case the browser already allows sound (high media-engagement score,
    // installed PWA, autoplay allowed for the site, bfcache restore…).
    this.armUnlock();
    this.afterPageLoad(() => {
      this.ensureSource();
      this.tryAutoplay();
    });
  }

  /** Run `fn` once the page's own load has finished (immediately, in a fresh task, if it already has). */
  private afterPageLoad(fn: () => void) {
    const run = () => {
      if (this.destroyed) return;
      // setTimeout 0: let the `load` event finish dispatching first so we never extend it.
      setTimeout(() => {
        if (!this.destroyed) fn();
      }, 0);
    };
    if (document.readyState === 'complete') {
      run();
      return;
    }
    window.addEventListener('load', run, { once: true });
    this.teardown.push(() => window.removeEventListener('load', run));
  }

  /** Attach the MP3 to the element (once). Cheap to call from anywhere that is about to need it. */
  private ensureSource() {
    const audio = this.audio;
    if (!audio || this.sourceAttached) return;
    this.sourceAttached = true;
    this.lastProgressAt = performance.now();
    audio.src = AMBIENCE_CONFIG.src;
  }

  /** iOS Safari ignores writes to `volume` (it reads back 1): detect that instead of assuming. */
  private detectVolumeControl(audio: HTMLAudioElement): boolean {
    try {
      audio.volume = 0.5;
      return Math.abs(audio.volume - 0.5) < 0.01;
    } catch {
      return false;
    }
  }

  /** Full teardown: used when the module is hot-replaced. */
  destroy() {
    this.destroyed = true;
    this.pauseNow();
    this.disarmUnlock();
    this.clearTimers();
    this.teardown.forEach((off) => off());
    this.teardown = [];
    if (this.audio) {
      try {
        this.audio.removeAttribute('src');
        this.audio.load();
      } catch {
        /* ignore */
      }
    }
    this.audio = null;
    this.listeners.clear();
  }

  // ── public controls ─────────────────────────────────────────────────────────────────────────────────────────────

  /** The toggle button. `playing` → muted_by_user; anything else → playing (a click is a valid gesture). */
  toggle() {
    if (!this.audio) this.init();
    if (!this.audio) return;

    if (this.state === 'playing') {
      this.writePersistedMute(true);
      this.setState('muted_by_user');
      this.pauseNow();
      return;
    }

    this.writePersistedMute(false);
    this.setState('playing'); // optimistic: the click carries the activation, so this is not expected to fail
    void this.start(true);
  }

  setVolume(v: number) {
    this.volume = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : this.volume;
    if (!this.fadeTimer) this.setElementVolume(this.volume);
  }

  // ── starting playback ───────────────────────────────────────────────────────────────────────────────────────────

  /** The single place that calls audio.play(). Never throws, never leaves an unhandled rejection. */
  private async tryPlay(): Promise<PlayResult> {
    const audio = this.audio;
    if (!audio) return 'error';
    this.ensureSource(); // a tap can arrive before window.load: the source must exist before play()
    const token = ++this.playToken;
    try {
      if (audio.error) audio.load(); // clear a previous media error so the new play() can actually fetch
      audio.muted = false;
      if (audio.paused) {
        // Start silent and fade up (see fadeIn). Only when actually paused: a redundant attempt on an already
        // playing track must not drag the volume back to zero.
        this.cancelFade();
        this.setElementVolume(AMBIENCE_CONFIG.fadeInMs > 0 ? 0 : this.volume);
      }
      await audio.play();
      return token === this.playToken ? 'ok' : 'stale';
    } catch (err) {
      if (token !== this.playToken) return 'stale';
      const name = (err as { name?: string } | null)?.name;
      if (name === 'NotAllowedError') return 'blocked';
      if (name === 'AbortError') return 'aborted';
      return 'error';
    }
  }

  /**
   * Start (or resume) playback and settle the state from the outcome.
   * `force` = a user gesture requested it (optimistic `playing` already set); otherwise it is a quiet attempt
   * (unlock / resume / autoplay) and state only advances to `playing` once play() has really succeeded.
   */
  private async start(force = false): Promise<void> {
    if (!this.audio) return;
    if (!force && this.attempting) return;
    this.attempting = true;
    const myToken = this.playToken + 1; // tryPlay() will take exactly this token
    const result = await this.tryPlay();
    if (this.playToken === myToken) this.attempting = false;

    switch (result) {
      case 'stale': // a newer play()/pause() took over (token bumped): it owns the outcome
        return;

      case 'aborted':
        // tryPlay() only reports `aborted` when the token is still current, i.e. the interruption did NOT come from
        // our own pause()/play() bookkeeping (those make the result `stale`): the engine dropped the request (a
        // browser-initiated load, source swap, OS audio interruption). Nobody else will retry it, so an optimistic
        // `playing` would sit there silent forever. Retry a bounded number of times, then roll back honestly.
        if (this.state === 'playing') {
          if (this.abortRetries++ < 2) void this.start(true);
          else this.setState(document.hidden ? 'paused_by_system' : 'idle');
        }
        return;

      case 'ok':
        this.errorRetries = 0;
        this.abortRetries = 0;
        this.setFailed(false);
        if (this.state !== 'playing') this.setState('playing');
        this.fadeIn();
        return;

      case 'blocked':
        // Autoplay policy said no. Roll back an optimistic `playing` and wait for the next gesture.
        if (this.state === 'playing') this.setState(document.hidden ? 'paused_by_system' : 'idle');
        else this.armUnlock();
        return;

      case 'error':
      default:
        if (this.state === 'playing') this.setState('idle');
        this.setFailed(true);
        this.scheduleErrorRetry();
        return;
    }
  }

  /** One quiet attempt at load (or on first visibility, if the tab was opened in the background). */
  private tryAutoplay() {
    if (this.autoplayTried || this.state !== 'idle') return;
    if (!this.sourceAttached) return; // retried once the page has loaded (see init)
    if (document.hidden) return; // retried from onVisible
    this.autoplayTried = true;
    void this.start(false);
  }

  /**
   * Volume ramp 0 → target. Cancelled by pauseNow(); never touches a track that is no longer wanted.
   *
   * Why this is written the way it is: the previous version drove the ramp from requestAnimationFrame and mixed two
   * clocks (`performance.now()` for the start, the rAF timestamp for each step). The rAF timestamp is the frame's
   * start time and routinely PRECEDES a performance.now() read taken earlier in the same frame, so on a busy page
   * (WebGL) the first step computed a negative elapsed time → a negative volume → `audio.volume = -0.03` throws
   * IndexSizeError inside the rAF callback → the ramp died at volume 0 while the element kept "playing" silently.
   */
  private fadeIn() {
    const audio = this.audio;
    if (!audio || !this.hasVolumeControl || this.fadeTimer) return; // a running ramp already lands on this.volume
    const from = audio.volume;
    const ms = AMBIENCE_CONFIG.fadeInMs;
    if (ms <= 0 || from >= this.volume - 0.005) {
      this.setElementVolume(this.volume);
      return;
    }
    const t0 = performance.now();
    const step = () => {
      this.fadeTimer = null;
      if (!this.audio || this.state !== 'playing') return;
      const k = Math.min(1, Math.max(0, (performance.now() - t0) / ms)); // one clock, clamped to 0..1
      const eased = 1 - (1 - k) * (1 - k);
      this.setElementVolume(from + (this.volume - from) * eased);
      if (k < 1) this.fadeTimer = setTimeout(step, FADE_STEP_MS);
    };
    step();
  }

  private cancelFade() {
    if (this.fadeTimer) clearTimeout(this.fadeTimer);
    this.fadeTimer = null;
  }

  /** The only place that writes `audio.volume` after init: clamped to 0..1 and guarded, because an out-of-range
   *  value throws IndexSizeError, and a throw in a timer/event callback must never be able to strand playback. */
  private setElementVolume(v: number) {
    if (this.audio) this.setElementVolumeOn(this.audio, v);
  }

  private setElementVolumeOn(audio: HTMLAudioElement, v: number) {
    if (!this.hasVolumeControl) return;
    const clamped = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : this.volume;
    try {
      audio.volume = clamped;
    } catch {
      /* never let a volume write break playback */
    }
  }

  /** Self-heal, run from `timeupdate` (≈4 Hz while sound runs): a track that is playing, wanted, and not mid-fade must
   *  be at the target level. If a ramp ever dies (starved timer, throw, interrupted), land it instead of staying silent. */
  private healVolume() {
    const audio = this.audio;
    if (!audio || !this.hasVolumeControl || this.fadeTimer || this.state !== 'playing' || audio.paused) return;
    if (audio.volume < this.volume - 0.005) this.setElementVolume(this.volume);
  }

  /** Recompute `audible` from the element itself and publish if it changed. */
  private syncAudible() {
    const a = this.audio;
    const next =
      !!a &&
      !a.paused &&
      !a.ended &&
      !a.muted &&
      a.readyState >= 3 && // HAVE_FUTURE_DATA: it can keep going, not merely "has started"
      (!this.hasVolumeControl || a.volume >= AUDIBLE_MIN_VOLUME);
    if (next !== this.audible) {
      this.audible = next;
      this.publish();
    }
  }

  // ── stopping playback ───────────────────────────────────────────────────────────────────────────────────────────

  /** Immediately silence the element and invalidate every in-flight play() (they will settle as `stale`). */
  private pauseNow() {
    this.playToken++;
    this.attempting = false;
    this.cancelFade();
    this.clearStallTimer();
    const audio = this.audio;
    if (!audio) return;
    try {
      audio.pause();
    } catch {
      /* ignore */
    }
    this.syncAudible(); // paused → not audible
  }

  /** Pause because of the environment (never because of the user). Remembers that we were playing. */
  private systemPause() {
    this.pauseNow(); // always: it also kills a not-yet-resolved quiet start so it cannot sound in the background
    if (this.state === 'playing') this.setState('paused_by_system');
  }

  /** Resume only what the system took away. idle and muted_by_user are never resumed from here. */
  private resumeIfEligible() {
    if (this.state !== 'paused_by_system') return;
    if (document.hidden) return;
    void this.start(false);
  }

  // ── autoplay unlock ─────────────────────────────────────────────────────────────────────────────────────────────

  private onUnlock = (e: Event) => {
    if (!e.isTrusted) return; // scripted events are not user activation
    if (this.state !== 'idle' && this.state !== 'paused_by_system') return;
    // The toggle owns its own gestures. Letting the unlock start playback on the very pointerdown that is about to
    // become a click on the toggle would make that click immediately mute it again.
    const target = e.target as Element | null;
    if (target && typeof target.closest === 'function' && target.closest('[data-ambience-toggle]')) return;
    void this.start(true);
  };

  private armUnlock() {
    if (this.unlockArmed || this.destroyed || typeof window === 'undefined') return;
    this.unlockArmed = true;
    for (const type of UNLOCK_EVENTS) {
      window.addEventListener(type, this.onUnlock, { capture: true, passive: true });
    }
  }

  private disarmUnlock() {
    if (!this.unlockArmed || typeof window === 'undefined') return;
    this.unlockArmed = false;
    for (const type of UNLOCK_EVENTS) {
      window.removeEventListener(type, this.onUnlock, { capture: true } as EventListenerOptions);
    }
  }

  // ── media element events ────────────────────────────────────────────────────────────────────────────────────────

  private bindMedia(audio: HTMLAudioElement) {
    const on = <K extends keyof HTMLMediaElementEventMap>(type: K, fn: () => void) => {
      audio.addEventListener(type, fn);
      this.teardown.push(() => audio.removeEventListener(type, fn));
    };

    on('playing', () => {
      this.clearStallTimer();
      this.syncAudible(); // `playing` alone is not proof of sound: the level is checked too (see syncAudible)
    });

    // Anything that can change whether sound is actually coming out re-derives `audible` from the element.
    on('volumechange', () => this.syncAudible());
    on('waiting', () => this.syncAudible());
    on('canplay', () => this.syncAudible());
    on('emptied', () => this.syncAudible());
    on('timeupdate', () => {
      this.healVolume();
      this.syncAudible();
    });

    // Any sign the download is alive; stall recovery only reloads a source that has gone quiet.
    const markProgress = () => {
      this.lastProgressAt = performance.now();
    };
    on('progress', markProgress);
    on('loadeddata', markProgress);
    on('canplay', markProgress);

    on('pause', () => {
      this.syncAudible();
      // A pause nobody asked for (state is still `playing`): the OS took audio focus (call, Siri, another app, media
      // key, headset unplugged). That is the system's doing, not the user's: wait for the page to come back.
      // `ended` also fires `pause`; the `ended` fallback below restarts the loop instead.
      if (this.state === 'playing' && !audio.ended) {
        this.playToken++;
        this.cancelFade();
        this.setState('paused_by_system');
      }
    });

    // Fallback for engines that stall at the loop boundary or ignore `loop`: restart by hand.
    on('ended', () => {
      try {
        audio.currentTime = 0;
      } catch {
        /* ignore */
      }
      if (this.state === 'playing') {
        const p = audio.play();
        if (p) p.catch(() => this.scheduleErrorRetry());
      }
    });

    on('canplaythrough', () => {
      this.clearStallTimer();
      this.setFailed(false);
      // Metadata/data arrived while we already wanted sound but the element is idle: kick it.
      if (this.state === 'playing' && audio.paused) void this.start(true);
    });

    const onStall = () => {
      if (this.state !== 'playing' || this.stallTimer) return;
      this.stallTimer = setTimeout(() => {
        this.stallTimer = null;
        if (this.state !== 'playing' || !this.audio) return;
        if (this.audio.readyState >= 3) return; // it got there on its own
        // Bytes are still trickling in (slow link): reloading would throw that progress away and start over, forever.
        // Keep waiting; only a source that has gone completely quiet is re-requested.
        if (performance.now() - this.lastProgressAt < AMBIENCE_CONFIG.stallRecoveryMs) {
          onStall();
          return;
        }
        this.audio.load();
        void this.start(true);
      }, AMBIENCE_CONFIG.stallRecoveryMs);
    };
    on('stalled', onStall);
    on('waiting', onStall);

    on('error', () => {
      this.syncAudible();
      this.setFailed(true);
      if (this.state === 'playing') this.setState('idle');
      this.scheduleErrorRetry();
    });
  }

  private setFailed(v: boolean) {
    if (this.failed === v) return;
    this.failed = v;
    this.publish();
  }

  private scheduleErrorRetry() {
    if (this.errorTimer || this.destroyed) return;
    const delays = AMBIENCE_CONFIG.errorRetryMs;
    if (this.errorRetries >= delays.length) return; // give up; the next toggle/unlock retries explicitly
    const delay = delays[this.errorRetries++];
    this.errorTimer = setTimeout(() => {
      this.errorTimer = null;
      if (!this.audio || this.destroyed) return;
      this.audio.load(); // re-fetch; `canplaythrough` clears `failed`
      if (this.state === 'playing') void this.start(true);
    }, delay);
  }

  // ── page lifecycle ──────────────────────────────────────────────────────────────────────────────────────────────

  private bindLifecycle() {
    const listen = (
      target: Window | Document,
      type: string,
      fn: (e: Event) => void,
      opts?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, fn, opts);
      this.teardown.push(() => target.removeEventListener(type, fn, opts));
    };

    listen(document, 'visibilitychange', () => (document.hidden ? this.onHidden() : this.onVisible()));

    // `blur` must be the WINDOW's own blur: with a capture listener or a bubbling one, blur events from inner
    // elements would otherwise pause the sound every time focus moves between buttons.
    listen(window, 'blur', (e) => {
      if (e.target === window) this.onHidden();
    });
    listen(window, 'focus', (e) => {
      if (e.target === window) this.onVisible();
    });

    // Leaving the site. Both pause and rewind so nothing lingers while the next page loads. (beforeunload is not
    // fired by every mobile browser; pagehide is the reliable one.) If a navigation is somehow cancelled the state
    // is paused_by_system, so the next focus / visibility change / interaction resumes the track.
    const leave = () => {
      this.systemPause();
      this.resetPosition();
    };
    listen(window, 'beforeunload', leave);
    listen(window, 'pagehide', leave);
    // Back/forward cache restore: the page is alive again with the state we left it in (paused_by_system).
    listen(window, 'pageshow', (e) => {
      if ((e as PageTransitionEvent).persisted) this.onVisible();
    });
  }

  private onHidden() {
    this.systemPause();
  }

  private onVisible() {
    if (document.hidden) return;
    if (this.state === 'idle') this.tryAutoplay(); // tab opened in the background: first chance to try
    else this.resumeIfEligible();
  }

  private resetPosition() {
    try {
      if (this.audio) this.audio.currentTime = 0;
    } catch {
      /* metadata not loaded yet */
    }
  }

  // ── storage + timers ────────────────────────────────────────────────────────────────────────────────────────────

  private readPersistedMute(): boolean {
    try {
      return window.localStorage.getItem(AMBIENCE_CONFIG.storageKey) === 'muted';
    } catch {
      return false; // storage blocked (private mode, cookies off): behave as a first visit
    }
  }

  private writePersistedMute(muted: boolean) {
    try {
      if (muted) window.localStorage.setItem(AMBIENCE_CONFIG.storageKey, 'muted');
      else window.localStorage.removeItem(AMBIENCE_CONFIG.storageKey);
    } catch {
      /* ignore */
    }
  }

  private clearStallTimer() {
    if (this.stallTimer) clearTimeout(this.stallTimer);
    this.stallTimer = null;
  }

  private clearTimers() {
    this.clearStallTimer();
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = null;
  }
}

// One instance per page. In dev, a hot-replaced module tears the previous instance down first so listeners and the
// audio element are never duplicated.
const HOT_KEY = '__nemoAmbience';
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, { destroy?: () => void } | undefined>)[HOT_KEY]?.destroy?.();
}
export const ambience = new AmbienceController();
if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>)[HOT_KEY] = ambience;
}
