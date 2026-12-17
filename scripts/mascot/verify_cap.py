#!/usr/bin/env python3
"""Checks the floating-cap assets (scripts/mascot/build_cap.py) against the mascot frames they sit on.

Usage:  python3 scripts/mascot/verify_cap.py [--public public]
Needs:  numpy, pillow.  Exits 1 if any check fails.

  1. every file exists, is WebP VP8 with an alpha plane at q-index 21 (the frames' export profile), at the exact size
     its tier implies (sprite boxes snap to 64 source px, so both tiers are integers);
  2. the poster is frame 01 on the full camera window: its frame rows equal nemo-01 (outside the crown rows), and its
     crown rows hold the cap's top that the shared crop cuts off;
  3. the handoff: cap BACK < frame 02 (+ brim shadow at strength 1) < cap FRONT, composed the way the canvas paints
     the first step, equals frame 01: on the cap, on the bright skin under the brim and on the body, within re-encode
     noise. This is the "seamless Frame 01 -> Frame 02" check, done on the shipped files;
  4. no sprite touches its box edge (nothing is cropped), and the corners are clean (no stray pixels).
"""
import argparse, pathlib, re, struct, sys
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC_W, SRC_H, CANVAS_Y0, HEAD = 2048, 1808, 240, 1088
TIERS = {1280: 0.625, 800: 0.390625}

ap = argparse.ArgumentParser(); ap.add_argument('--public', default=str(ROOT / 'public')); args = ap.parse_args()
PUB = pathlib.Path(args.public)
fails = []


def check(ok, msg):
    print(('  ok   ' if ok else '  FAIL ') + msg)
    if not ok: fails.append(msg)


# Verbatim from verify_frames.py: the VP8 base quantizer index (21 for the frames).
def qidx(path):  # VP8 y_ac_qi from the bitstream header
    d = path.read_bytes(); i = d.index(b'VP8 ') + 8 + 10; v = (d[i] << 8) | d[i+1]; p = i + 2; r = 255; bits = 0
    def rb():
        nonlocal v, r, bits, p
        sp = 1 + (((r-1)*128) >> 8); big = sp << 8
        if v >= big: b = 1; r -= sp; v -= big
        else: b = 0; r = sp
        while r < 128:
            r <<= 1; v <<= 1; bits += 1
            if bits == 8: bits = 0; v |= d[p] if p < len(d) else 0; p += 1
        return b
    lit = lambda n: sum(rb() << (n-1-k) for k in range(n))
    rb(); rb()
    if rb():
        um = rb(); ud = rb()
        if ud:
            rb()
            for _ in range(4):
                if rb(): lit(7); rb()
            for _ in range(4):
                if rb(): lit(6); rb()
        if um:
            for _ in range(3):
                if rb(): lit(8)
    rb(); lit(6); lit(3)
    if rb() and rb():
        for _ in range(8):
            if rb(): lit(6); rb()
    lit(2); return lit(7)


def has_alpha(path): return b'ALPH' in path.read_bytes()[:128] or b'VP8X' in path.read_bytes()[:16]


# Sprite geometry, read from the generated TS (single source of truth)
ts = (ROOT / 'src/lib/mascotCapData.ts').read_text()
sprites = [dict(zip('xywh', map(int, m))) for m in re.findall(r"x: (\d+), y: (\d+), w: (\d+), h: (\d+), bx", ts)]
sh = re.search(r"CAP_SHADOW = \{ x: (\d+), y: (\d+), w: (\d+), h: (\d+) \}", ts)
shadow = dict(zip('xywh', map(int, sh.groups())))
bxby = [(float(a), float(b)) for a, b in re.findall(r"bx: ([\d.]+), by: ([\d.]+)", ts)]

print('1. files, profile, sizes')
for tw, s in TIERS.items():
    for i, sp in enumerate(sprites):
        f = PUB / f'mascot/cap/cap-{i + 1:02d}-{tw}.webp'
        check(f.exists(), f'[{tw}] {f.name} exists') or None
        if not f.exists(): continue
        im = Image.open(f); want = (int(sp['w'] * s), int(sp['h'] * s) * 2)
        check(im.size == want and has_alpha(f), f'[{tw}] {f.name} atlas {im.size} == {want}, alpha plane')
        check(qidx(f) == 21, f'[{tw}] {f.name} q-index {qidx(f)} == 21')
    f = PUB / f'mascot/cap/cap-shadow-{tw}.webp'; im = Image.open(f)
    check(im.size == (int(shadow['w'] * s), int(shadow['h'] * s)), f'[{tw}] {f.name} size {im.size}')
    f = PUB / f'mascot/frames/nemo-poster-{tw}.webp'; im = Image.open(f)
    check(im.size == (int(SRC_W * s), int(round((SRC_H + HEAD) * s))) and qidx(f) == 21, f'[{tw}] {f.name} size {im.size}, q-index {qidx(f)}')

print('2. poster = frame 01 on the camera window, crown restored')
for tw, s in TIERS.items():
    p = np.array(Image.open(PUB / f'mascot/frames/nemo-poster-{tw}.webp').convert('RGBA')).astype(float)
    f1 = np.array(Image.open(PUB / f'mascot/frames/nemo-01-{tw}.webp').convert('RGBA')).astype(float)
    top = int(round(HEAD * s)); body = p[top + int(80 * s):top + f1.shape[0]]; ref = f1[int(80 * s):]
    d = np.abs(body[..., :3] * body[..., 3:4] / 255 - ref[..., :3] * ref[..., 3:4] / 255).max(2)
    # the poster is a second lossy encode of frame 01 (q-index 21 -> 21): ~1.4 (1280) to ~1.8 (800) of 255 is generation loss
    check(d.mean() < 2.5, f'[{tw}] poster frame rows == nemo-01 below the crown (mean |d| {d.mean():.2f} < 2.5)')
    row0 = p[top, :, 3] > 128; row0_ref = f1[0, :, 3] > 128
    above = p[top - int(20 * s):top, :, 3].max()
    check(row0.sum() > row0_ref.sum() and above > 128, f'[{tw}] crown restored above the crop (row 0 opaque span {row0_ref.sum()} -> {row0.sum()} px, cap reaches above it)')

print('3. handoff: back < frame 02 + shadow < front  ==  frame 01')
s = TIERS[1280]
f1 = np.array(Image.open(PUB / 'mascot/frames/nemo-01-1280.webp').convert('RGBA')).astype(float)
f2 = np.array(Image.open(PUB / 'mascot/frames/nemo-02-1280.webp').convert('RGBA')).astype(float)
H, W = f1.shape[:2]
at = np.array(Image.open(PUB / 'mascot/cap/cap-01-1280.webp').convert('RGBA')).astype(float)
sp = sprites[0]; half = at.shape[0] // 2
front, back = at[:half], at[half:]
canvas = np.zeros((H + 200, W, 4)); ox, oy = int(round(sp['x'] * s)), int(round((sp['y'] - CANVAS_Y0) * s)) + 100


def over(dst, src, x, y):
    h, w = src.shape[:2]
    # clip
    y0, x0 = max(y, 0), max(x, 0); y1, x1 = min(y + h, dst.shape[0]), min(x + w, dst.shape[1])
    s_ = src[y0 - y:y1 - y, x0 - x:x1 - x]; d_ = dst[y0:y1, x0:x1]
    sa, da = s_[..., 3:4] / 255, d_[..., 3:4] / 255
    oa = sa + da * (1 - sa)
    d_[..., :3] = np.where(oa > 0, (s_[..., :3] * sa + d_[..., :3] * da * (1 - sa)) / np.maximum(oa, 1e-6), 0)
    d_[..., 3:4] = oa * 255


over(canvas, back, ox, oy)
head = f2.copy()
shd = np.array(Image.open(PUB / 'mascot/cap/cap-shadow-1280.webp').convert('RGBA')).astype(float)
sx, sy = int(round(shadow['x'] * s)), int(round(shadow['y'] * s))
alpha = np.zeros((H, W)); h_, w_ = min(shd.shape[0], H - sy), min(shd.shape[1], W - sx); alpha[sy:sy + h_, sx:sx + w_] = shd[:h_, :w_, 3] / 255
head[..., :3] *= (1 - alpha)[..., None]
over(canvas, np.pad(head, ((100, 100), (0, 0), (0, 0))), 0, 0)
over(canvas, front, ox, oy)
seat = canvas[100:100 + H]
vis = lambda x: x[..., :3] * x[..., 3:4] / 255
d = np.abs(vis(seat) - vis(f1)).max(2)
inner = (f1[..., 3] > 250) & (seat[..., 3] > 250)
yy = np.arange(H)[:, None] + np.zeros((1, W)); xx = np.arange(W)[None, :] + np.zeros((H, 1))
lum = vis(f1).mean(2)
for nm, m in {'cap (crown to brim)': (yy < 330) & (xx > 250 * 0.625 * 1.6), 'bright skin under the brim': (yy >= 330) & (yy < 800) & (lum > 170) & (xx > 380) & (xx < 940), 'body': yy >= 700}.items():
    mm = m & inner
    check(d[mm].mean() < 7.0, f'{nm}: mean |d| {d[mm].mean():.2f} < 7 (re-encode noise is ~3-5)')
lm = vis(seat).mean(2)[(yy >= 330) & (yy < 800) & (lum > 170) & inner].mean() - lum[(yy >= 330) & (yy < 800) & (lum > 170) & inner].mean()
check(abs(lm) < 2.0, f'face luminance step across the handoff {lm:+.2f} of 255 (no pop)')

print('4. sprites uncropped, corners clean')
for tw in TIERS:
    for i in range(len(sprites)):
        a = np.array(Image.open(PUB / f'mascot/cap/cap-{i + 1:02d}-{tw}.webp').convert('RGBA'))[..., 3]
        hh = a.shape[0] // 2
        edge = max(a[:hh][0].max(), a[:hh][-1].max(), a[:hh][:, 0].max(), a[:hh][:, -1].max())
        check(edge < 8, f'[{tw}] cap-{i + 1:02d} nothing touches the box edge (max edge alpha {edge})')

print('\nALL CHECKS PASSED' if not fails else f'\n{len(fails)} CHECK(S) FAILED'); sys.exit(1 if fails else 0)
