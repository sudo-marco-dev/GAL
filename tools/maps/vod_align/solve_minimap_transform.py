#!/usr/bin/env python3
"""Solve exact affine transform world (x, z) -> minimap (u, v) using RANSAC
on player dots + objectives extracted from CODM Replay Viewer minimap crops.

Pure Python + Pillow (no numpy/cv2 required).
"""
from __future__ import annotations

import argparse
import json
import math
import random
from pathlib import Path
from typing import Any

from PIL import Image


def rgb_to_hsv(r: int, g: int, b: int) -> tuple[float, float, float]:
    rf, gf, bf = r / 255.0, g / 255.0, b / 255.0
    mx = max(rf, gf, bf)
    mn = min(rf, gf, bf)
    d = mx - mn
    if d == 0:
        h = 0.0
    elif mx == rf:
        h = ((gf - bf) / d) % 6.0
    elif mx == gf:
        h = (bf - rf) / d + 2.0
    else:
        h = (rf - gf) / d + 4.0
    h *= 60.0
    s = 0.0 if mx == 0 else d / mx
    return h, s, mx


def connected_components(mask: list[bool], w: int, h: int, min_px: int = 18, max_px: int = 900) -> list[dict[str, float]]:
    visited = bytearray(w * h)
    comps: list[dict[str, float]] = []
    for idx in range(w * h):
        if not mask[idx] or visited[idx]:
            continue
        stack = [idx]
        visited[idx] = 1
        sx = 0
        sy = 0
        cnt = 0
        minx = w
        maxx = 0
        miny = h
        maxy = 0
        while stack:
            cur = stack.pop()
            x = cur % w
            y = cur // w
            sx += x
            sy += y
            cnt += 1
            if x < minx:
                minx = x
            if x > maxx:
                maxx = x
            if y < miny:
                miny = y
            if y > maxy:
                maxy = y
            if x > 0 and mask[cur - 1] and not visited[cur - 1]:
                visited[cur - 1] = 1
                stack.append(cur - 1)
            if x + 1 < w and mask[cur + 1] and not visited[cur + 1]:
                visited[cur + 1] = 1
                stack.append(cur + 1)
            if y > 0 and mask[cur - w] and not visited[cur - w]:
                visited[cur - w] = 1
                stack.append(cur - w)
            if y + 1 < h and mask[cur + w] and not visited[cur + w]:
                visited[cur + w] = 1
                stack.append(cur + w)
        if min_px <= cnt <= max_px:
            bw = maxx - minx + 1
            bh = maxy - miny + 1
            aspect = max(bw, bh) / max(1, min(bw, bh))
            if aspect <= 2.4:
                comps.append({"u": sx / cnt, "v": sy / cnt, "area": cnt, "bw": bw, "bh": bh})
    return comps


def detect_dots(
    frame_path: str,
    median_path: str | None,
    bbox: tuple[int, int, int, int] | None = None,
) -> dict[str, list[dict[str, float]]]:
    im = Image.open(frame_path).convert("RGB")
    w, h = im.size
    px = im.tobytes()
    mpx = Image.open(median_path).convert("RGB").tobytes() if median_path else None

    bx0, by0, bx1, by1 = bbox if bbox is not None else (0, 0, w, h)
    blue_mask = [False] * (w * h)
    yellow_mask = [False] * (w * h)

    for y in range(max(0, by0), min(h, by1)):
        row = y * w
        for x in range(max(0, bx0), min(w, bx1)):
            i = row + x
            o = i * 3
            r, g, b = px[o], px[o + 1], px[o + 2]
            if mpx is not None:
                diff = abs(r - mpx[o]) + abs(g - mpx[o + 1]) + abs(b - mpx[o + 2])
                if diff < 50:
                    continue
            hv, sv, vv = rgb_to_hsv(r, g, b)
            # CODM Replay Viewer team colors:
            # Blue/Cyan: hue ~180..238, saturated & bright
            if 180 <= hv <= 238 and sv >= 0.40 and vv >= 0.40:
                blue_mask[i] = True
            # Yellow/Gold/Amber: hue ~30..65, saturated & bright
            elif 30 <= hv <= 65 and sv >= 0.45 and vv >= 0.45:
                yellow_mask[i] = True

    return {
        "blue": connected_components(blue_mask, w, h, min_px=25, max_px=1400),
        "yellow": connected_components(yellow_mask, w, h, min_px=25, max_px=1400),
    }


def solve_affine_3x3(A: list[list[float]], b: list[float]) -> list[float] | None:
    # Gaussian elimination with partial pivoting
    n = len(b)
    mat = [row[:] + [b[i]] for i, row in enumerate(A)]
    for col in range(n):
        piv = max(range(col, n), key=lambda r: abs(mat[r][col]))
        if abs(mat[piv][col]) < 1e-10:
            return None
        mat[col], mat[piv] = mat[piv], mat[col]
        div = mat[col][col]
        for j in range(col, n + 1):
            mat[col][j] /= div
        for r in range(n):
            if r == col:
                continue
            f = mat[r][col]
            for j in range(col, n + 1):
                mat[r][j] -= f * mat[col][j]
    return [mat[i][n] for i in range(n)]


def fit_affine_ls(pairs: list[tuple[float, float, float, float]]) -> list[float] | None:
    """Fit [a, b, tx, c, d, ty] mapping (x, z) -> (u, v) via normal equations."""
    if len(pairs) < 3:
        return None
    sxx = sxz = szz = sx = sz = 0.0
    sux = suz = su = svx = svz = sv = 0.0
    n = float(len(pairs))
    for x, z, u, v in pairs:
        sxx += x * x
        sxz += x * z
        szz += z * z
        sx += x
        sz += z
        sux += u * x
        suz += u * z
        su += u
        svx += v * x
        svz += v * z
        sv += v
    A = [[sxx, sxz, sx], [sxz, szz, sz], [sx, sz, n]]
    ux = solve_affine_3x3(A, [sux, suz, su])
    vx = solve_affine_3x3(A, [svx, svz, sv])
    if ux is None or vx is None:
        return None
    return [ux[0], ux[1], ux[2], vx[0], vx[1], vx[2]]


def apply_affine(M: list[float], x: float, z: float) -> tuple[float, float]:
    return M[0] * x + M[1] * z + M[2], M[3] * x + M[4] * z + M[5]


def fit_axis_aligned_init(
    world_pts: list[tuple[float, float, int]],
    img_pts: list[tuple[float, float, int]],
) -> list[list[float]]:
    """Generate 8 candidate similarity/affine initializers from bounding-box matching
    across 0/90/180/270 rotations + X flip using team centroids & spreads."""
    candidates: list[list[float]] = []
    # Group by team
    w0 = [(x, z) for x, z, t in world_pts if t == 0]
    w1 = [(x, z) for x, z, t in world_pts if t == 1]
    i0 = [(u, v) for u, v, t in img_pts if t == 0]
    i1 = [(u, v) for u, v, t in img_pts if t == 1]
    if not w0 or not w1 or not i0 or not i1:
        return candidates

    cw = (
        sum(p[0] for p in world_pts) / len(world_pts),
        sum(p[1] for p in world_pts) / len(world_pts),
    )
    ci = (
        sum(p[0] for p in img_pts) / len(img_pts),
        sum(p[1] for p in img_pts) / len(img_pts),
    )
    # Team separation vector
    dw = (
        sum(p[0] for p in w1) / len(w1) - sum(p[0] for p in w0) / len(w0),
        sum(p[1] for p in w1) / len(w1) - sum(p[1] for p in w0) / len(w0),
    )
    di = (
        sum(p[0] for p in i1) / len(i1) - sum(p[0] for p in i0) / len(i0),
        sum(p[1] for p in i1) / len(i1) - sum(p[1] for p in i0) / len(i0),
    )
    lw = math.hypot(dw[0], dw[1])
    li = math.hypot(di[0], di[1])
    if lw < 1e-3 or li < 1e-3:
        return candidates
    base_scale = li / lw
    ang_w = math.atan2(dw[1], dw[0])
    ang_i = math.atan2(di[1], di[0])

    # Two possible handedness (non-mirrored and mirrored around team vector)
    for mirror in (False, True):
        theta = ang_i - ang_w
        c = math.cos(theta) * base_scale
        s = math.sin(theta) * base_scale
        if not mirror:
            a, b, cc, d = c, -s, s, c
        else:
            # Reflect across rotated x-axis then align
            a, b, cc, d = c, s, s, -c
        tx = ci[0] - (a * cw[0] + b * cw[1])
        ty = ci[1] - (cc * cw[0] + d * cw[1])
        candidates.append([a, b, tx, cc, d, ty])
    return candidates


def fit_similarity_ls(pairs: list[tuple[float, float, float, float]], mirror: bool = False) -> list[float] | None:
    """Fit exact 4-DOF similarity transform [a, b, tx, c, d, ty] (zero shear!).
    If mirror=False: u = s*(cos*x - sin*z) + tx, v = s*(sin*x + cos*z) + ty
    If mirror=True:  u = s*(cos*x + sin*z) + tx, v = s*(sin*x - cos*z) + ty
    """
    n = len(pairs)
    if n < 2:
        return None
    cx = sum(p[0] for p in pairs) / n
    cz = sum(p[1] for p in pairs) / n
    cu = sum(p[2] for p in pairs) / n
    cv = sum(p[3] for p in pairs) / n

    num_c = 0.0
    num_s = 0.0
    den = 0.0
    for x, z, u, v in pairs:
        dx = x - cx
        dz = (cz - z) if mirror else (z - cz)
        du = u - cu
        dv = v - cv
        num_c += dx * du + dz * dv
        num_s += dx * dv - dz * du
        den += dx * dx + dz * dz
    if den < 1e-8:
        return None
    a = num_c / den
    s = num_s / den
    if mirror:
        # [a,  s, tx; s, -a, ty]
        b, c, d = s, s, -a
    else:
        # [a, -s, tx; s,  a, ty]
        b, c, d = -s, s, a
    tx = cu - (a * cx + b * cz)
    ty = cv - (c * cx + d * cz)
    return [a, b, tx, c, d, ty]


def icp_refine(
    init_M: list[float],
    frames_data: list[dict[str, Any]],
    max_dist_px: float = 40.0,
    iters: int = 12,
    mirror: bool = False,
) -> tuple[list[float], dict[str, Any]]:
    M = init_M[:]
    matched_pairs: list[tuple[float, float, float, float]] = []
    for it in range(iters):
        thresh = max(14.0, max_dist_px * (0.76 ** it))
        matched_pairs = []
        for fd in frames_data:
            for team in (0, 1):
                w_pts = fd["world"][team]
                i_pts = fd["dots"][team]
                if not w_pts or not i_pts:
                    continue
                dists = []
                for wi, (wx, wz, _ign) in enumerate(w_pts):
                    pu, pv = apply_affine(M, wx, wz)
                    for ii, dot in enumerate(i_pts):
                        dist = math.hypot(pu - dot["u"], pv - dot["v"])
                        if dist <= thresh:
                            dists.append((dist, wi, ii))
                dists.sort()
                used_w = set()
                used_i = set()
                for dist, wi, ii in dists:
                    if wi in used_w or ii in used_i:
                        continue
                    used_w.add(wi)
                    used_i.add(ii)
                    wx, wz, _ = w_pts[wi]
                    dot = i_pts[ii]
                    matched_pairs.append((wx, wz, dot["u"], dot["v"]))
        if len(matched_pairs) < 4:
            break
        new_M = fit_similarity_ls(matched_pairs, mirror=mirror)
        if new_M is None:
            break
        M = new_M

    errs = [math.hypot(apply_affine(M, x, z)[0] - u, apply_affine(M, x, z)[1] - v) for x, z, u, v in matched_pairs]
    det = abs(M[0] * M[4] - M[1] * M[3])
    px_per_m = math.sqrt(det) if det > 1e-8 else 1.0
    rms_px = math.sqrt(sum(e * e for e in errs) / len(errs)) if errs else 999.0
    med_px = sorted(errs)[len(errs) // 2] if errs else 999.0
    return M, {
        "inliers": len(matched_pairs),
        "rms_px": round(rms_px, 2),
        "median_px": round(med_px, 2),
        "max_px": round(max(errs), 2) if errs else 999.0,
        "px_per_m": round(px_per_m, 3),
        "rms_m": round(rms_px / px_per_m, 2),
        "median_m": round(med_px / px_per_m, 2),
        "determinant_sign": 1 if (M[0] * M[4] - M[1] * M[3]) >= 0 else -1,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--manifest", required=True, help="manifest_<slug>.json from fetch_vod_frames.py")
    ap.add_argument("--samples", required=True, help="Synchronized world samples JSON from match_and_sync.mjs")
    ap.add_argument("--out", required=True, help="Output JSON path for solved world->minimap transform")
    ap.add_argument("--bbox", default=None, help="Optional playable minimap bbox x0,y0,x1,y1 in crop coords")
    ap.add_argument("--team0-color", choices=["blue", "yellow"], default=None, help="Optional known Team 0 dot color")
    args = ap.parse_args()

    manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    samples = json.loads(Path(args.samples).read_text(encoding="utf-8"))
    median_png = manifest.get("median_minimap_png")
    bbox = tuple(int(v) for v in args.bbox.split(",")) if args.bbox else None

    # Build dot detections per frame
    frames_by_t = {round(f["actual_s"], 2): f for f in manifest["frames"]}
    frames_data = []
    for s in samples["frames"]:
        f = frames_by_t.get(round(s["actual_s"], 2))
        if not f:
            continue
        dots = detect_dots(f["minimap_png"], median_png, bbox=bbox)
        print(
            f"  frame t={s['actual_s']:6.2f}s (crep={s['crep_ms']:7.0f}ms) | "
            f"detected blue={len(dots['blue'])}, yellow={len(dots['yellow'])}"
        )
        frames_data.append(
            {
                "actual_s": s["actual_s"],
                "crep_ms": s["crep_ms"],
                "minimap_png": f["minimap_png"],
                "dots_raw": dots,
                "world": {
                    0: [(p["x"], p["z"], p["ign"]) for p in s["players"] if p["team"] == 0],
                    1: [(p["x"], p["z"], p["ign"]) for p in s["players"] if p["team"] == 1],
                },
            }
        )

    best_result: dict[str, Any] | None = None
    polarities = (args.team0_color,) if args.team0_color else ("blue", "yellow")
    for t0_color in polarities:
        t1_color = "yellow" if t0_color == "blue" else "blue"
        oriented_frames = []
        for fd in frames_data:
            oriented_frames.append(
                {
                    **fd,
                    "dots": {
                        0: fd["dots_raw"][t0_color],
                        1: fd["dots_raw"][t1_color],
                    },
                }
            )
        # Seed from frames with good team separation
        seed_candidates = []
        for fd in oriented_frames:
            wp = [(x, z, 0) for x, z, _ in fd["world"][0]] + [(x, z, 1) for x, z, _ in fd["world"][1]]
            ip = [(d["u"], d["v"], 0) for d in fd["dots"][0]] + [(d["u"], d["v"], 1) for d in fd["dots"][1]]
            seed_candidates.extend(fit_axis_aligned_init(wp, ip))

        # Evaluate each seed via similarity ICP across ALL frames
        for init_M in seed_candidates:
            det_sign = (init_M[0] * init_M[4] - init_M[1] * init_M[3]) < 0
            M, stats = icp_refine(init_M, oriented_frames, max_dist_px=48.0, iters=12, mirror=det_sign)
            score = stats["inliers"] - 0.5 * stats["rms_px"]
            if best_result is None or score > best_result["score"]:
                best_result = {
                    "score": score,
                    "team0_color": t0_color,
                    "team1_color": t1_color,
                    "matrix": [round(v, 6) for v in M],
                    "stats": stats,
                }

    if best_result is None:
        raise RuntimeError("Failed to find valid transform!")

    out_data = {
        "slug": manifest["slug"],
        "crop": manifest["crop"],
        "median_minimap_png": median_png,
        "team0_color": best_result["team0_color"],
        "team1_color": best_result["team1_color"],
        "world_to_minimap": best_result["matrix"],
        "stats": best_result["stats"],
    }
    Path(args.out).write_text(json.dumps(out_data, indent=2), encoding="utf-8")
    print(f"\nSOLVED {manifest['slug']}:")
    print(f"  team0={out_data['team0_color']} team1={out_data['team1_color']}")
    print(f"  matrix={out_data['world_to_minimap']}")
    print(f"  stats={out_data['stats']}")


if __name__ == "__main__":
    main()
