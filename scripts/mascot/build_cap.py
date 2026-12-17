#!/usr/bin/env python3
"""Builds the footer mascot's floating-cap assets from the five raw cap PNGs.

Usage:  python3 scripts/mascot/build_cap.py <dir with 001.png..005.png> [--public public]
Needs:  numpy, scipy, opencv-python, pillow.

Writes (all WebP, VP8 q-index 21 + alpha plane: the same export profile as the eight mascot frames):
  public/mascot/cap/cap-0N-{800,1280}.webp      the cap, one atlas per pose: FRONT layer on top, BACK layer below
  public/mascot/frames/nemo-poster-{800,1280}.webp   frame 01 on the full camera window (headroom included), with the
                                                      crown that the shared crop cuts off put back from cap 001. It is
                                                      the <img> poster AND frame 01's bitmap in the canvas.
  public/mascot/cap/cap-shadow-{800,1280}.webp  the brim's cast shadow on his face, as a black alpha mask (see below)
  src/lib/mascotCapData.ts                      sprite geometry, in source pixels

How the raw PNGs relate to the mascot frames (measured, not assumed): both live in one 2048 x 2048 source canvas. A
mascot frame is that canvas's bottom 1808 rows (rows 240..2047) scaled by 0.625 (1280 tier) or 0.390625 (800 tier). The
logo patch of cap 001 matches the cap worn in frame 01 at normalised correlation 0.98 with that mapping, so a cap
sprite needs only that mapping to land exactly where the cap sits on Nemo's head in frame 01.

What is done to the raw PNGs:
  * stray pixels (single low-alpha dots at the canvas corner of 002 / 003) are dropped: only the largest blob stays;
  * colour: a smooth per-channel curve, fitted on the overlap of cap 001 with the cap worn in frame 01, so the cap
    carries the mascot's grade (mostly blue: the raw cap is ~5 levels bluer); the curve rolls off in the shadows;
  * downscale with INTER_AREA on premultiplied alpha: the filter whose result is as crisp as the mascot frames
    (Laplacian variance 969 vs 950; Lanczos / cubic come out ~40% crisper);
  * the cap is split into FRONT and BACK. BACK is the dark inner lining seen under the brim: it is behind Nemo's face,
    so it is painted behind him, and FRONT (everything else) in front of him. Drawn back < face < front the cap is the
    same picture as frame 01 when it sits on his head, and it lifts away from him as a hat would.
    alpha_front = a * (1 - m);  alpha_back = a * m / (1 - a * (1 - m))   (so that front-over-back == the original)
  * the shadow: in frame 01 the brim shades his face (down to ~55% brightness just under it), in frame 02 the face is
    bare and evenly lit, so a cap that merely appears on frame 02 would make the forehead pop brighter. The two frames
    are registered, so frame01 / frame02 on the visible face IS the shadow. It is stored as black with alpha = 1 - ratio
    and drawn over frame 02's face (source-atop, times a strength that fades as the cap lifts): at strength 1 that
    reproduces frame 01's face exactly.
"""
import argparse, pathlib, re, sys
import numpy as np, cv2
from PIL import Image
from scipy import ndimage as ndi

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC_W, SRC_H = 2048, 1808          # one mascot frame, in source pixels
CANVAS_Y0 = 240                    # the frame is rows 240.. of the 2048 x 2048 source canvas
HEAD = 1088                        # headroom added above the frames, source px (mirrors HEAD in lib/mascotScrub.ts)
TIERS = {1280: 0.625, 800: 0.390625}
QUALITY = 84                       # -> VP8 q-index 21
ALIGN = 64                         # sprite boxes snap to 64 source px: integer sizes at both tiers

# Quadratic transfer curve per channel (cap -> mascot grade), fitted on cap 001 vs frame 01. See module docstring.
CURVE = {
    'r': (2.70e-04, 0.95347, -5.93107),
    'g': (2.70e-04, 0.90566, 5.29847),
    'b': (7.00e-04, 0.82150, -1.98972),
}


def smooth(x, a, b):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def load_cap(path):
    im = np.array(Image.open(path).convert('RGBA')).astype(np.float32)
    a = im[..., 3] / 255.0
    lab, n = ndi.label(a > 0)
    keep = 1 + int(np.argmax(ndi.sum(a > 0, lab, range(1, n + 1))))
    a = np.where(lab == keep, a, 0.0)                       # stray dots out
    rgb = im[..., :3]
    mx = rgb.max(2)
    w = smooth(mx, 40, 100)                                  # grade the lights, leave the shadows alone
    for ch, key in enumerate('rgb'):
        c = CURVE[key]
        rgb[..., ch] = rgb[..., ch] + (np.polyval(c, rgb[..., ch]) - rgb[..., ch]) * w
    rgb = np.clip(rgb, 0, 255)
    ys, xs = np.nonzero(a > 0.02)
    bbox = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)

    # inner lining: dark red / black region under the brim (lower part of the sprite only, so the logo's black outline
    # is never touched), found as large dark blobs, softened.
    mx = rgb.max(2)
    h = bbox[3] - bbox[1]
    rows = np.arange(a.shape[0])[:, None]
    dark = (mx < 135) & (a > 0.5) & (rows > bbox[1] + 0.62 * h)
    lab, n = ndi.label(dark)
    blob = np.zeros_like(dark)
    for k in range(1, n + 1):
        if (lab == k).sum() > 3000:
            blob |= lab == k
    soft = cv2.GaussianBlur(blob.astype(np.float32), (0, 0), 2.0)
    m = np.clip(soft * 1.6, 0, 1) * np.clip((165 - mx) / 45, 0, 1) * (rows > bbox[1] + 0.55 * h)
    # The sewn rim under the lining (a thin orange edge) is part of the inside: extend the mask DOWN only (never up:
    # the brim's own lower edge must stay in front of his face).
    ext = m.copy()
    for k in range(1, 17):
        ext[k:] = np.maximum(ext[k:], m[:-k])
    m = np.clip(ext, 0, 1).astype(np.float32)   # membership 0..1, independent of alpha (edge pixels are fully 'inside')

    # landmark: the white button on top of the crown (the cap yaws about it, so it is what the poses are aligned on)
    reg = np.zeros(a.shape, bool); reg[bbox[1] - 4:bbox[1] + 90] = True
    white = (a > 0.8) & (rgb.min(2) > 190) & reg
    lab, n = ndi.label(white)
    k = 1 + int(np.argmax(ndi.sum(white, lab, range(1, n + 1))))
    by, bx = [float(v.mean()) for v in np.nonzero(lab == k)]
    low = int(np.nonzero((a > 0.5).any(1))[0].max()) + 1       # lowest opaque row
    return rgb, a, m, bbox, (bx, by), low


def downscale(rgb, a, m, s, size):
    """Premultiplied INTER_AREA downscale of (rgb, a, m) to `size` = (w, h)."""
    r = cv2.resize(np.dstack([rgb * a[..., None], a]), size, interpolation=cv2.INTER_AREA)   # <= 4 channels per call
    ra = r[..., 3]
    rm = cv2.resize(m * a, size, interpolation=cv2.INTER_AREA) / np.maximum(ra, 1e-4)      # alpha-weighted membership
    rrgb = np.where(ra[..., None] > 1e-4, r[..., :3] / np.maximum(ra[..., None], 1e-4), 0)
    return np.clip(rrgb, 0, 255), np.clip(ra, 0, 1), np.clip(rm, 0, 1)


def to_rgba(rgb, a):
    return Image.fromarray(np.dstack([np.round(rgb), np.round(a * 255)]).clip(0, 255).astype(np.uint8), 'RGBA')


def save(im, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, 'WEBP', quality=QUALITY, method=6, alpha_quality=100)


def build_shadow(cap01, out_cap, frames_dir):
    """Brim shadow map from frame 01 / frame 02 (1280 tier), restricted to the face the cap does not cover."""
    rgb, a, m = cap01
    f1 = np.array(Image.open(frames_dir / 'nemo-01-1280.webp').convert('RGBA')).astype(np.float32)
    f2 = np.array(Image.open(frames_dir / 'nemo-02-1280.webp').convert('RGBA')).astype(np.float32)
    s = TIERS[1280]
    # cap 001's FRONT alpha, in frame 01's pixel grid (frame = rows CANVAS_Y0.. of the canvas, scaled)
    full = cv2.resize(a * (1 - m), (1280, 1280), interpolation=cv2.INTER_AREA)
    front = full[int(round(CANVAS_Y0 * s)):int(round(CANVAS_Y0 * s)) + f1.shape[0]]
    covered = cv2.dilate((front > 0.01).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    l1, l2 = f1[..., :3].mean(2), f2[..., :3].mean(2)
    opaque = (f1[..., 3] > 250) & (f2[..., 3] > 250)
    ratio = (l1 + 4) / (l2 + 4)
    d = np.clip(1 - ratio, 0, 0.95)
    valid = (opaque & (l2 > 110) & ~covered).astype(np.float32)    # bright face only: ratios on eyes / beak are noise
    num = cv2.GaussianBlur(d * valid, (0, 0), 5)
    den = cv2.GaussianBlur(valid, (0, 0), 5)
    ds = np.where(den > 0.02, num / np.maximum(den, 1e-4), 0)
    ds = cv2.GaussianBlur(ds, (0, 0), 2) * (f2[..., 3] / 255.0)    # nowhere outside his silhouette
    ds[ds < 0.012] = 0
    ys, xs = np.nonzero(ds > 0)
    ph = ALIGN * s
    x0 = int(xs.min() // ph * ph); x1 = int(-(-(xs.max() + 1) // ph) * ph)
    y0 = int(ys.min() // ph * ph); y1 = int(-(-(ys.max() + 1) // ph) * ph)
    box = dict(x=int(round(x0 / s)), y=int(round(y0 / s)), w=int(round((x1 - x0) / s)), h=int(round((y1 - y0) / s)))
    pad = np.zeros((max(y1, ds.shape[0]), max(x1, ds.shape[1])), np.float32)   # the aligned box may overrun the frame
    pad[:ds.shape[0], :ds.shape[1]] = ds
    crop = pad[y0:y1, x0:x1]
    for tw, sc in TIERS.items():
        size = (int(box['w'] * sc), int(box['h'] * sc))
        c = cv2.resize(crop, size, interpolation=cv2.INTER_AREA)
        im = Image.fromarray(np.dstack([np.zeros(c.shape + (3,)), np.round(c * 255)]).clip(0, 255).astype(np.uint8), 'RGBA')
        save(im, out_cap / f'cap-shadow-{tw}.webp')
    return box


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cap_dir')
    ap.add_argument('--public', default=str(ROOT / 'public'))
    args = ap.parse_args()
    cap_dir, public = pathlib.Path(args.cap_dir), pathlib.Path(args.public)
    out_cap, out_frames = public / 'mascot/cap', public / 'mascot/frames'

    sprites = []
    caps = []
    for i in range(1, 6):
        rgb, a, m, bbox, btn, low = load_cap(cap_dir / f'{i:03d}.png')
        caps.append((rgb, a, m))
        x0 = max(0, (bbox[0] - 8) // ALIGN * ALIGN)
        y0 = max(0, (bbox[1] - 8) // ALIGN * ALIGN)
        x1 = min(SRC_W, -(-(bbox[2] + 8) // ALIGN) * ALIGN)
        y1 = -(-(bbox[3] + 8) // ALIGN) * ALIGN
        sprites.append(dict(id=f'{i:02d}', x=x0, y=y0, w=x1 - x0, h=y1 - y0, bx=round(btn[0], 1), by=round(btn[1], 1), low=low))
        for tw, s in TIERS.items():
            size = (int((x1 - x0) * s), int((y1 - y0) * s))
            rr, ra, rm = downscale(rgb[y0:y1, x0:x1], a[y0:y1, x0:x1], m[y0:y1, x0:x1], s, size)
            af = ra * (1 - rm)
            ab = ra * rm / np.maximum(1 - ra * (1 - rm), 1e-4)
            ab = np.where(ra * (1 - rm) > 0.9999, 0, ab)
            atlas = Image.new('RGBA', (size[0], size[1] * 2))
            atlas.paste(to_rgba(rr, af), (0, 0))
            atlas.paste(to_rgba(rr, np.clip(ab, 0, 1)), (0, size[1]))
            save(atlas, out_cap / f'cap-{i:02d}-{tw}.webp')

    # Frame 01's crown (the cap's top is cut by the shared crop): cap 001's top, feathered into frame 01's own pixels.
    rgb, a, m = caps[0]
    cy0, cy1 = 192, 320                                      # canvas rows (frame rows -48 .. 80 of the source)
    cols = np.nonzero((a[cy0:cy1] > 0.02).any(0))[0]
    cx0 = max(0, int(cols.min()) // ALIGN * ALIGN)
    cx1 = min(SRC_W, -(-(int(cols.max()) + 1) // ALIGN) * ALIGN)
    feather = 1 - smooth(np.arange(cy0, cy1).astype(np.float32), CANVAS_Y0 + 4, CANVAS_Y0 + 64)
    crown = dict(x=cx0, y=cy0, w=cx1 - cx0, h=cy1 - cy0)   # not shipped: baked into the poster
    for tw, s in TIERS.items():
        size = (int(crown['w'] * s), int(crown['h'] * s))
        rr, ra, _ = downscale(rgb[cy0:cy1, cx0:cx1], a[cy0:cy1, cx0:cx1], m[cy0:cy1, cx0:cx1], s, size)
        fe = cv2.resize(np.repeat(feather[:, None], 1, 1), (1, size[1]), interpolation=cv2.INTER_AREA)
        patch = to_rgba(rr, ra * fe)
        # poster = frame 01 on the full camera window, with the crown laid back over its cut top
        f1 = Image.open(out_frames / f'nemo-01-{tw}.webp').convert('RGBA')
        win_h = int(round((SRC_H + HEAD) * s))
        poster = Image.new('RGBA', (f1.width, win_h))
        top = int(round(HEAD * s))
        poster.paste(f1, (0, top))
        layer = Image.new('RGBA', poster.size)
        layer.paste(patch, (int(round(crown['x'] * s)), int(round((crown['y'] - CANVAS_Y0) * s)) + top))
        poster = Image.alpha_composite(poster, layer)
        save(poster, out_frames / f'nemo-poster-{tw}.webp')

    shadow = build_shadow(caps[0], out_cap, out_frames)

    ts = ["// GENERATED by scripts/mascot/build_cap.py. Do not edit by hand.",
          "// Sprite boxes are in the 2048 x 2048 source canvas (a mascot frame is its rows 240..2047), in source pixels.",
          "// `x y w h` = the sprite's box; `bx by` = the cap's top button; `low` = its lowest opaque row.",
          "export const CAP_SPRITES = ["]
    for s in sprites:
        ts.append(f"  {{ id: '{s['id']}', x: {s['x']}, y: {s['y']}, w: {s['w']}, h: {s['h']}, bx: {s['bx']}, by: {s['by']}, low: {s['low']} }},")
    ts.append("] as const;")
    ts.append("// The brim's shadow on his face in frame 01, as a mask over frame 02: box in frame source px (frame coordinates).")
    ts.append(f"export const CAP_SHADOW = {{ x: {shadow['x']}, y: {shadow['y']}, w: {shadow['w']}, h: {shadow['h']} }} as const;")
    (ROOT / 'src/lib/mascotCapData.ts').write_text('\n'.join(ts) + '\n')
    print('sprites', sprites, '\ncrown', crown, '\nshadow', shadow)


if __name__ == '__main__':
    sys.exit(main())
