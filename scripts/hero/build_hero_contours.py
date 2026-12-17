#!/usr/bin/env python3
"""
Derive the hero's intro stroke paths from the real layer art and write them as typed modules
(src/components/canvas/hero/contours/{desktop,mobile}.ts).

    python3 scripts/hero/build_hero_contours.py            # reads public/hero/<set>/*.webp
    python3 scripts/hero/build_hero_contours.py --preview /tmp/hero-contours   # also writes review PNGs

What it traces
  Only the layers that are on screen when the intro ends: BACKGROUND + CLOUD. The mountain layer is withheld until
  the scroll phase pushes it up, so it is deliberately not drawn here.

  Four contour levels, coarse -> fine, the same ladder the donor animation uses (its S.L[0..3]):
    L0  broad silhouette   the cloud bank's outer edge (alpha 50% contour) + the strongest large-scale edges
                           (skyline, ridge lines, big cloud masses)                         -> "rough outline" stage
    L1  major structure    ridges, snow fields, cloud-bank masses
    L2  interior contours  rock faces, gullies, puff edges                                   -> "detail layering" stage
    L3  fine detail        texture-scale edges
  Each finer level skips pixels already claimed by a coarser one, so a contour is never drawn twice.

Why per-layer
  Contours are stored in each layer's OWN image space (art units: 1600x900 desktop, 900x1600 mobile, the same space the
  donor uses) and tagged with the layer they came from. At runtime they go through that layer's real on-screen transform
  (cover fit x the layer's own parallax zoom), exactly as the shader places the pixels, so the strokes land on the real
  edges at every viewport size on a set, even though the two layers do not scale identically.
  Background contours that sit deep under the opaque cloud bank can never be visible and are dropped here; the
  rest are culled per vertex at runtime against the cloud's real on-screen alpha.

Encoding (see heroStrokeTypes.ts): each polyline is [layer, x0, y0, dx1, dy1, dx2, dy2, ...], layer 0 = background,
1 = cloud, integer art units, deltas from the previous vertex.

Needs: numpy, pillow, opencv-python, scipy, scikit-image.
"""
import argparse, os, sys
import numpy as np
import cv2
from PIL import Image
from scipy import ndimage
from skimage import feature, measure, morphology

ART = {"desktop": (1600, 900), "mobile": (900, 1600)}  # art space per set (the layers' own aspect, rounded to ints)

# Per level: Gaussian sigma (art px) the edge detector looks through, Canny hysteresis as QUANTILES of the layer's own
# gradient magnitude (the cloud layer is ~10x softer than the background, so absolute thresholds cannot serve both),
# the shortest chain worth keeping (art px, after simplification), and the Douglas-Peucker tolerance (art px).
# `floor` keeps a featureless layer from being traced for noise (0..1 luminance gradient).
LEVELS = [
    dict(sigma=4.2, lo=0.915, hi=0.970, minlen=90, eps=2.2, floor=0.004),
    dict(sigma=2.8, lo=0.890, hi=0.955, minlen=52, eps=1.5, floor=0.004),
    dict(sigma=1.8, lo=0.860, hi=0.935, minlen=30, eps=1.1, floor=0.005),
    dict(sigma=1.2, lo=0.830, hi=0.915, minlen=18, eps=0.9, floor=0.006),
]
LEVEL_GAP = 3  # px: a finer level skips anything within this distance of a coarser level's edges
BORDER = 10  # px: the frame's own edge is never traced (the mobile background carries a stray darker column there)
HIDDEN_DEPTH = 80  # px: bg contours deeper than this inside the opaque cloud can never show, whatever the zoom / crop
SORT = ["length", "x", "x", "x"]  # draw order inside a level: L0 longest first, finer levels sweep left -> right (donor)


def load(setname, root):
    w, h = ART[setname]
    bg = Image.open(os.path.join(root, setname, "background.webp")).convert("RGB")
    cl = Image.open(os.path.join(root, setname, "cloud.webp")).convert("RGBA")
    bg = np.asarray(bg.resize((w, h), Image.LANCZOS)).astype(np.float32) / 255.0
    cl = np.asarray(cl.resize((w, h), Image.LANCZOS)).astype(np.float32) / 255.0
    return bg, cl


def luma(rgb):
    return rgb[..., 0] * 0.2126 + rgb[..., 1] * 0.7152 + rgb[..., 2] * 0.0722


NB = np.ones((3, 3), np.uint8)


def trace(skel):
    """Skeleton bitmap -> ordered pixel chains (junction pixels removed so every chain is a simple path)."""
    skel = skel.astype(np.uint8)
    deg = cv2.filter2D(skel, -1, NB, borderType=cv2.BORDER_CONSTANT) - skel
    seg = (skel == 1) & (deg <= 2)
    lab, n = ndimage.label(seg, structure=np.ones((3, 3)))
    chains = []
    if n == 0:
        return chains
    ys, xs = np.nonzero(lab)
    order = np.argsort(lab[ys, xs], kind="stable")
    ys, xs = ys[order], xs[order]
    ids = lab[ys, xs]
    bounds = np.flatnonzero(np.diff(ids)) + 1
    for cy, cx in zip(np.split(ys, bounds), np.split(xs, bounds)):
        pts = {(int(y), int(x)) for y, x in zip(cy, cx)}
        adj = {}
        for (y, x) in pts:
            adj[(y, x)] = [(y + dy, x + dx) for dy in (-1, 0, 1) for dx in (-1, 0, 1) if (dy or dx) and (y + dy, x + dx) in pts]
        start = next((p for p, a in adj.items() if len(a) <= 1), next(iter(adj)))  # an end if there is one, else a loop
        path, seen, cur = [start], {start}, start
        while True:
            nxt = [q for q in adj[cur] if q not in seen]
            if not nxt:
                break
            # prefer the orthogonal neighbour (keeps the chain from cutting corners across 2-px bumps)
            nxt.sort(key=lambda q: abs(q[0] - cur[0]) + abs(q[1] - cur[1]))
            cur = nxt[0]
            path.append(cur)
            seen.add(cur)
        chains.append(np.array([(x, y) for y, x in path], np.float32))
    return chains


def simplify(pts, eps):
    if len(pts) < 3:
        return pts
    return cv2.approxPolyDP(pts.reshape(-1, 1, 2), eps, False).reshape(-1, 2)


def arclen(p):
    return float(np.hypot(*np.diff(p, axis=0).T).sum()) if len(p) > 1 else 0.0


def edge_chains(L, region, level, taken):
    """Canny at one level over `region`, minus what coarser levels already drew -> simplified polylines."""
    g = ndimage.gaussian_gradient_magnitude(L, level["sigma"])
    lo, hi = np.quantile(g[region], [level["lo"], level["hi"]])
    lo, hi = max(lo, level["floor"]), max(hi, level["floor"] * 2)
    e = feature.canny(L, sigma=level["sigma"], low_threshold=lo, high_threshold=hi, mask=region)
    e &= ~taken
    skel = morphology.skeletonize(e)
    out = []
    for c in trace(skel):
        p = simplify(c, level["eps"])
        if arclen(p) >= level["minlen"]:
            out.append(p)
    return out


def silhouette(alpha, eps):
    """The cloud bank's outer edge: the 50% alpha contour, in art px."""
    a = ndimage.gaussian_filter(alpha, 1.6)
    out = []
    for c in measure.find_contours(a, 0.5):
        p = np.stack([c[:, 1], c[:, 0]], 1).astype(np.float32)
        # drop the stretches that merely run along the frame (the bank is cut by it, that is not an edge)
        H, W = a.shape
        on = (p[:, 0] > 2) & (p[:, 0] < W - 3) & (p[:, 1] > 2) & (p[:, 1] < H - 3)
        runs = np.split(np.arange(len(p)), np.flatnonzero(np.diff(on.astype(np.int8))) + 1)
        for r in runs:
            if len(r) > 2 and on[r[0]]:
                q = simplify(p[r], eps)
                if arclen(q) > 60:
                    out.append(q)
    return out


def encode(layer, p):
    q = np.rint(p).astype(int)
    keep = np.r_[True, np.any(np.diff(q, axis=0) != 0, axis=1)]  # rounding can collapse neighbours
    q = q[keep]
    if len(q) < 2:
        return None
    d = np.diff(q, axis=0)
    return [layer, int(q[0, 0]), int(q[0, 1])] + [int(v) for v in d.reshape(-1)]


def build(setname, root, preview=None):
    W, H = ART[setname]
    bg, cl = load(setname, root)
    alpha = cl[..., 3]
    cloud_in = alpha > 0.5
    cloud_edge_free = ndimage.binary_erosion(cloud_in, iterations=4)  # no edges born of the cloud's own boundary
    depth = ndimage.distance_transform_edt(cloud_in)
    bg_region = depth <= HIDDEN_DEPTH  # where the background can ever show through / past the cloud bank
    inner = np.zeros((H, W), bool)
    inner[BORDER:-BORDER, BORDER:-BORDER] = True
    bg_region &= inner
    cloud_edge_free &= inner
    Lb, Lc = luma(bg), luma(cl[..., :3])

    levels, taken = [], np.zeros((H, W), bool)
    for li, lv in enumerate(LEVELS):
        items = []  # (layer, pts)
        for layer, L, region in ((0, Lb, bg_region), (1, Lc, cloud_edge_free)):
            for p in edge_chains(L, region, lv, taken):
                items.append((layer, p))
        if li == 0:
            for p in silhouette(alpha, lv["eps"]):
                items.append((1, p))
        # everything this level claims keeps finer levels off the same pixels
        claim = np.zeros((H, W), np.uint8)
        for _, p in items:
            cv2.polylines(claim, [np.rint(p).astype(np.int32).reshape(-1, 1, 2)], False, 1, 1)
        taken |= cv2.dilate(claim, np.ones((2 * LEVEL_GAP + 1,) * 2, np.uint8)).astype(bool)
        if SORT[li] == "length":
            items.sort(key=lambda it: -arclen(it[1]))
        else:
            items.sort(key=lambda it: float(it[1][:, 0].min()))
        enc = [e for e in (encode(l, p) for l, p in items) if e]
        levels.append(enc)
        n = sum(len(e) // 2 - 1 for e in enc)
        print(f"  {setname:8s} L{li}: {len(enc):5d} polylines, {n:6d} vertices")

    if preview:
        os.makedirs(preview, exist_ok=True)
        comp = bg * (1 - alpha[..., None]) + cl[..., :3] * alpha[..., None]
        canvas = (comp * 0.28 * 255).astype(np.uint8)  # dimmed so the lines read
        cols = [(255, 77, 0), (255, 200, 40), (60, 220, 255), (200, 120, 255)]
        for li, enc in enumerate(levels):
            for e in enc:
                x, y, pts = e[1], e[2], [(e[1], e[2])]
                for i in range(3, len(e), 2):
                    x += e[i]
                    y += e[i + 1]
                    pts.append((x, y))
                cv2.polylines(canvas, [np.array(pts, np.int32).reshape(-1, 1, 2)], False, cols[li][::-1], 1 if li else 2, cv2.LINE_AA)
        Image.fromarray(canvas[..., ::-1] if False else canvas).save(os.path.join(preview, f"{setname}_contours.png"))
    return levels


def write(setname, levels, outdir):
    os.makedirs(outdir, exist_ok=True)
    W, H = ART[setname]
    path = os.path.join(outdir, f"{setname}.ts")
    rows = ["    [\n" + ",\n".join("      [" + ",".join(map(str, e)) + "]" for e in lv) + "\n    ]" for lv in levels]
    with open(path, "w") as f:
        f.write(
            "// GENERATED by scripts/hero/build_hero_contours.py - do not edit by hand.\n"
            f"// {setname}: contour polylines traced from the background + cloud layers, in art units ({W}x{H}).\n"
            "import type { HeroContourSet } from '../heroStrokeTypes';\n\n"
            f"const data: HeroContourSet = {{\n  width: {W},\n  height: {H},\n  levels: [\n" + ",\n".join(rows) + "\n  ],\n};\n\n"
            "export default data;\n"
        )
    print(f"  {setname:8s} -> {path}  ({os.path.getsize(path) / 1024:.0f} KB)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="public/hero", help="folder holding <set>/background.webp + cloud.webp")
    ap.add_argument("--out", default="src/components/canvas/hero/contours")
    ap.add_argument("--preview", default=None, help="also write review PNGs (contours over the dimmed composite) here")
    ap.add_argument("--sets", nargs="*", default=list(ART))
    args = ap.parse_args()
    for s in args.sets:
        write(s, build(s, args.root, args.preview), args.out)


if __name__ == "__main__":
    sys.exit(main())
