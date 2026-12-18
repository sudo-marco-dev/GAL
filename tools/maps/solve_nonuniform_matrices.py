#!/usr/bin/env python3
"""
Fits exact non-uniform 2D affine transforms (sx, sy, angle, tx, ty) mapping CODM world (x, z)
coordinates onto normalized 2000x2000 tactical PNGs (Gamecoach) and in-game PNGs (CoD Wiki),
using bidirectional floor-corridor coverage on real .bin telemetry + objective anchors.
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
MAPS_DIR = ROOT / "apps/web/public/maps"


def analyze_image(png_path: Path, style: str, grid_size: int = 250) -> dict:
    im = Image.open(png_path).convert("RGB").resize((grid_size, grid_size), Image.Resampling.BILINEAR)
    raw = list(im.getdata())
    fg_lums: list[float] = []
    fg_flags = [False] * (grid_size * grid_size)
    lums = [0.0] * (grid_size * grid_size)

    min_x, min_y, max_x, max_y = grid_size, grid_size, -1, -1
    for idx, (r, g, b) in enumerate(raw):
        lum = (r + g + b) / 3.0
        lums[idx] = lum
        if not (abs(r - 11) <= 9 and abs(g - 13) <= 9 and abs(b - 17) <= 9):
            fg_flags[idx] = True
            fg_lums.append(lum)
            y, x = divmod(idx, grid_size)
            if x < min_x: min_x = x
            if x > max_x: max_x = x
            if y < min_y: min_y = y
            if y > max_y: max_y = y

    fg_sorted = sorted(fg_lums)
    n = len(fg_sorted)
    if style == "tactical":
        roof_thresh = max(84.0, fg_sorted[int(0.68 * (n - 1))])
        wall_thresh = max(165.0, roof_thresh + 45.0)
    else:
        # In-game minimaps have dark background + bright playable snow/roads OR dark roads
        med = fg_sorted[int(0.55 * (n - 1))]
        roof_thresh = max(88.0, min(160.0, med + 24.0))
        wall_thresh = max(185.0, roof_thresh + 48.0)

    # field: +1.0 = floor, -1.3 = roof/block, -2.5 = crisp wall, -4.0 = outer stage void
    field = [-4.0] * (grid_size * grid_size)
    # Also compute coarse 25x25 walkable floor macro-cells for bidirectional coverage check!
    macro_n = 25
    macro_floor = [0] * (macro_n * macro_n)
    floor_cells: list[tuple[int, int]] = []

    for idx in range(grid_size * grid_size):
        if not fg_flags[idx]:
            continue
        lum = lums[idx]
        if lum >= wall_thresh:
            field[idx] = -2.5
        elif lum >= roof_thresh:
            field[idx] = -1.3
        else:
            field[idx] = 1.0
            y, x = divmod(idx, grid_size)
            floor_cells.append((x, y))
            mx = min(macro_n - 1, (x * macro_n) // grid_size)
            my = min(macro_n - 1, (y * macro_n) // grid_size)
            macro_floor[my * macro_n + mx] += 1

    # Macro-cells with significant walkable floor (>= 8 cells)
    active_macros = [i for i, cnt in enumerate(macro_floor) if cnt >= 8]

    return {
        "G": grid_size,
        "scale": grid_size / 2000.0,
        "field": field,
        "bbox": (min_x, min_y, max_x, max_y),
        "macroN": macro_n,
        "activeMacros": set(active_macros),
    }


def params_to_matrix(cx: float, cz: float, sx: float, sy: float, angle: float, tx: float, ty: float) -> list[float]:
    ca, sa = math.cos(angle), math.sin(angle)
    a = sx * ca
    b = -sx * sa
    c = sy * sa
    d = sy * ca
    m_tx = tx - (a * cx + b * cz)
    m_ty = ty - (c * cx + d * cz)
    return [a, b, m_tx, c, d, m_ty]


def pct(vals: list[float], p: float) -> float:
    s = sorted(vals)
    return s[min(len(s) - 1, max(0, int(p * (len(s) - 1))))]


def eval_fit(
    img_info: dict,
    xs: list[float],
    zs: list[float],
    oxs: list[float],
    ozs: list[float],
    m: list[float],
) -> tuple[float, float, float, float]:
    G = img_info["G"]
    gs = img_info["scale"]
    field = img_info["field"]
    macro_n = img_info["macroN"]
    active_macros = img_info["activeMacros"]

    a, b, tx, c, d, ty = m
    n = len(xs)
    total = 0.0
    floor_cnt = 0
    inside_cnt = 0
    hit_macros = set()
    G1 = G - 1

    for i in range(n):
        wx, wz = xs[i], zs[i]
        px = int(round((a * wx + b * wz + tx) * gs))
        py = int(round((c * wx + d * wz + ty) * gs))
        if px < 1 or px >= G1 or py < 1 or py >= G1:
            total += -4.5
        else:
            v = field[py * G + px]
            total += v
            if v > 0.0:
                floor_cnt += 1
            if v > -2.8:
                inside_cnt += 1
                mx = min(macro_n - 1, (px * macro_n) // G)
                my = min(macro_n - 1, (py * macro_n) // G)
                m_idx = my * macro_n + mx
                if m_idx in active_macros:
                    hit_macros.add(m_idx)
                    # Count immediate 1-neighbor smoothing so thin edges don't drop
                    for ddx in (-1, 0, 1):
                        nmx = mx + ddx
                        if 0 <= nmx < macro_n:
                            ni = my * macro_n + nmx
                            if ni in active_macros: hit_macros.add(ni)

    cov_rate = len(hit_macros) / max(1, len(active_macros))
    obj_bonus = 0.0
    if oxs:
        osum = 0.0
        for j in range(len(oxs)):
            opx = max(0, min(G1, int(round((a * oxs[j] + b * ozs[j] + tx) * gs))))
            opy = max(0, min(G1, int(round((c * oxs[j] + d * ozs[j] + ty) * gs))))
            osum += field[opy * G + opx]
        obj_bonus = (osum / len(oxs)) * 0.25

    # Strongly reward covering the whole map silhouette while keeping trajectories on walkable floor!
    score = (total / n) + 1.35 * cov_rate + obj_bonus
    return score, floor_cnt / n, inside_cnt / n, cov_rate


def fit_map_image(
    png_path: Path,
    style: str,
    pts: list[list[float]],
    obj_pts: list[list[float]],
    slug: str = "",
) -> dict:
    img_info = analyze_image(png_path, style, grid_size=250)
    gs = img_info["scale"]
    x0, y0, x1, y1 = [v / gs for v in img_info["bbox"]]
    bw = max(100.0, x1 - x0)
    bh = max(100.0, y1 - y0)
    bcx = (x0 + x1) / 2.0
    bcy = (y0 + y1) / 2.0

    stride = max(1, len(pts) // 1600)
    xs_sub = [p[0] for p in pts[::stride]]
    zs_sub = [p[2] for p in pts[::stride]]
    xs_all = [p[0] for p in pts]
    zs_all = [p[2] for p in pts]
    oxs = [p[0] for p in obj_pts]
    ozs = [p[1] for p in obj_pts]

    cx = (pct(xs_all, 0.005) + pct(xs_all, 0.995)) / 2.0
    cz = (pct(zs_all, 0.005) + pct(zs_all, 0.995)) / 2.0
    w_span_x = max(12.0, pct(xs_all, 0.997) - pct(xs_all, 0.003))
    w_span_z = max(12.0, pct(zs_all, 0.997) - pct(zs_all, 0.003))

    # Ground-truth Gamecoach orientation priors for multi-start (a,b,tx,c,d,ty basis signs & swap)
    # Takeoff known verified matrix sign: px = +b*z + tx, py = +c*x + ty (ang=-90, sgn=(+1,+1) or ang=+90, sgn=(-1,-1)?)
    # Wait: params_to_matrix(ca, sa): a=sx*ca, b=-sx*sa, c=sy*sa, d=sy*ca.
    # For ang=-pi/2 (ca=0, sa=-1): a=0, b=+sx, c=-sy, d=0 -> with sx>0, sy<0: b=+sx>0, c=+abs(sy)>0!
    best_candidates = []
    max_tilt_rad = 0.26 if slug == "crossroads-strike" else 0.05
    ang_list = (0.0, math.pi / 2, math.pi, -math.pi / 2)
    # Seed explicit Takeoff prior (-pi/2, +sx, -sy -> px=+z, py=+x) with strong bonus on tactical
    seed_overrides = {
        "takeoff": (-math.pi / 2, 1.0, -1.0),
        "summit": (-math.pi / 2, 1.0, -1.0),
        "combine": (-math.pi / 2, 1.0, -1.0),
        "hacienda": (-math.pi / 2, 1.0, 1.0),
        "tunisia": (0.0, 1.0, -1.0),
    }

    for ang in ang_list:
        rot_swaps = abs(math.sin(ang)) > 0.7
        eff_w = w_span_z if rot_swaps else w_span_x
        eff_h = w_span_x if rot_swaps else w_span_z
        raw_sx = (bw * 0.94) / eff_w
        raw_sy = (bh * 0.94) / eff_h
        iso_s = (raw_sx + raw_sy) * 0.5
        sx_base = max(iso_s * 0.92, min(iso_s * 1.09, raw_sx))
        sy_base = max(iso_s * 0.92, min(iso_s * 1.09, raw_sy))

        for sgn_x, sgn_y in ((1.0, -1.0), (-1.0, 1.0), (1.0, 1.0), (-1.0, -1.0)):
            det_pen = 0.0 if (sgn_x * sgn_y < 0) else 0.04
            ov = seed_overrides.get(slug) if style == "tactical" else None
            # For pinned tactical maps, restrict search to proven orientation sign so symmetrical maps never flip
            if ov is not None and (abs(ang - ov[0]) > 0.1 or sgn_x != ov[1] or sgn_y != ov[2]):
                continue
            for mul in (0.92, 0.98, 1.04, 1.10):
                sx0 = sgn_x * sx_base * mul
                sy0 = sgn_y * sy_base * mul
                m = params_to_matrix(cx, cz, sx0, sy0, ang, bcx, bcy)
                sc, fl, ins, cov = eval_fit(img_info, xs_sub, zs_sub, oxs, ozs, m)
                best_candidates.append((sc - det_pen, ang, [sx0, sy0, ang, bcx, bcy]))

    best_candidates.sort(key=lambda t: t[0], reverse=True)
    best_final = None

    for _seed_sc, base_ang, init_p in best_candidates[:3]:
        sx, sy, ang, tx, ty = init_p
        best_sc = eval_fit(img_info, xs_sub, zs_sub, oxs, ozs, params_to_matrix(cx, cz, sx, sy, ang, tx, ty))[0]
        steps = [
            (abs(sx) * 0.06, abs(sy) * 0.06, 0.06 if slug == "crossroads-strike" else 0.02, 36.0, 36.0),
            (abs(sx) * 0.03, abs(sy) * 0.03, 0.025 if slug == "crossroads-strike" else 0.01, 16.0, 16.0),
            (abs(sx) * 0.015, abs(sy) * 0.015, 0.008, 7.0, 7.0),
            (abs(sx) * 0.006, abs(sy) * 0.006, 0.002, 2.5, 2.5),
        ]
        for dsx, dsy, dang, dtx, dty in steps:
            improved = True
            iters = 0
            while improved and iters < 6:
                improved = False
                iters += 1
                for dim_idx, delta in enumerate((dsx, dsy, dang, dtx, dty)):
                    for sign in (-1.0, 1.0):
                        cand = [sx, sy, ang, tx, ty]
                        cand[dim_idx] += sign * delta
                        if abs(cand[2] - base_ang) > max_tilt_rad:
                            continue
                        ratio = abs(cand[0]) / max(1e-6, abs(cand[1]))
                        if ratio < 0.90 or ratio > 1.11:
                            continue
                        m = params_to_matrix(cx, cz, *cand)
                        sc, _, _, _ = eval_fit(img_info, xs_sub, zs_sub, oxs, ozs, m)
                        det_pen = 0.0 if (cand[0] * cand[1] < 0) else 0.04
                        if sc - det_pen > best_sc + 1e-5:
                            best_sc = sc - det_pen
                            sx, sy, ang, tx, ty = cand
                            improved = True
        if best_final is None or best_sc > best_final[0]:
            best_final = (best_sc, [sx, sy, ang, tx, ty])

    sx, sy, ang, tx, ty = best_final[1]
    final_m = params_to_matrix(cx, cz, sx, sy, ang, tx, ty)
    fin_sc, fin_fl, fin_ins, fin_cov = eval_fit(img_info, xs_all, zs_all, oxs, ozs, final_m)
    return {
        "matrix": [round(float(v), 6) for v in final_m],
        "sx": round(float(abs(sx)), 4),
        "sy": round(float(abs(sy)), 4),
        "angleDeg": round(float(math.degrees(ang)), 3),
        "floorRate": round(fin_fl, 4),
        "insideRate": round(fin_ins, 4),
        "covRate": round(fin_cov, 4),
        "score": round(fin_sc, 4),
    }


def render_verify_overlay(
    png_path: Path,
    out_path: Path,
    matrix: list[float],
    pts: list[list[float]],
    kills: list[list[float]],
    hills: dict,
    plants: list,
    ctrl_caps: dict,
    title: str,
) -> None:
    im = Image.open(png_path).convert("RGB").resize((800, 800), Image.Resampling.BILINEAR)
    draw = ImageDraw.Draw(im, "RGBA")
    s = 800.0 / 2000.0
    a, b, tx, c, d, ty = matrix

    def to_px(wx: float, wz: float) -> tuple[float, float]:
        return ((a * wx + b * wz + tx) * s, (c * wx + d * wz + ty) * s)

    stride = max(1, len(pts) // 2500)
    for x, _y, z in pts[::stride]:
        px, py = to_px(x, z)
        draw.ellipse((px - 1.5, py - 1.5, px + 1.5, py + 1.5), fill=(20, 210, 180, 115))

    for kx, kz in kills[:400]:
        px, py = to_px(kx, kz)
        draw.ellipse((px - 2, py - 2, px + 2, py + 2), fill=(244, 63, 94, 150))

    for label, coords in hills.items():
        if not coords: continue
        mx = sum(p[0] for p in coords) / len(coords)
        mz = sum(p[1] for p in coords) / len(coords)
        px, py = to_px(mx, mz)
        r = max(10.0, 5.5 * math.hypot(a, c) * s)
        draw.ellipse((px - r, py - r, px + r, py + r), outline=(250, 204, 21, 240), width=2)
        draw.text((px - 6, py - 6), label, fill=(254, 240, 138, 255))

    for _site, x, z in plants:
        px, py = to_px(x, z)
        draw.rectangle((px - 5, py - 5, px + 5, py + 5), fill=(239, 68, 68, 220), outline=(255, 255, 255, 255))

    for zone, cap_pts in ctrl_caps.items():
        if not cap_pts: continue
        best_c, best_n = None, -1
        for p in cap_pts[::max(1, len(cap_pts)//100)]:
            n = sum(1 for q in cap_pts if math.hypot(p[0]-q[0], p[1]-q[1]) <= 6.0)
            if n > best_n:
                best_n = n
                best_c = p
        near = [q for q in cap_pts if math.hypot(best_c[0]-q[0], best_c[1]-q[1]) <= 6.0]
        mx = sum(q[0] for q in near) / len(near)
        mz = sum(q[1] for q in near) / len(near)
        px, py = to_px(mx, mz)
        draw.ellipse((px - 14, py - 14, px + 14, py + 14), outline=(56, 189, 248, 255), width=3)
        draw.text((px - 4, py - 6), zone, fill=(186, 230, 253, 255))

    draw.text((14, 14), title, fill=(255, 255, 255, 240))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    im.save(out_path)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clouds", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--verify-dir", required=True)
    args = ap.parse_args()

    clouds = json.loads(Path(args.clouds).read_text(encoding="utf8"))
    results = {}

    for slug, info in sorted(clouds.items()):
        pts = [p for p in info["pts"] if abs(p[0]) > 0.05 or abs(p[2]) > 0.05]
        kills = info.get("kills", [])
        obj_list = []
        for coords in info.get("hills", {}).values():
            if coords:
                obj_list.append([sum(p[0] for p in coords) / len(coords), sum(p[1] for p in coords) / len(coords)])
        for _, x, z in info.get("plants", []):
            obj_list.append([x, z])

        results[slug] = {"mapIds": info["mapIds"]}

        for style, rel_dir in (("tactical", MAPS_DIR / "tactical"), ("ingame", MAPS_DIR / "ingame")):
            png_path = rel_dir / f"{slug}.png"
            if not png_path.exists():
                continue
            fit = fit_map_image(png_path, style, pts, obj_list, slug=slug)
            results[slug][style] = fit
            print(
                f"{slug:18s} [{style:8s}] flr={fit['floorRate']*100:5.1f}% cov={fit['covRate']*100:5.1f}% ins={fit['insideRate']*100:5.1f}% "
                f"s=({fit['sx']:.2f},{fit['sy']:.2f}) ang={fit['angleDeg']:6.1f}deg matrix={fit['matrix']}"
            )
            if style == "tactical":
                render_verify_overlay(
                    png_path,
                    Path(args.verify_dir) / f"{slug}_tactical.png",
                    fit["matrix"],
                    pts,
                    kills,
                    info.get("hills", {}),
                    info.get("plants", []),
                    info.get("ctrlCaps", {}),
                    f"{slug.upper()} | flr={fit['floorRate']*100:.1f}% cov={fit['covRate']*100:.1f}% s=({fit['sx']:.2f},{fit['sy']:.2f})",
                )

    Path(args.out).write_text(json.dumps(results, indent=2), encoding="utf8")
    print(f"\nSaved calibrated matrices to {args.out}")


if __name__ == "__main__":
    main()
