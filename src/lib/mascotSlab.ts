/**
 * The vault slab that waits under the footer mascot's cap (see components/FooterMascot.tsx, lib/mascotScrub.ts).
 *
 * It is the physics vault's own slab, not a look-alike: this file only composes, in 2D, the very painters the vault
 * bakes its WebGL textures from (components/canvas/slab/textures.ts: face plate map, tray, card face, label), at the
 * measured positions of SLAB_SPEC, and the card is the vault's own deck entry (data/slabCards.ts). The vault's 3-D
 * bevels and foil shader are the only things left out; the footer adds a scroll-driven sheen and edge shade (CSS)
 * instead. Loaded on demand, so none of it (nor three.js, which textures.ts imports) is in the footer's first chunk.
 */
import { SLAB_SPEC, REF_TONE, trayLayout } from '@/components/canvas/slab/SlabSpec';
import {
  clipSquircle,
  drawCardFace,
  drawFaceMap,
  drawLabel,
  drawTray,
  innerArtBox,
  mixHex,
  roundRect,
} from '@/components/canvas/slab/textures';
import { cardFaceText, labelText, loadImage } from '@/components/canvas/slab/useSlabTextures';
import { slabCards, type SlabCard } from '@/data/slabCards';

/** The vault card on the mascot's head: a Pudgy Penguin, for the penguin. One line to swap. */
export const MASCOT_CARD_ID = '005';
export const mascotCard = (): SlabCard => slabCards.find((c) => c.id === MASCOT_CARD_ID) ?? slabCards[0];

const surface = (w: number, h: number) => {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  return { canvas, ctx: canvas.getContext('2d')! };
};

/** Paint the whole slab (case, window, tray, card, label, rail) into a canvas `width` px wide. */
export async function buildMascotSlab(width: number): Promise<HTMLCanvasElement | null> {
  const card = mascotCard();
  const [art, logo] = await Promise.all([loadImage(card.art), loadImage('/logo-reference.png')]);
  try {
    await document.fonts?.ready; // the card face and label are typeset in canvas
  } catch {
    /* paint with the fallback faces */
  }

  const S = SLAB_SPEC;
  const W = Math.round(width);
  const H = Math.round((W * S.h) / S.w);
  const u = W / S.w; // px per world unit
  const out = surface(W, H);
  const ctx = out.ctx;
  if (!ctx) return null;

  ctx.save();
  clipSquircle(ctx, W, H, S.radius * u, S.cornerPower, 32);

  // Case body: the smoky shell, shadow side left, key-light side right.
  const shell = ctx.createLinearGradient(0, 0, W, 0);
  shell.addColorStop(0, REF_TONE.rimDark);
  shell.addColorStop(0.6, mixHex(REF_TONE.rimDark, REF_TONE.rimLit, 0.4));
  shell.addColorStop(1, REF_TONE.rimLit);
  ctx.fillStyle = shell;
  ctx.fillRect(0, 0, W, H);

  // Face plate: the measured sheen + moulding lines, inset one moulding step, on its own silhouette.
  const inset = S.stepInset * u;
  const fw = W - inset * 2;
  const fh = H - inset * 2;
  const plate = surface(fw, fh);
  drawFaceMap(plate.ctx, plate.canvas.width, plate.canvas.height);
  ctx.save();
  ctx.translate(inset, inset);
  clipSquircle(ctx, fw, fh, (S.radius - S.stepInset * 0.5) * u, S.cornerPower, 32);
  ctx.drawImage(plate.canvas, 0, 0, fw, fh);
  ctx.restore();

  // Window: the tray floor with its baked contact shadow around the card's cutout.
  const layout = trayLayout();
  const ww = S.windowW * u;
  const wh = S.windowH * u;
  const wx = (W - ww) / 2;
  const wy = S.windowTop * u;
  const tw = layout.planeW * u;
  const th = layout.planeH * u;
  const tray = surface(tw, th);
  drawTray(tray.ctx, tray.canvas.width, tray.canvas.height, layout);
  ctx.save();
  roundRect(ctx, wx, wy, ww, wh, S.windowRadius * u);
  ctx.clip();
  ctx.drawImage(tray.canvas, (W - tw) / 2, wy + wh / 2 - th / 2, tw, th);
  ctx.restore();
  ctx.strokeStyle = 'rgba(0,0,0,0.38)';
  ctx.lineWidth = Math.max(1, u * 0.0035);
  roundRect(ctx, wx, wy, ww, wh, S.windowRadius * u);
  ctx.stroke();

  // The card, in its cutout, cut to its own squircle.
  const cw = S.cardW * u;
  const ch = S.cardH * u;
  const cx = (W - cw) / 2;
  const cy = (S.h / 2 - S.cardY - S.cardH / 2) * u;
  const o = cardFaceText(card, Math.round(cw));
  const face = surface(o.width, o.height);
  drawCardFace(face.ctx, o, art, innerArtBox(o));
  ctx.save();
  ctx.translate(cx, cy);
  clipSquircle(ctx, cw, ch, S.cardRadius * u, S.cornerPower, 24);
  ctx.drawImage(face.canvas, 0, 0, cw, ch);
  ctx.restore();

  // Label plate and its print.
  const lw = S.labelW * u;
  const lh = (lw * S.labelH) / S.labelW;
  const lx = (W - lw) / 2;
  const ly = S.labelTop * u;
  const lo = labelText(card, Math.round(lw), null, logo, false);
  const label = surface(lo.width, lo.height);
  drawLabel(label.ctx, lo);
  ctx.drawImage(label.canvas, lx, ly, lw, lh);
  ctx.strokeStyle = 'rgba(0,0,0,0.4)';
  ctx.lineWidth = Math.max(1, u * 0.003);
  roundRect(ctx, lx, ly, lw, lh, S.labelRadius * u);
  ctx.stroke();

  // The rail between label and window, and its three graded tabs.
  const railX = S.ridgeInset * u;
  const railY = S.ridgeTop * u;
  ctx.fillStyle = mixHex(REF_TONE.faceMid, '#000000', 0.18);
  ctx.fillRect(railX, railY, W - railX * 2, S.ridgeH * u);
  S.ridgeTabs.forEach((tx, i) => {
    ctx.fillStyle = S.ridgeTabTones[i % S.ridgeTabTones.length];
    ctx.fillRect(W / 2 + tx * u - (S.ridgeTabW * u) / 2, (S.ridgeTop + S.ridgeH - S.ridgeTabH) * u, S.ridgeTabW * u, S.ridgeTabH * u);
  });

  // Acrylic veil: a soft diagonal light over the whole case, inside its silhouette.
  const veil = ctx.createLinearGradient(0, 0, W, H);
  veil.addColorStop(0, 'rgba(255,255,255,0.10)');
  veil.addColorStop(0.45, 'rgba(255,255,255,0)');
  veil.addColorStop(1, 'rgba(0,0,0,0.14)');
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();

  return out.canvas;
}
