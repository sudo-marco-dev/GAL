#!/usr/bin/env python3
"""Register a clean median minimap PNG onto a tactical map PNG (2000x2000)
by testing all 4 orthogonal rotations (0/90/180/270) + flips with coarse-to-fine
edge/silhouette correlation.

Also emits a 4-point landmark fallback manifest so Point Studio can refine
non-linear artistic map skews with smoothWarp in seconds.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

from PIL import Image, ImageFilter


def load_edge_grid(path: str, size: int = 128) -> list[float]:
    im = Image.open(path).convert("L").resize((size, size), Image.Resampling.BILINEAR)
    # Use FIND_EDGES then slight blur for forgiving Chamfer-like correlation
    edge = im.filter(ImageFilter.FIND_EDGES).filter(ImageFilter.GaussianBlur(radius=1.0))
    raw = edge.tobytes()
    mean = sum(raw) / len(raw)
    centered = [v - mean for v in raw]
    norm = math.sqrt(sum(v * v for v in centered)) or 1.0
    return [v / norm for v in centered]


def ncc_score(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def transform_image(im: Image.Image, rot_deg: int, flip_x: bool) -> Image.Image:
    out = im.rotate(-rot_deg, expand=True) if rot_deg else im.copy()
    if flip_x:
        out = out.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
    return out


def compute_content_bbox(path: str, threshold: int = 35) -> tuple[int, int, int, int]:
    im = Image.open(path).convert("L")
    w, h = im.size
    px = im.tobytes()
    minx, miny, maxx, maxy = w, h, 0, 0
    for y in range(h):
        row = y * w
        for x in range(w):
            if px[row + x] > threshold:
                if x < minx:
                    minx = x
                if x > maxx:
                    maxx = x
                if y < miny:
                    miny = y
                if y > maxy:
                    maxy = y
    if maxx <= minx or maxy <= miny:
        return (0, 0, w, h)
    return (minx, miny, maxx + 1, maxy + 1)


def compose_affine(B: list[float], A: list[float]) -> list[float]:
    """Compose B(A(x, z)) where each is [a, b, tx, c, d, ty]."""
    return [
        B[0] * A[0] + B[1] * A[3],
        B[0] * A[1] + B[1] * A[4],
        B[0] * A[2] + B[1] * A[5] + B[2],
        B[3] * A[0] + B[4] * A[3],
        B[3] * A[1] + B[4] * A[4],
        B[3] * A[2] + B[4] * A[5] + B[5],
    ]


def build_bbox_affine(
    src_bbox: tuple[int, int, int, int],
    dst_bbox: tuple[int, int, int, int],
    rot_deg: int,
    flip_x: bool,
) -> list[float]:
    sx0, sy0, sx1, sy1 = src_bbox
    dx0, dy0, dx1, dy1 = dst_bbox
    scx, scy = (sx0 + sx1) * 0.5, (sy0 + sy1) * 0.5
    dcx, dcy = (dx0 + dx1) * 0.5, (dy0 + dy1) * 0.5
    sw, sh = max(1.0, sx1 - sx0), max(1.0, sy1 - sy0)
    dw, dh = max(1.0, dx1 - dx0), max(1.0, dy1 - dy0)

    rad = math.radians(rot_deg)
    c = round(math.cos(rad))
    s = round(math.sin(rad))
    # Rotate around center (clockwise for screen coords matching PIL rotate(-rot_deg))
    rsw = abs(c) * sw + abs(s) * sh
    rsh = abs(s) * sw + abs(c) * sh
    scale = min(dw / rsw, dh / rsh)

    # First translate to center, rotate, optional flip_x, scale, translate to dst center
    a = c * scale
    b = -s * scale
    cc = s * scale
    d = c * scale
    if flip_x:
        a = -a
        b = -b
    tx = dcx - (a * scx + b * scy)
    ty = dcy - (cc * scx + d * scy)
    return [a, b, tx, cc, d, ty]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--world-to-minimap", required=True, help="Output JSON from solve_minimap_transform.py")
    ap.add_argument("--tactical-png", required=True, help="Target tactical map PNG (e.g. apps/web/public/maps/tactical/summit.png)")
    ap.add_argument("--out", required=True, help="Output registration JSON")
    ap.add_argument("--minimap-bbox", default=None, help="Optional explicit minimap bbox x0,y0,x1,y1 in crop coords")
    args = ap.parse_args()

    w2m = json.loads(Path(args.world_to_minimap).read_text(encoding="utf-8"))
    minimap_path = w2m["median_minimap_png"]
    mm_im = Image.open(minimap_path).convert("RGB")
    tac_im = Image.open(args.tactical_png).convert("RGB")

    if args.minimap_bbox:
        mm_bbox = tuple(int(v) for v in args.minimap_bbox.split(","))
    else:
        mm_bbox = compute_content_bbox(minimap_path, threshold=42)
    tac_bbox = compute_content_bbox(args.tactical_png, threshold=20)

    mm_crop = mm_im.crop(mm_bbox)
    tac_crop = tac_im.crop(tac_bbox)

    # Compute target edge template
    tac_tmp = Path(args.out).with_suffix(".tac_tmp.png")
    tac_crop.save(tac_tmp)
    tac_edges = load_edge_grid(str(tac_tmp), size=128)
    tac_tmp.unlink()

    best = None
    scores = []
    for rot_deg in (0, 90, 180, 270):
        for flip_x in (False, True):
            cand_im = transform_image(mm_crop, rot_deg, flip_x)
            tmp_p = Path(args.out).with_suffix(".mm_tmp.png")
            cand_im.save(tmp_p)
            cand_edges = load_edge_grid(str(tmp_p), size=128)
            tmp_p.unlink()
            score = ncc_score(cand_edges, tac_edges)
            scores.append({"rot_deg": rot_deg, "flip_x": flip_x, "ncc": round(score, 4)})
            if best is None or score > best["ncc"]:
                best = {"rot_deg": rot_deg, "flip_x": flip_x, "ncc": score}

    assert best is not None
    m2t = build_bbox_affine(mm_bbox, tac_bbox, best["rot_deg"], best["flip_x"])
    w2t = compose_affine(m2t, w2m["world_to_minimap"])

    # 4-point fallback landmarks (corners of minimap bbox mapped to tactical bbox)
    sx0, sy0, sx1, sy1 = mm_bbox
    corners_mm = [(sx0, sy0), (sx1, sy0), (sx1, sy1), (sx0, sy1)]
    landmarks = []
    for u, v in corners_mm:
        px = m2t[0] * u + m2t[1] * v + m2t[2]
        py = m2t[3] * u + m2t[4] * v + m2t[5]
        landmarks.append(
            {
                "minimap": {"u": round(u, 2), "v": round(v, 2)},
                "tactical": {"x": round(px, 2), "y": round(py, 2)},
            }
        )

    out_data = {
        "slug": w2m["slug"],
        "tactical_png": args.tactical_png,
        "tactical_size": list(tac_im.size),
        "minimap_png": minimap_path,
        "minimap_bbox": list(mm_bbox),
        "tactical_bbox": list(tac_bbox),
        "best_orientation": {
            "rot_deg": best["rot_deg"],
            "flip_x": best["flip_x"],
            "ncc": round(best["ncc"], 4),
        },
        "all_scores": sorted(scores, key=lambda x: -x["ncc"]),
        "minimap_to_tactical": [round(v, 6) for v in m2t],
        "world_to_tactical": [round(v, 6) for v in w2t],
        "fallback_landmarks": landmarks,
        "confidence": "high" if best["ncc"] >= 0.25 else "needs_4pt_review",
    }
    Path(args.out).write_text(json.dumps(out_data, indent=2), encoding="utf-8")
    print(f"REGISTERED {w2m['slug']} -> rot={best['rot_deg']} flipX={best['flip_x']} ncc={best['ncc']:.4f} ({out_data['confidence']})")
    print(f"  w2t={out_data['world_to_tactical']}")


if __name__ == "__main__":
    main()
