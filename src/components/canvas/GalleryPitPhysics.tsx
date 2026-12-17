'use client';
import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { Physics, RigidBody, CuboidCollider, RapierRigidBody } from '@react-three/rapier';
import type { ComponentRef, MutableRefObject } from 'react';
import * as THREE from 'three';
import { Environment, Lightformer } from '@react-three/drei';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { Slab } from '@/components/canvas/slab/Slab';
import { squircle } from '@/components/canvas/slab/geometry';
import { WebGLGuard } from '@/components/canvas/WebGLGuard';
import { ContextGuard, useContextRecovery } from '@/components/canvas/ContextGuard';
import { SLAB_SPEC } from '@/components/canvas/slab/SlabSpec';
import { slabCards, type SlabCard } from '@/data/slabCards';
import { useVaultStore } from '@/store/useVaultStore';
import { sounds } from '@/lib/sounds';
import {
  MASK_LAYER,
  PUSH,
  blurAt,
  createMaskMaterial,
  encodeBlur,
  planCardFx,
  pushAt,
  pushReach,
} from '@/components/canvas/vaultFx';
import {
  HIGHLIGHT,
  createHighlight,
  createHoverArbiter,
  flashSpecFor,
  resetHighlight,
  stepHighlight,
  type HoverArbiter,
} from '@/components/canvas/vaultHighlight';
import {
  APERTURE,
  BASE_FOV,
  HALL,
  HallScroll,
  LINE_LIVE,
  LineLive,
  LockedShake,
  apertureRect,
  apertureVisible,
  apertureZ,
  buildHallLines,
  cardVisibility,
  fovFor,
  introReveal,
  lineEndZone,
  lineLiveLook,
  lockedShake,
  planDrift,
  planHall,
  slabAt,
  type HallDrift,
  type HallLayout,
} from '@/components/canvas/hall';

/* the proximity blur is a progressive enhancement: loaded on demand, desktop only, and dropped
   (not fatal) if the post-processing chunk ever fails. Every card has its own blur range and onset,
   see vaultFx.ts (BLUR, planCardFx) and FocalBlur.tsx */
const FocalBlur = lazy(() => import('@/components/canvas/FocalBlur'));

/** Flip to false to ship the vault without the proximity-blur pass. */
const FOCAL_BLUR = true;

/* ------------------------------------------------------------------ *
 * Vault tuning
 *
 * The vault is a field now: slabs are scattered through the whole cross-section
 * of a tunnel that runs down -Z (see hall.ts, planHall), overlapping the way the
 * reference does, and scroll flies the camera through it. Every card is still a
 * Rapier body (mass, restitution, collisions, drag + toss), held to its mount by
 * a damped tether. Gravity and Zero-G share this one layout: the mode only
 * changes how tightly the tether holds and how freely the slab drifts, and it
 * blends in over a moment, so flipping the switch never moves a slab to a new place.
 * ------------------------------------------------------------------ */

const WALL = 0.5;
const BODY = {
  w: SLAB_SPEC.w * 0.98,
  h: SLAB_SPEC.h * 0.99,
  d: SLAB_SPEC.zFront * 2 * 1.05,
};
const MASS = 0.62;
const GRAVITY_Y = -2.6;
const LINEAR_DAMPING = 1.6;
const ANGULAR_DAMPING = 1.1;
/** the page's void: veils and architecture dissolve into exactly this */
const VOID = '#050505';

/** tether to the mount: stiffness (1/s²), damping (1/s). Gravity hangs tight, zero-g floats loose. */
const TETHER = {
  gravity: { k: 15, c: 4.4 },
  zeroG: { k: 5, c: 2.4 },
};
/** how fast the mode blends (1/s), and how much looser the float is in zero-g */
const MODE_BLEND = 2.6;
const FLOAT = { xy: 2.2, z: 0.8, tilt: 1.5 };
/** how quickly a card turns to its target orientation, and the cap (rad/s) */
const TURN = { rate: 7, max: 4, follow: 14 };
/* The highlight a card plays while it is under a pointer / finger / in hand (scale, lift, straightening and the
   finish flash) is tuned and stepped in vaultHighlight.ts: HIGHLIGHT is its tuning. */
const INTRO_SECONDS = 2.2;

const DRAG = {
  stiffness: 90,
  damping: 16,
  maxToss: 15,
  mouseThreshold: 6,
  touchThreshold: 10,
  /** touch: a finger on a slab only grabs it after resting this long (ms) within `touchSlop` px;
      moving sooner scrolls the vault instead, so a screen full of slabs never traps the swipe */
  touchHold: 220,
  touchSlop: 8,
  scaleEpsilon: 0.003,
};

const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _planeHit = new THREE.Vector3();
const _sample = new THREE.Vector3();
const _clamp = THREE.MathUtils.clamp;
const _euler = new THREE.Euler();
const _qCur = new THREE.Quaternion();
const _qTgt = new THREE.Quaternion();
const _qErr = new THREE.Quaternion();
const _rotErr = new THREE.Vector3();
const _push = new THREE.Vector3();
const _qPar = new THREE.Quaternion();
const _v = { x: 0, y: 0, z: 0 };
const nullRaycast = () => null;

/** shared, built once: the slab's own silhouette, used as the depth veil */
let veilGeometry: THREE.ShapeGeometry | null = null;
function getVeilGeometry() {
  if (!veilGeometry) {
    veilGeometry = new THREE.ShapeGeometry(
      squircle(SLAB_SPEC.w * 0.995, SLAB_SPEC.h * 0.995, SLAB_SPEC.radius, SLAB_SPEC.cornerPower, 8)
    );
  }
  return veilGeometry;
}

/** Shortest-arc turn from `cur` to `_qTgt`, written to _rotErr as axis * angle. */
function turnToTarget(cur: { x: number; y: number; z: number; w: number }) {
  _qCur.set(cur.x, cur.y, cur.z, cur.w);
  _qErr.copy(_qTgt).multiply(_qCur.invert());
  if (_qErr.w < 0) _qErr.set(-_qErr.x, -_qErr.y, -_qErr.z, -_qErr.w);
  const s = Math.hypot(_qErr.x, _qErr.y, _qErr.z);
  if (s < 1e-6) {
    _rotErr.set(0, 0, 0);
    return 0;
  }
  const angle = 2 * Math.atan2(s, _qErr.w);
  _rotErr.set(_qErr.x, _qErr.y, _qErr.z).multiplyScalar(angle / s);
  return angle;
}

/** State the rig shares with every card and the HUD; mutated per frame, never React state. */
interface Rig {
  camX: number;
  camY: number;
  camZ: number;
  intro: number;
  /** a card is currently in hand: the stage must not start a navigation drag */
  held: boolean;
  reduced: boolean;
  /** the proximity-blur pass is mounted: cards only feed their blur radius when it is */
  blur: boolean;
  /** who owns the pointer right now, so overlapping slabs never highlight together or fight over it */
  hover: HoverArbiter;
  /** id of the pointer whose press landed on a card (-1: none). The stage reads it on release to tell a tap on
   *  empty space (deselect) from a press on a card (that card decides). */
  cardPointer: number;
}

interface Hud {
  stage: MutableRefObject<HTMLDivElement | null>;
  rail: MutableRefObject<HTMLDivElement | null>;
  count: MutableRefObject<HTMLSpanElement | null>;
}

/* ------------------------------------------------------------------ *
 * Card
 * ------------------------------------------------------------------ */

function Card({
  card,
  index,
  layout,
  drift,
  rig,
  zeroG,
  onSelect,
}: {
  card: SlabCard;
  index: number;
  layout: HallLayout;
  drift: HallDrift;
  rig: MutableRefObject<Rig>;
  zeroG: boolean;
  /** a tap / click on the card: selection only, the vault never navigates from a card */
  onSelect: (id: string) => void;
}) {
  const rigidRef = useRef<RapierRigidBody>(null);
  const colliderRef = useRef<ComponentRef<typeof CuboidCollider>>(null);
  const bodyGroup = useRef<THREE.Group>(null);
  const veilMesh = useRef<THREE.Mesh>(null);
  const veilMat = useRef<THREE.MeshBasicMaterial>(null);
  /** this card's own depth constants: push threshold + strength, blur onset + range (vaultFx.ts) */
  const fx = useMemo(() => planCardFx(index), [index]);
  /** the blur proxy's material carries this card's current radius for the focal-blur pass */
  const maskMat = useMemo(() => createMaskMaterial(), []);
  useEffect(() => () => maskMat.dispose(), [maskMat]);
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const setCursor = useVaultStore((s) => s.setCursor);
  /** this card is the selected one: it keeps its highlight after the pointer / finger has left */
  const selected = useVaultStore((s) => s.selectedSlabId === card.id);

  const [dragging, setDragging] = useState(false);
  const [hovered, setHovered] = useState(false);
  const grabbed = hovered || dragging;
  /** hovered, held or selected: the card wears the full-quality glass for as long as it is highlighted */
  const lit = grabbed || selected;

  // the site cursor turns into the TOSS ring over a slab, like the grid cards
  useEffect(() => {
    if (!grabbed) return;
    setCursor(true, 'TOSS');
    return () => setCursor(false);
  }, [grabbed, setCursor]);

  const mount = useMemo<[number, number, number]>(
    () => [layout.pos[index * 3], layout.pos[index * 3 + 1], layout.pos[index * 3 + 2]],
    // spawn pose only: later layout changes are followed by the tether
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  /** this card's highlight (approach pose + flash), stepped every frame; the Slab reads its flash live */
  const hl = useMemo(() => createHighlight(), []);
  const flashSpec = useMemo(() => flashSpecFor(card.style, card.subFinish), [card.style, card.subFinish]);

  const live = useRef({
    scale: 1,
    appliedScale: NaN,
    /** 0 = gravity, 1 = zero-g; eased so the switch never snaps */
    zg: zeroG ? 1 : 0,
    culled: false,
    veil: -1,
    /** threshold push: eased 0..1 progress, and the world-space displacement it currently applies */
    push: 0,
    pushX: 0,
    pushY: 0,
    /** last blur value written to the mask material */
    blur: -1,
    /** a pointer is over this slab (set straight from the event, not from React state, so it is current the same frame) */
    over: false,
    /** a finger is down on this slab (a touch gets no hover events) */
    touch: false,
    dragging: false,
  });
  live.current.dragging = dragging;

  /** Every way an interaction can end: no pointer, no finger, no claim on the pointer. The highlight eases
      out by itself the next frame (and the flash is cancelled in the same step). */
  const endHover = useCallback(() => {
    live.current.over = false;
    live.current.touch = false;
    rig.current.hover.release(index);
    setHovered(false);
  }, [index, rig]);
  const endTouch = useCallback(() => {
    live.current.touch = false;
    if (!live.current.over) rig.current.hover.release(index);
  }, [index, rig]);
  // unmounting mid-interaction must not leave this card owning the pointer
  useEffect(() => {
    const arbiter = rig.current.hover;
    return () => arbiter.release(index);
  }, [index, rig]);

  const drag = useRef({
    active: false,
    dragging: false,
    pointerId: -1,
    moved: 0,
    planeZ: 0,
    plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), 0),
    offset: new THREE.Vector3(),
    target: new THREE.Vector3(),
    prev: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    lastClient: new THREE.Vector2(),
    lastTime: 0,
    camZ: NaN,
    /** touch: finger is down on the slab but has not been held long enough to grab it */
    pending: false,
    pendingMoved: 0,
    pendingTimer: 0,
    pendingPoint: new THREE.Vector2(),
    /** this grab came from a resting finger: letting go without a drag is not a tap */
    byHold: false,
  });

  /** Pointer -> world, on the plane the card was lifted from. Re-run when the camera moves under a held card. */
  const aimTarget = useCallback(() => {
    const d = drag.current;
    const rect = gl.domElement.getBoundingClientRect();
    _ndc.set(
      ((d.lastClient.x - rect.left) / rect.width) * 2 - 1,
      -((d.lastClient.y - rect.top) / rect.height) * 2 + 1
    );
    _raycaster.setFromCamera(_ndc, camera);
    if (!_raycaster.ray.intersectPlane(d.plane, _planeHit)) return false;
    const limitX = Math.max(layout.halfW - BODY.w * 0.35, 0.35);
    const limitY = Math.max(layout.halfH - BODY.h * 0.35, 0.6);
    d.target.set(
      _clamp(_planeHit.x + d.offset.x, -limitX, limitX),
      _clamp(_planeHit.y + d.offset.y, -limitY, limitY),
      d.planeZ
    );
    d.camZ = camera.position.z;
    return true;
  }, [camera, gl, layout.halfH, layout.halfW]);

  /** Pick the slab up: lock the drag plane at its depth and start springing it to the pointer. */
  const beginGrab = (pointerId: number, pointX: number, pointY: number, clientX: number, clientY: number, byHold: boolean) => {
    const body = rigidRef.current;
    if (!body || live.current.culled) return;
    const d = drag.current;
    const t = body.translation();
    d.active = true;
    d.dragging = false;
    d.byHold = byHold;
    d.pointerId = pointerId;
    d.moved = 0;
    d.planeZ = t.z;
    d.plane.constant = -d.planeZ;
    // a pushed card is drawn displaced from its body: grab it where it is seen, and the push relaxes while it is held
    const vx = t.x + live.current.pushX;
    const vy = t.y + live.current.pushY;
    d.offset.set(vx - pointX, vy - pointY, 0);
    d.target.set(vx, vy, t.z);
    d.prev.copy(d.target);
    d.velocity.set(0, 0, 0);
    d.lastClient.set(clientX, clientY);
    d.lastTime = performance.now();
    d.camZ = camera.position.z;
    rig.current.held = true;
    rig.current.hover.claim(index);

    body.enableCcd(true); // the spring can move a slab fast enough to tunnel
    body.wakeUp();
    try {
      gl.domElement.setPointerCapture(pointerId);
    } catch {
      /* best effort */
    }
    setDragging(true);
  };

  const cancelPending = () => {
    const d = drag.current;
    window.clearTimeout(d.pendingTimer);
    d.pending = false;
    endTouch(); // a swipe, a tap or a cancel: the finger is no longer interacting with this slab
  };

  const onPointerDown = (event: ThreeEvent<PointerEvent>) => {
    if (!rigidRef.current || live.current.culled) return;
    event.stopPropagation();
    rig.current.cardPointer = event.pointerId; // not empty space: the stage must not deselect on this release
    const d = drag.current;
    if (event.pointerType === 'touch') {
      // the screen is full of slabs: a swipe must still be able to move the camera.
      // Wait for the finger to rest; if it moves first the stage takes it as a scroll.
      if (d.pending || d.active) return;
      // the finger is on this slab: highlight it (touch gets no hover) until it lifts, swipes away or grabs
      live.current.touch = true;
      rig.current.hover.claim(index);
      d.pending = true;
      d.pendingMoved = 0;
      d.pointerId = event.pointerId;
      d.lastClient.set(event.clientX, event.clientY);
      d.pendingPoint.set(event.point.x, event.point.y);
      const { pointerId, clientX, clientY } = event;
      d.pendingTimer = window.setTimeout(() => {
        if (!d.pending) return;
        d.pending = false;
        beginGrab(pointerId, d.pendingPoint.x, d.pendingPoint.y, clientX, clientY, true);
      }, DRAG.touchHold);
      return;
    }
    beginGrab(event.pointerId, event.point.x, event.point.y, event.clientX, event.clientY, false);
  };

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const d = drag.current;
      if (d.pending && event.pointerId === d.pointerId) {
        d.pendingMoved += Math.hypot(event.clientX - d.lastClient.x, event.clientY - d.lastClient.y);
        d.lastClient.set(event.clientX, event.clientY);
        if (d.pendingMoved > DRAG.touchSlop) cancelPending(); // a swipe: the stage scrolls the vault
        return;
      }
      if (!d.active || event.pointerId !== d.pointerId) return;
      d.moved += Math.hypot(event.clientX - d.lastClient.x, event.clientY - d.lastClient.y);
      d.lastClient.set(event.clientX, event.clientY);
      const threshold = event.pointerType === 'touch' ? DRAG.touchThreshold : DRAG.mouseThreshold;
      if (!d.dragging && d.moved > threshold) d.dragging = true;
      if (!aimTarget()) return;

      const now = performance.now();
      const dt = Math.max((now - d.lastTime) / 1000, 1 / 240);
      _sample.subVectors(d.target, d.prev).divideScalar(dt);
      d.velocity.lerp(_sample, 0.35);
      d.prev.copy(d.target);
      d.lastTime = now;
    };

    const release = (event: PointerEvent | null, cancelled = false) => {
      const d = drag.current;
      if (d.pending && (!event || event.pointerId === d.pointerId)) {
        // finger lifted before the hold: a tap (select) if it barely moved
        const tap = !cancelled && d.pendingMoved <= DRAG.touchSlop;
        cancelPending();
        if (event?.pointerType === 'touch') endHover(); // a lifted finger leaves no hover behind
        if (tap) onSelect(card.id);
        return;
      }
      if (!d.active || (event && event.pointerId !== d.pointerId)) return;
      d.active = false;
      rig.current.held = false;
      endTouch();
      if (event?.pointerType === 'touch') endHover();
      const body = rigidRef.current;
      if (body) {
        body.enableCcd(false);
        if (d.dragging && !cancelled) {
          const mass = body.mass() || MASS;
          const current = body.linvel();
          _sample.set(current.x, current.y, 0).lerp(d.velocity, 0.8).clampLength(0, DRAG.maxToss);
          body.applyImpulse({ x: (_sample.x - current.x) * mass, y: (_sample.y - current.y) * mass, z: 0 }, true);
        }
      }
      setDragging(false);
      if (!cancelled && !d.dragging && !d.byHold) onSelect(card.id);
    };

    const onUp = (e: PointerEvent) => release(e);
    const onCancel = (e: PointerEvent) => release(e, true);
    const onBlur = () => {
      release(null, true);
      endHover(); // the window lost the pointer: no leave event is coming
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(drag.current.pendingTimer);
      drag.current.pending = false;
      if (drag.current.active) rig.current.held = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aimTarget, card.id, endHover, endTouch, onSelect, rig]);

  useFrame((state, rawDelta) => {
    const delta = Math.min(rawDelta, 1 / 30);
    const time = state.clock.elapsedTime;
    const body = rigidRef.current;
    const d = drag.current;
    const v = live.current;
    const r = rig.current;
    if (!body) return;

    /* ---- depth: fade into the void, and cull what can't be seen ---- */
    const hx = layout.pos[index * 3];
    const hy = layout.pos[index * 3 + 1];
    const hz = layout.pos[index * 3 + 2];
    const dz = r.camZ - hz;
    const vis = cardVisibility(dz, v.culled, layout.fade);
    if (vis.cull !== v.culled && !d.active) {
      v.culled = vis.cull;
      body.setEnabled(!vis.cull);
      if (bodyGroup.current) bodyGroup.current.visible = !vis.cull;
      if (vis.cull) {
        // a culled slab takes no events, so no leave is coming: drop the interaction and the highlight outright
        endHover();
        resetHighlight(hl);
      }
    }
    if (v.culled) return;

    const reveal = r.reduced ? 1 : introReveal(r.intro, dz);
    const veil = Math.max(vis.veil, 1 - reveal);
    if (Math.abs(veil - v.veil) > 0.004 && veilMesh.current && veilMat.current) {
      v.veil = veil;
      veilMat.current.opacity = veil;
      veilMesh.current.visible = veil > 0.004;
    }

    /* ---- highlight: under a pointer / finger / in hand, and the one slab that owns the pointer. The
           pose (scale, lift, straightening) eases in, then, once it has settled, the finish flash plays
           once; the moment the interaction ends the pose heads home and the flash is cancelled. All of it
           is read from refs in this frame, so entering and leaving slabs in quick succession (or in either
           event order) cannot leave one stuck, doubled or out of step. ---- */
    // selection is read straight from the store, not from a render-time copy: a tap moves it from one card to
    // another in a single event, and both cards must see that on the very next frame (no flicker, no overlap)
    const isSelected = useVaultStore.getState().selectedSlabId === card.id;
    const wantHl = !r.reduced && (v.over || v.touch || d.active || isSelected) && r.hover.allows(index);
    stepHighlight(hl, wantHl, delta, flashSpec);
    const hp = hl.pose;

    /* ---- threshold push: past this card's own distance the lens pushes it outward, along its
           offset from the axis (so up / down / left / right / diagonal, whichever way it sits),
           far enough for the frustum at its depth to clear it before perspective balloons it,
           with only a few percent of scale on top. It is a visual displacement of the drawn card
           (the body keeps its mount), so scrolling back un-pushes it exactly and it never shoves
           a neighbour. Held cards relax to their body. ---- */
    const pushTarget = r.reduced || d.active ? 0 : pushAt(dz, fx);
    v.push = THREE.MathUtils.damp(v.push, pushTarget, d.active ? 18 : PUSH.follow, delta);
    const drawn = bodyGroup.current;
    if (drawn) {
      const ox = hx - r.camX;
      const oy = hy - r.camY;
      const lens = camera as THREE.PerspectiveCamera;
      const reach = pushReach(ox, oy, dz, Math.tan((lens.fov * Math.PI) / 360), lens.aspect, fx);
      v.pushX = ox * reach * v.push;
      v.pushY = oy * reach * v.push;
      if (drawn.parent) {
        // the group lives in the body's (tilted) frame: express the world-space push there
        _qPar.copy(drawn.parent.quaternion).invert();
        drawn.position.copy(_push.set(v.pushX, v.pushY, 0).applyQuaternion(_qPar));
      }
      // the highlight's approach is a modest scale-up on top of the push's own swell
      drawn.scale.setScalar((1 + fx.pushScale * v.push) * (1 + (HIGHLIGHT.scale - 1) * hp));
    }

    /* ---- proximity blur: this card's radius for the focal-blur pass (its own onset and maximum) ---- */
    const blurCode = encodeBlur(r.blur ? blurAt(dz, fx) : 0);
    if (Math.abs(blurCode - v.blur) > 0.003) {
      v.blur = blurCode;
      maskMat.uniforms.uBlur.value = blurCode;
    }

    const mass = body.mass() || MASS;
    const p = body.translation();

    /* ---- held: spring toward the pointer (the camera may have moved) ---- */
    if (d.active) {
      if (d.camZ !== camera.position.z) aimTarget();
      const vel = body.linvel();
      body.applyImpulse(
        {
          x: ((d.target.x - p.x) * DRAG.stiffness - vel.x * DRAG.damping) * mass * delta,
          y: ((d.target.y - p.y) * DRAG.stiffness - vel.y * DRAG.damping) * mass * delta,
          z: ((d.target.z - p.z) * DRAG.stiffness - vel.z * DRAG.damping) * mass * delta,
        },
        true
      );
    }

    /* ---- mode blend: 0 = gravity, 1 = zero-g. Gravity itself stays on for every free
           body; zero-g is an equal and opposite force scaled by `zg`, so the switch eases
           over about a second and the slab never snaps or jumps. ---- */
    v.zg = THREE.MathUtils.damp(v.zg, zeroG ? 1 : 0, MODE_BLEND, delta);
    const zg = v.zg;

    /* ---- tether: a damped spring to the mount. Gravity hangs it tight and sags are
           pre-compensated; zero-g loosens it and lets the card float. Both modes aim
           at the same mount, so they sit in the same place. ---- */
    if (!d.active) {
      const k = TETHER.gravity.k + (TETHER.zeroG.k - TETHER.gravity.k) * zg;
      const c = TETHER.gravity.c + (TETHER.zeroG.c - TETHER.gravity.c) * zg;
      const vel = body.linvel();
      const tx = hx;
      const ty = hy + ((1 - zg) * -GRAVITY_Y) / k;
      // a highlighted slab steps a little toward the lens, out in front of whatever overlaps it
      const tz = hz + HIGHLIGHT.lift * hp;
      const j = index * 6;
      let ax = (tx - p.x) * k - vel.x * c;
      let ay = (ty - p.y) * k - vel.y * c + -GRAVITY_Y * zg;
      let az = (tz - p.z) * k - vel.z * c;
      if (!r.reduced) {
        // slow zero-mean turbulence; calmer when hung, looser and wider in zero-g
        const f = drift.freq, ph = drift.phase, a = drift.accel;
        const g = 0.3 + 0.7 * zg;
        const gxy = g * (1 + (FLOAT.xy - 1) * zg);
        const gz = g * (1 + (FLOAT.z - 1) * zg);
        ax += a[j] * Math.sin(f[j] * time + ph[j]) * gxy;
        ay += a[j + 1] * Math.sin(f[j + 1] * time + ph[j + 1]) * gxy;
        az += a[j + 2] * Math.sin(f[j + 2] * time + ph[j + 2]) * gz;
      }
      body.applyImpulse({ x: ax * mass * delta, y: ay * mass * delta, z: az * mass * delta }, true);
    }

    /* ---- orientation: the field's lean, straightened toward a flat face-on rectangle as the highlight
           comes in (a little of the lean stays as a hint of depth), and fully turned to the lens in hand.
           The same damped pose drives it, so the lean eases out and back instead of snapping. ---- */
    const faceYaw = Math.atan2(r.camX - p.x, r.camZ - p.z);
    const flat = 1 - HIGHLIGHT.straighten * hp;
    const yaw = d.active ? faceYaw : layout.yaw[index] * flat;
    let pitch = layout.pitch[index];
    let roll = layout.roll[index];
    if (!r.reduced) {
      const j = index * 6;
      const g = (0.3 + 0.7 * zg) * (1 + (FLOAT.tilt - 1) * zg);
      pitch += Math.sin(drift.freq[j + 3] * time + drift.phase[j + 3]) * 0.05 * g;
      roll += Math.sin(drift.freq[j + 5] * time + drift.phase[j + 5]) * 0.04 * g;
    }
    pitch *= flat;
    roll *= flat;
    _euler.set(pitch, yaw, roll, 'YXZ');
    _qTgt.setFromEuler(_euler);
    const angle = turnToTarget(body.rotation());
    const turn = angle > 1e-6 ? Math.min(angle * TURN.rate, TURN.max) / angle : 0;
    const w = body.angvel();
    const blend = 1 - Math.exp(-TURN.follow * delta);
    _v.x = w.x + (_rotErr.x * turn - w.x) * blend;
    _v.y = w.y + (_rotErr.y * turn - w.y) * blend;
    _v.z = w.z + (_rotErr.z * turn - w.z) * blend;
    body.setAngvel(_v, true);

    /* ---- highlight scale: the collider follows what is drawn so hit and contact stay honest ---- */
    v.scale = 1 + (HIGHLIGHT.scale - 1) * hp;
    const collider = colliderRef.current;
    if (collider && Math.abs(v.scale - v.appliedScale) > DRAG.scaleEpsilon) {
      v.appliedScale = v.scale;
      collider.setHalfExtents({
        x: (BODY.w / 2) * v.scale,
        y: (BODY.h / 2) * v.scale,
        z: (BODY.d / 2) * v.scale,
      });
    }
  });

  // the nearest slab under the ray wins; culled slabs never take events
  const over = (e: ThreeEvent<PointerEvent>) => {
    if (live.current.culled) return;
    e.stopPropagation();
    live.current.over = true;
    rig.current.hover.claim(index); // the nearest slab under the ray owns the pointer
    setHovered(true);
  };
  // a leave only gives up what this slab still holds: a neighbour that already claimed the pointer keeps it
  const out = () => {
    live.current.over = false;
    rig.current.hover.release(index);
    setHovered(false);
  };

  return (
    <RigidBody
      ref={rigidRef}
      position={mount}
      colliders={false}
      linearDamping={dragging ? 4.5 : LINEAR_DAMPING}
      angularDamping={ANGULAR_DAMPING}
      mass={MASS}
      restitution={0.42}
      friction={0.62}
      gravityScale={dragging ? 0 : 1}
      canSleep={false}
      ccd={false}
    >
      <CuboidCollider ref={colliderRef} args={[BODY.w / 2, BODY.h / 2, BODY.d / 2]} />
      <group ref={bodyGroup} onPointerOver={over} onPointerOut={out}>
        <Slab
          card={card}
          quality="cheap"
          intensity={0.95}
          active={lit}
          upgradeGlass={lit}
          timeOffset={index * 1.7}
          cardHandlers={{ onPointerDown }}
          subFinish={card.subFinish ?? 'plain'}
          flash={hl.flash}
        >
          {/* depth veil: the slab's silhouette in the page's void colour. Opacity is
              the distance fade; materials are shared across slabs, so it is per card. */}
          <mesh
            ref={veilMesh}
            geometry={getVeilGeometry()}
            dispose={null}
            position={[0, 0, SLAB_SPEC.zFront + 0.006]}
            raycast={nullRaycast}
          >
            <meshBasicMaterial ref={veilMat} color={VOID} transparent opacity={1} depthWrite={false} toneMapped={false} />
          </mesh>
        </Slab>
        {/* blur proxy: an invisible copy of the slab's silhouette on its own layer. The focal-blur pass
            draws only these (coloured with this card's blur radius + depth), so each slab blurs by its
            own amount. The normal render never sees it, and it takes no pointer events. */}
        <mesh
          ref={(m) => {
            m?.layers.set(MASK_LAYER);
          }}
          geometry={getVeilGeometry()}
          material={maskMat}
          dispose={null}
          position={[0, 0, SLAB_SPEC.zFront + 0.004]}
          scale={[1.03, 1.03, 1]}
          raycast={nullRaycast}
          frustumCulled={false}
        />
        {/* collider-sized hover target: the shell is thin, this is not */}
        <mesh visible={false} onPointerDown={onPointerDown} onPointerOver={over} onPointerOut={out}>
          <boxGeometry args={[BODY.w * 1.04, BODY.h * 1.02, BODY.d * 1.6]} />
        </mesh>
      </group>
    </RigidBody>
  );
}

/* ------------------------------------------------------------------ *
 * Hall: shell colliders + architecture
 * ------------------------------------------------------------------ */

function HallShell({ layout }: { layout: HallLayout }) {
  const { halfW: w, halfH: h, zEnd } = layout;
  const zNear = 5;
  const zFar = zEnd - 8;
  const cz = (zNear + zFar) / 2;
  const hl = (zNear - zFar) / 2;
  return (
    <>
      <RigidBody type="fixed" position={[0, -(h + WALL), cz]}>
        <CuboidCollider args={[w + WALL * 2, WALL, hl]} />
      </RigidBody>
      <RigidBody type="fixed" position={[0, h + WALL, cz]}>
        <CuboidCollider args={[w + WALL * 2, WALL, hl]} />
      </RigidBody>
      <RigidBody type="fixed" position={[-(w + WALL), 0, cz]}>
        <CuboidCollider args={[WALL, h + WALL * 2, hl]} />
      </RigidBody>
      <RigidBody type="fixed" position={[w + WALL, 0, cz]}>
        <CuboidCollider args={[WALL, h + WALL * 2, hl]} />
      </RigidBody>
      <RigidBody type="fixed" position={[0, 0, zFar - WALL]}>
        <CuboidCollider args={[w + WALL, h + WALL, WALL]} />
      </RigidBody>
      <RigidBody type="fixed" position={[0, 0, zNear + WALL]}>
        <CuboidCollider args={[w + WALL, h + WALL, WALL]} />
      </RigidBody>
    </>
  );
}

const LINE_VERT = /* glsl */ `
  attribute vec3 aColor;
  attribute float aAlpha;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vDepth;
  varying float vWorldZ;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    vWorldZ = (modelMatrix * vec4(position, 1.0)).z;
    vColor = aColor;
    vAlpha = aAlpha;
    gl_Position = projectionMatrix * mv;
  }
`;
/* the architecture dissolves with the slabs, a little further out (range follows the stage, see layout.fade) */
const LINE_FRAG = /* glsl */ `
  uniform float uFrom;
  uniform float uTo;
  uniform float uReach;
  uniform float uBand;
  uniform float uOpacity;
  uniform float uEndZ;
  uniform float uEndRamp;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vDepth;
  varying float vWorldZ;
  void main() {
    float f = (1.0 - smoothstep(uFrom, uTo, vDepth)) * smoothstep(0.4, 2.5, vDepth);
    // the walk: lines resolve as a front that reaches uReach units down the hall, and vanish with uOpacity
    float walk = (1.0 - smoothstep(uReach - uBand, uReach, vDepth)) * uOpacity;
    // the last bay never fades: lit by position, whether or not the lens is moving
    float endBay = 1.0 - smoothstep(uEndZ, uEndZ + uEndRamp, vWorldZ);
    gl_FragColor = vec4(vColor, vAlpha * f * max(walk, endBay));
  }
`;

/**
 * Bulkhead ribs, corner rails and box-grid lines: one draw call, faded in the shader (per-vertex
 * alpha carries the brightness profile, see VAULT_LINES). They are only there while the lens walks the hall (see
 * LINE_LIVE); the last bay at the far end is always drawn. (The orange aperture is separate: HallAperture.)
 */
function HallLines({ layout, scroll }: { layout: HallLayout; scroll: HallScroll }) {
  const geometry = useMemo(() => {
    const { position, color, alpha } = buildHallLines(layout);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(position, 3));
    g.setAttribute('aColor', new THREE.BufferAttribute(color, 3));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(alpha, 1));
    return g;
  }, [layout]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const uniforms = useMemo(() => {
    const end = lineEndZone(layout);
    return {
      uFrom: { value: layout.fade.from + 1.5 },
      uTo: { value: layout.fade.cullFar * 1.9 },
      // start fully faded: the first walking frame brings the lines in
      uReach: { value: 0 },
      uBand: { value: LINE_LIVE.band },
      uOpacity: { value: 0 },
      uEndZ: { value: end.z },
      uEndRamp: { value: end.ramp },
    };
  }, [layout]);
  const live = useMemo(() => new LineLive(), []);
  const material = useRef<THREE.ShaderMaterial>(null);
  // after HallRig (priority -10), which advances the scroll this reads
  useFrame((_, rawDelta) => {
    const level = live.update(Math.min(rawDelta, 1 / 30), scroll.vel, scroll.target);
    const u = material.current?.uniforms;
    if (!u) return;
    const look = lineLiveLook(level, scroll.reduced, u.uTo.value as number);
    u.uOpacity.value = look.opacity;
    u.uReach.value = look.reach;
  });
  return (
    <lineSegments geometry={geometry} frustumCulled={false} raycast={nullRaycast}>
      <shaderMaterial ref={material} vertexShader={LINE_VERT} fragmentShader={LINE_FRAG} uniforms={uniforms} transparent depthWrite={false} />
    </lineSegments>
  );
}

/* the aperture is drawn apart from the wall lines: three stacked frames (see APERTURE) that shake like a locked door */
const APERTURE_VERT = /* glsl */ `
  varying float vDepth;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
/* same distance veil as the wall lines; `uHeat` pushes the orange toward a hot, near-white orange for the flash */
const APERTURE_FRAG = /* glsl */ `
  uniform float uFrom;
  uniform float uTo;
  uniform float uAlpha;
  uniform float uHeat;
  uniform vec3 uColor;
  varying float vDepth;
  void main() {
    float f = (1.0 - smoothstep(uFrom, uTo, vDepth)) * smoothstep(0.4, 2.5, vDepth);
    vec3 c = mix(uColor, vec3(1.0, 0.66, 0.42), uHeat);
    gl_FragColor = vec4(c, uAlpha * f);
  }
`;

/**
 * The orange aperture at the far end: a door that is not open yet. Poke it (hover with a mouse, or click / tap) and it
 * rattles like a locked item in a game: a hard thunk, a few fast decaying swings, a flash that cools back to orange.
 * The three frames start a beat apart and swing different distances, so the shake ripples through them (the faint
 * third frame trails as an afterimage). Reduced motion keeps the flash and drops the movement.
 */
function HallAperture({ layout, rig }: { layout: HallLayout; rig: MutableRefObject<Rig> }) {
  const shake = useMemo(() => new LockedShake(), []);
  const geometries = useMemo(
    () =>
      APERTURE.layers.map((l) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(apertureRect(l.hw, l.hh), 3));
        return g;
      }),
    []
  );
  useEffect(() => () => geometries.forEach((g) => g.dispose()), [geometries]);
  const uniforms = useMemo(
    () =>
      APERTURE.layers.map((l) => ({
        uFrom: { value: layout.fade.from + 1.5 },
        uTo: { value: layout.fade.cullFar * 1.9 },
        uAlpha: { value: l.alpha },
        uHeat: { value: 0 },
        // raw values (a THREE.Color would be colour-managed): the same orange the frames always had
        uColor: { value: new THREE.Vector3(...APERTURE.color) },
      })),
    [layout.fade.from, layout.fade.cullFar]
  );
  const frames = useRef<(THREE.Group | null)[]>([]);
  const materials = useRef<(THREE.ShaderMaterial | null)[]>([]);

  // pointer: a mouse hover pokes it (once per cooldown), a click or tap always can, but only while the aperture can be
  // seen. The pointer's presence is tracked here and acted on per frame, so a door that fades in under a pointer that is
  // resting on it (scrolling toward the end) reacts too. A touch's "hover" is just the finger landing, which may be the
  // start of a swipe, so only a completed tap counts there.
  const inside = useRef(false);
  const engaged = useRef(false);
  const [hovered, setHovered] = useState(false);
  const setCursor = useVaultStore((s) => s.setCursor);
  useEffect(() => {
    if (!hovered) return;
    setCursor(true, 'LOCKED');
    return () => setCursor(false);
  }, [hovered, setCursor]);
  const seen = () => apertureVisible(layout, rig.current.camZ - apertureZ(layout));

  useFrame(() => {
    const now = performance.now() / 1000;
    const want = inside.current && seen();
    if (want !== engaged.current) {
      engaged.current = want;
      setHovered(want);
      if (want) shake.poke(now, 'hover');
    }
    const t = now - shake.start;
    APERTURE.layers.forEach((l, i) => {
      const pose = lockedShake(t - l.delay, l.amp, rig.current.reduced);
      const alpha = l.alpha + (l.peak - l.alpha) * pose.heat;
      const g = frames.current[i];
      if (g) {
        g.position.set(pose.x, pose.y, 0);
        g.rotation.z = pose.roll;
        g.scale.set(pose.scale, pose.scale, 1);
        g.visible = alpha > 0.002; // the echo costs nothing while the aperture is still
      }
      const u = materials.current[i]?.uniforms;
      if (u) {
        u.uAlpha.value = alpha;
        u.uHeat.value = pose.heat * l.hot;
      }
    });
  });

  const { hw, hh } = APERTURE.layers[0];
  return (
    <group position={[0, 0, apertureZ(layout)]}>
      {APERTURE.layers.map((l, i) => (
        <group key={i} ref={(g) => { frames.current[i] = g; }}>
          <lineSegments geometry={geometries[i]} frustumCulled={false} raycast={nullRaycast}>
            <shaderMaterial
              ref={(m) => { materials.current[i] = m; }}
              vertexShader={APERTURE_VERT}
              fragmentShader={APERTURE_FRAG}
              uniforms={uniforms[i]}
              transparent
              depthWrite={false}
            />
          </lineSegments>
        </group>
      ))}
      {/* pointer target: the outer frame plus a margin, the way the slabs carry a collider-sized hover mesh */}
      <mesh
        visible={false}
        onPointerOver={(e) => {
          if (e.pointerType === 'touch') return;
          e.stopPropagation();
          inside.current = true;
        }}
        onPointerOut={() => {
          inside.current = false;
        }}
        onPointerDown={(e) => {
          // a press on the door is not "empty space": it must not clear the selected slab on release
          if (seen()) rig.current.cardPointer = e.pointerId;
        }}
        onClick={(e) => {
          if (!seen()) return;
          e.stopPropagation();
          if (shake.poke(performance.now() / 1000, 'click')) sounds.locked();
        }}
      >
        <planeGeometry args={[(hw + APERTURE.pad) * 2, (hh + APERTURE.pad) * 2]} />
        <meshBasicMaterial side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

/** A small studio for the hall: cheap glass still needs something to reflect. */
function PitEnvironment() {
  return (
    // rendered once (frames={1}), so a bigger cube costs a single bake, not a per-frame price; 128 made the
    // glass streaks and the clearcoat reflections blocky next to the Forge's 256
    <Environment resolution={256} frames={1} environmentIntensity={0.75}>
      <Lightformer form="rect" intensity={2.4} color="#ffffff" position={[0, 4, -5]} scale={[10, 2, 1]} />
      <Lightformer form="rect" intensity={1.4} color="#dce8ff" position={[-5, 0, 2]} scale={[8, 2, 1]} />
      <Lightformer form="rect" intensity={1.2} color="#ffe6d6" position={[5, 0, 2]} scale={[8, 2, 1]} />
      <Lightformer form="ring" intensity={2.6} color="#FF4D00" position={[-3, 2, 1]} scale={2.4} target={[0, 0, 0]} />
    </Environment>
  );
}

/* ------------------------------------------------------------------ *
 * Rig: scroll -> camera, HUD, and re-picking under a still pointer
 * ------------------------------------------------------------------ */

function HallRig({
  scroll,
  rig,
  layout,
  hud,
}: {
  scroll: HallScroll;
  rig: MutableRefObject<Rig>;
  layout: HallLayout;
  hud: Hud;
}) {
  const hudState = useRef({ index: -1, mode: '', p: -1, entered: false, frame: 0 });

  useFrame((state, rawDelta) => {
    const delta = Math.min(rawDelta, 1 / 30);
    const r = rig.current;
    const now = performance.now();
    scroll.update(delta, now);

    r.intro = Math.min(1, r.intro + delta / INTRO_SECONDS);
    r.camZ = -scroll.pos;
    // a breath of parallax from the pointer; the lens never turns, so the corridor stays square
    const px = r.reduced ? 0 : state.pointer.x * 0.16;
    r.camX = THREE.MathUtils.damp(r.camX, px, 3, delta);
    const cam = state.camera;
    r.camY = r.reduced ? 0 : state.pointer.y * 0.08;
    cam.position.set(r.camX, r.camY, r.camZ);

    // keep hover honest while the world slides under a still pointer
    const hs = hudState.current;
    if (Math.abs(scroll.vel) > 0.05 && (hs.frame++ & 1) === 0) {
      (state.events as { update?: () => void }).update?.();
    }

    // HUD: imperative, no React per frame
    const p = Math.round(scroll.progress * 1000) / 1000;
    if (p !== hs.p && hud.rail.current) {
      hs.p = p;
      hud.rail.current.style.setProperty('--p', String(p));
    }
    const idx = slabAt(Math.max(scroll.pos, 0), layout.count, layout.step);
    if (idx !== hs.index && hud.count.current) {
      hs.index = idx;
      const pad = (n: number) => String(n).padStart(2, '0');
      hud.count.current.textContent = `${pad(idx)} / ${pad(layout.count)}`;
    }
    if (scroll.pos > 1) hs.entered = true;
    const mode =
      layout.length > 2 && scroll.pos > layout.length - 0.35 ? 'end' : !hs.entered && scroll.pos < 0.6 ? 'enter' : 'off';
    if (mode !== hs.mode && hud.stage.current) {
      hs.mode = mode;
      hud.stage.current.dataset.hall = mode;
    }
  }, -10);

  return null;
}

/** Keeps a failed optional pass (the focal blur) from taking the whole vault down with it. */
class OptionalPass extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.warn('[Vault] focal blur disabled:', error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Scene({
  cards,
  zeroG,
  scroll,
  rig,
  hud,
  blur,
}: {
  cards: SlabCard[];
  zeroG: boolean;
  scroll: HallScroll;
  rig: MutableRefObject<Rig>;
  hud: Hud;
  /** proximity blur on (desktop, motion allowed) */
  blur: boolean;
}) {
  const size = useThree((s) => s.size);
  const camera = useThree((s) => s.camera);
  const aspect = size.width / Math.max(size.height, 1);

  // portrait stages get a wider lens so the field still reads (same curve the layout is sized from)
  useEffect(() => {
    const cam = camera as THREE.PerspectiveCamera;
    cam.fov = fovFor(aspect);
    cam.updateProjectionMatrix();
  }, [aspect, camera]);

  // bucket the aspect so a window drag doesn't rebuild the hall every pixel
  const aspectKey = Math.round(aspect * 10) / 10;
  const layout = useMemo(() => planHall(cards.length, aspectKey), [cards.length, aspectKey]);
  const drift = useMemo(() => planDrift(cards.length, LINEAR_DAMPING, ANGULAR_DAMPING), [cards.length]);

  const started = useRef(false);
  useEffect(() => {
    scroll.setRange(layout.length);
    if (!started.current) {
      started.current = true;
      // arrive: the lens starts just outside the entrance and glides in
      scroll.reset(rig.current.reduced ? 0 : -1.3);
    }
  }, [layout.length, scroll, rig]);

  // cards only compute their blur radius while the pass is mounted
  useEffect(() => {
    rig.current.blur = blur;
    return () => {
      rig.current.blur = false;
    };
  }, [blur, rig]);

  // selecting a card only records the selection (and so keeps its highlight); it never scrolls the page.
  // Getting to the Forge is the job of the site's own Forge button.
  const setSelectedSlabId = useVaultStore((s) => s.setSelectedSlabId);
  const onSelect = useCallback((id: string) => setSelectedSlabId(id), [setSelectedSlabId]);

  return (
    <>
      <ambientLight intensity={0.7} />
      <directionalLight position={[5, 6, 6]} intensity={0.9} />
      <directionalLight position={[-5, -2, 3]} intensity={0.35} color="#FF4D00" />
      <PitEnvironment />
      <HallRig scroll={scroll} rig={rig} layout={layout} hud={hud} />
      <HallLines layout={layout} scroll={scroll} />
      <HallAperture layout={layout} rig={rig} />
      {/* world gravity stays constant; zero-g is an opposing force each card blends in (see Card) */}
      <Physics gravity={[0, GRAVITY_Y, 0]}>
        <HallShell key={`${layout.halfW}|${layout.zEnd}`} layout={layout} />
        {cards.map((card, i) => (
          <Card
            key={card.id}
            card={card}
            index={i}
            layout={layout}
            drift={drift}
            rig={rig}
            zeroG={zeroG}
            onSelect={onSelect}
          />
        ))}
      </Physics>
      {blur && (
        <OptionalPass>
          <Suspense fallback={null}>
            <FocalBlur />
          </Suspense>
        </OptionalPass>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ *
 * Stage: owns the input, the HUD and the canvas
 * ------------------------------------------------------------------ */

export default function GalleryPitPhysics({
  cards = slabCards,
  zeroG = false,
}: {
  cards?: SlabCard[];
  /** true: no gravity, slabs float loose on their tethers. false: normal gravity. */
  zeroG?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  /** touch / small screens: cap the pixel ratio and skip the blur pass to stay smooth on phones */
  const [lite, setLite] = useState(false);
  const [calm, setCalm] = useState(false);
  const recovery = useContextRecovery('vault');
  const stageRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const countRef = useRef<HTMLSpanElement | null>(null);
  const hud = useMemo<Hud>(() => ({ stage: stageRef, rail: railRef, count: countRef }), []);
  const scroll = useMemo(() => new HallScroll(), []);
  const rig = useRef<Rig>({
    camX: 0,
    camY: 0,
    camZ: 0,
    intro: 0,
    held: false,
    reduced: false,
    blur: false,
    hover: createHoverArbiter(),
    cardPointer: -1,
  });

  useEffect(() => {
    const coarse = window.matchMedia('(pointer: coarse)');
    const narrow = window.matchMedia('(max-width: 767px)');
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => {
      setLite(coarse.matches || narrow.matches);
      setCalm(motion.matches);
    };
    apply();
    const qs = [coarse, narrow, motion];
    qs.forEach((q) => q.addEventListener('change', apply));
    return () => qs.forEach((q) => q.removeEventListener('change', apply));
  }, []);

  useEffect(() => {
    let refresh = 0;
    const swap = requestAnimationFrame(() => {
      setMounted(true);
      refresh = requestAnimationFrame(() => ScrollTrigger.refresh());
    });
    return () => {
      cancelAnimationFrame(swap);
      cancelAnimationFrame(refresh);
    };
  }, []);

  // input: wheel / touch-drag / keys -> HallScroll. Mounted with the stage.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const applyMotion = () => {
      rig.current.reduced = mq.matches;
      scroll.reduced = mq.matches;
    };
    applyMotion();
    mq.addEventListener('change', applyMotion);

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // pinch-zoom / horizontal: not ours
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? window.innerHeight : 1;
      if (scroll.wheel(e.deltaY * unit, performance.now())) {
        e.preventDefault();
        e.stopPropagation(); // keep Lenis from also moving the page
      }
    };
    stage.addEventListener('wheel', onWheel, { passive: false });

    const nav = { id: -1, y: 0, t: 0 };
    const onDown = (e: PointerEvent) => {
      if (rig.current.held || nav.id !== -1) return; // a slab is in hand
      if ((e.target as Element).closest('[data-hall-ui]')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      nav.id = e.pointerId;
      nav.y = e.clientY;
      nav.t = performance.now();
      scroll.dragStart(nav.t);
      stage.dataset.drag = 'true';
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerId !== nav.id) return;
      const now = performance.now();
      if (rig.current.held) {
        // a resting finger turned into a grab (touch): the slab owns this pointer now
        nav.id = -1;
        delete stage.dataset.drag;
        scroll.dragEnd(now);
        return;
      }
      const leftover = scroll.dragMove(e.clientY - nav.y, now, (now - nav.t) / 1000);
      if (leftover !== 0) window.scrollBy(0, leftover); // hall is at its end: the page takes over
      nav.y = e.clientY;
      nav.t = now;
    };
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== nav.id) return;
      nav.id = -1;
      delete stage.dataset.drag;
      scroll.dragEnd(performance.now());
    };
    stage.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);

    // A tap on empty space clears the selection. A press that landed on a card is left to that card (it selects
    // itself, or ends up in hand); a swipe / drag of the hall, the rail and the wheel never count as a tap.
    const tap = { id: -1, x: 0, y: 0, moved: false };
    const onTapDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if ((e.target as Element).closest('[data-hall-ui]')) return;
      tap.id = e.pointerId;
      tap.x = e.clientX;
      tap.y = e.clientY;
      tap.moved = false;
    };
    const onTapMove = (e: PointerEvent) => {
      if (e.pointerId !== tap.id || tap.moved) return;
      const slop = e.pointerType === 'touch' ? DRAG.touchSlop : DRAG.mouseThreshold;
      if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > slop) tap.moved = true;
    };
    const onTapEnd = (e: PointerEvent) => {
      const onCard = rig.current.cardPointer === e.pointerId;
      if (onCard) rig.current.cardPointer = -1;
      if (e.pointerId !== tap.id) return;
      tap.id = -1;
      if (e.type === 'pointerup' && !onCard && !tap.moved) useVaultStore.getState().setSelectedSlabId(null);
    };
    stage.addEventListener('pointerdown', onTapDown);
    window.addEventListener('pointermove', onTapMove);
    window.addEventListener('pointerup', onTapEnd);
    window.addEventListener('pointercancel', onTapEnd);

    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const now = performance.now();
      const big = 3 * HALL.nudge;
      switch (e.key) {
        case 'ArrowDown': scroll.nudge(HALL.nudge, now); break;
        case 'ArrowUp': scroll.nudge(-HALL.nudge, now); break;
        case 'PageDown': scroll.nudge(big, now); break;
        case 'PageUp': scroll.nudge(-big, now); break;
        case ' ': scroll.nudge(e.shiftKey ? -big : big, now); break;
        case 'Home': scroll.jumpTo(0, now); break;
        case 'End': scroll.jumpTo(scroll.max, now); break;
        default: return;
      }
      e.preventDefault();
    };
    stage.addEventListener('keydown', onKey);

    const onPageScroll = () => scroll.notePageScroll(performance.now());
    window.addEventListener('scroll', onPageScroll, { passive: true });

    return () => {
      mq.removeEventListener('change', applyMotion);
      stage.removeEventListener('wheel', onWheel);
      stage.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      stage.removeEventListener('pointerdown', onTapDown);
      window.removeEventListener('pointermove', onTapMove);
      window.removeEventListener('pointerup', onTapEnd);
      window.removeEventListener('pointercancel', onTapEnd);
      useVaultStore.getState().setSelectedSlabId(null); // leaving the vault (e.g. to the grid) drops the selection
      stage.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onPageScroll);
    };
  }, [mounted, scroll]);

  // the rail is a scrubber: press or drag to glide to a depth
  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const track = e.currentTarget.getBoundingClientRect();
    const f = _clamp((e.clientY - track.top) / track.height, 0, 1);
    scroll.jumpTo(f * scroll.max, performance.now());
  };

  if (!mounted) {
    return (
      <div className="w-full h-[70vh] bg-[#050505] border border-[#1A1A1A] grid place-items-center">
        <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/30">DROPPING THE SLABS • BUILDING THE VAULT...</div>
      </div>
    );
  }

  return (
    <div
      ref={stageRef}
      data-hall="enter"
      tabIndex={0}
      role="group"
      aria-label="The vault: a whole field of slabs. Scroll, swipe or use the arrow keys to float through it."
      className="vault-stage w-full h-[72svh] min-h-[420px] md:h-[75vh] relative border border-[#1A1A1A] bg-[#050505] overflow-hidden cursor-none select-none"
    >
      <WebGLGuard
        fallback={
          <div className="absolute inset-0 grid place-items-center p-8 text-center">
            <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/50 leading-relaxed">
              THE VAULT NEEDS WEBGL<br />
              <span className="text-[#F5F3EF]/30">Turn on hardware acceleration in your browser, or flip to the Flat view.</span>
            </div>
          </div>
        }
      >
        {recovery.gaveUp ? (
          <div className="absolute inset-0 grid place-items-center p-8 text-center">
            <div className="font-mono text-[10px] tracking-widest text-[#F5F3EF]/50 leading-relaxed">
              THE VAULT LOST ITS GRAPHICS CONTEXT<br />
              <span className="text-[#F5F3EF]/30">Flip to the Flat view and back, or reload the page.</span>
            </div>
          </div>
        ) : (
          <Canvas
            key={recovery.canvasKey}
            camera={{ position: [0, 0, 0], fov: BASE_FOV, near: 0.1, far: 60 }}
            dpr={[1, lite ? 1.5 : 2]}
            frameloop={recovery.contextLost ? 'never' : 'always'}
            gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
          >
            <ContextGuard label="vault" onLost={recovery.onLost} onRestored={recovery.onRestored} />
            <Scene cards={cards} zeroG={zeroG} scroll={scroll} rig={rig} hud={hud} blur={FOCAL_BLUR && !lite && !calm} />
          </Canvas>
        )}
      </WebGLGuard>

      {/* atmosphere: the hall closes in toward the edges and the far end falls into the void */}
      <div className="vault-haze absolute inset-0 pointer-events-none" aria-hidden="true" />

      <div className="absolute top-0 left-0 right-0 p-2 sm:p-3 flex justify-between gap-2 pointer-events-none">
        <div className="min-w-0 truncate font-mono text-[9px] sm:text-[10px] tracking-widest text-[#F5F3EF]/60 bg-black/70 px-2 sm:px-3 py-1.5 border border-white/10 backdrop-blur">
          THE VAULT • {cards.length} SLABS<span className="hidden md:inline"> • MASS {MASS}</span> • {zeroG ? 'ZERO-G' : `GRAVITY ${GRAVITY_Y}`}
        </div>
        <div className="hidden sm:block shrink-0 font-mono text-[10px] text-[#FF4D00] bg-black/70 px-3 py-1.5 border border-[#FF4D00]/30 backdrop-blur">
          ● SCROLL • DRAG • TOSS • CLICK TO SELECT
        </div>
      </div>

      {/* depth rail: where you are in the hall. Press or drag to glide. */}
      <div
        data-hall-ui
        className="vault-rail-hit absolute right-2 top-1/2 -translate-y-1/2 w-8 py-3 flex justify-center cursor-none touch-none"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          scrub(e);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e);
        }}
        aria-hidden="true"
      >
        <div ref={railRef} className="vault-rail relative">
          <span className="vault-rail-fill" />
          <span className="vault-rail-thumb" />
        </div>
      </div>

      <div className="absolute bottom-0 left-0 right-0 p-2 sm:p-3 bg-gradient-to-t from-black/80 to-transparent pointer-events-none">
        <div className="relative flex justify-between items-end gap-3 font-mono text-[8px] sm:text-[9px] text-[#F5F3EF]/40">
          <span className="tabular shrink-0">
            SLAB <span ref={countRef} className="text-[#F5F3EF]/70">01 / {String(cards.length).padStart(2, '0')}</span>
          </span>
          <span className="vault-hint" data-for="enter">Scroll to step into the vault</span>
          <span className="vault-hint" data-for="end">End of the hall • keep scrolling to head out</span>
          <span className="text-right text-[#F5F3EF]/60">
            <span className="hidden sm:inline">Drag a slab to fling it • click to pick it up</span>
            <span className="sm:hidden">Swipe to float • hold to grab • tap to pick</span>
          </span>
        </div>
      </div>
    </div>
  );
}
