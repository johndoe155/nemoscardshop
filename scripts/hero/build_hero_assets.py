#!/usr/bin/env python3
"""
Build the hero layer textures (public/hero/**) and the typed manifest
(src/components/canvas/hero/heroAssets.ts) from the layered PNG exports.

    python3 scripts/hero/build_hero_assets.py --desktop <dir|zip> --mobile <dir|zip>

Why this exists
  * The source PNGs are 2-5 MB each. WebP (with alpha) is ~10x smaller and decodes
    the same, which matters because the hero canvas is the first thing the preloader waits on.
  * The cloud PNGs carry BLACK rgb under their transparent pixels. Bilinear + mip filtering
    blends that black into the soft cloud edge (dark fringe). We bleed the nearest opaque colour
    outward so filtering stays clean.
  * The mobile mountain PNG has a fully transparent last pixel row (1px gap at the viewport floor
    once the layer settles). We repair it by repeating the row above.
  * `top` (first visible row, as a 0..1 fraction of image height) is measured from the real alpha so
    the pull-down / push-up travel distances are derived from the art, not hard-coded.

Layer roles are pinned to the exact files that were delivered (see ROLES). If you re-export the art
with new names, update ROLES; everything else is automatic.
Needs: pillow, numpy, scipy.
"""
import argparse, io, json, os, sys, zipfile
import numpy as np
from PIL import Image
from scipy import ndimage

ROLES = {
    "desktop": {
        "background": "6796d690-e729-11f1-8538-610f8bb8ed15.png",
        "mountain": "39d81ea0-e380-11f1-9d17-470c7eaf5795 (1).png",
        "cloud": "694338f0-e727-11f1-8538-610f8bb8ed15.png",
    },
    "mobile": {
        "background": "7ff7f260-e728-11f1-8538-610f8bb8ed15.png",
        "mountain": "4ebd0170-e37e-11f1-9d17-470c7eaf5795 (1).png",
        "cloud": "2921fc70-e727-11f1-8538-610f8bb8ed15.png",
    },
}
# Longest-edge cap per set. Desktop keeps native resolution; mobile is capped to ~3x a 414pt phone
# (a 1584x2816 texture is 71 MB of GPU memory with mips, 1242x2208 is ~44 MB).
MAX_LONG_EDGE = {"desktop": 2816, "mobile": 2208}
WEBP_QUALITY = 88
SRC_ALPHA = 16  # pixels with alpha >= this are trusted colour sources for the edge bleed


def read(src, name):
    if os.path.isdir(src):
        return Image.open(os.path.join(src, name)).convert("RGBA")
    with zipfile.ZipFile(src) as z:
        return Image.open(io.BytesIO(z.read(name))).convert("RGBA")


def bleed(rgba):
    a = rgba[..., 3]
    hole = a < SRC_ALPHA
    if not hole.any() or hole.all():
        return rgba
    idx = ndimage.distance_transform_edt(hole, return_distances=False, return_indices=True)
    out = rgba.copy()
    out[..., :3] = rgba[idx[0], idx[1], :3]
    return out


def fix_floor(rgba):
    """Repeat the row above if the last row is (almost) fully transparent while its neighbour is not."""
    a = rgba[..., 3].astype(np.float32)
    if a[-1].mean() < 0.5 * a[-2].mean():
        rgba[-1] = rgba[-2]
        return rgba, True
    return rgba, False


def top_fraction(rgba):
    a = rgba[..., 3]
    rows = (a > 8).sum(1)
    return float(np.argmax(rows >= 3)) / a.shape[0]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--desktop", required=True)
    ap.add_argument("--mobile", required=True)
    ap.add_argument("--out", default="public/hero")
    ap.add_argument("--manifest", default="src/components/canvas/hero/heroAssets.ts")
    args = ap.parse_args()
    srcs = {"desktop": args.desktop, "mobile": args.mobile}

    manifest = {}
    for setname, roles in ROLES.items():
        os.makedirs(os.path.join(args.out, setname), exist_ok=True)
        manifest[setname] = {}
        aspects = set()
        for role, fname in roles.items():
            im = read(srcs[setname], fname)
            arr = np.array(im)
            w0, h0 = im.size
            aspects.add(round(w0 / h0, 4))
            info = {}
            if role != "background":
                arr, fixed = fix_floor(arr)
                info["top"] = round(top_fraction(arr), 5)
                arr = bleed(arr)
                if fixed:
                    print(f"  [{setname}/{role}] repaired transparent floor row")
            im = Image.fromarray(arr, "RGBA")
            scale = min(1.0, MAX_LONG_EDGE[setname] / max(w0, h0))
            # never upscale a layer: the mountain is exported at a lower native res than its siblings
            # and keeps it (the shader maps all three by normalised UV, so differing res is fine)
            if scale < 1.0 and role != "mountain":
                im = im.resize((round(w0 * scale), round(h0 * scale)), Image.LANCZOS)
            w, h = im.size
            path = os.path.join(args.out, setname, f"{role}.webp")
            if role == "background":
                im.convert("RGB").save(path, "WEBP", quality=WEBP_QUALITY, method=6)
            else:
                im.save(path, "WEBP", quality=WEBP_QUALITY, alpha_quality=100, method=6, exact=True)
            kb = os.path.getsize(path) / 1024
            print(f"{setname:8s}{role:11s}{w0}x{h0} -> {w}x{h}  {kb:7.0f} KB  {info}")
            info.update(url=f"/hero/{setname}/{role}.webp", width=w, height=h)
            manifest[setname][role] = info
        assert len(aspects) == 1, f"{setname}: layers disagree on aspect ratio {aspects}"
        manifest[setname]["aspect"] = aspects.pop()

    body = json.dumps(manifest, indent=2)
    with open(args.manifest, "w") as f:
        f.write(
            "// GENERATED by scripts/hero/build_hero_assets.py - do not edit by hand.\n"
            "// `top` = first visible row of the layer as a 0..1 fraction of its height (measured from alpha).\n"
            f"export const HERO_ASSETS = {body} as const;\n\n"
            "export type HeroSetName = keyof typeof HERO_ASSETS;\n"
            "export type HeroLayerName = 'background' | 'mountain' | 'cloud';\n"
        )
    print("manifest ->", args.manifest)


if __name__ == "__main__":
    sys.exit(main())
