#!/usr/bin/env python3
"""
Generates Version 1 (v1) clean 1:1 architectural dark tactical floorplans (2000x2000 PNG)
for all 13 maps in the 2026 CODM Competitive Scrim Map Pool:
  - Strictly isotropic 1:1 world scale (sx == sy, zero stretch, zero shear)
  - Zero watermarks (gamecoach.gg scrubbed cleanly)
  - Zero callout text labels and zero pre-baked P1-P5 / A-B point markers
  - Reinforced against real .bin walkable footprints & 2F elevation from observed-geometry.json

Outputs:
  apps/web/public/maps/v1/<slug>.png
  apps/web/public/maps/v1/<slug>.meta.json
  tools/maps/v1-matrices.json
"""
from __future__ import annotations

import json
import math
from collections import deque
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

import solve_nonuniform_matrices as snm
import render_map_blueprints as rmb

ROOT = Path(__file__).resolve().parents[2]
CATALOG_PATH = ROOT / "packages/codm-maps/src/catalog.json"
CLOUDS_PATH = ROOT / "tools/maps/db-clouds.json"
FITTED_PATH = ROOT / "tools/maps/fitted-matrices.json"
OBS_PATH = ROOT / "tools/maps/observed-geometry.json"
TACTICAL_DIR = ROOT / "apps/web/public/maps/tactical"
INGAME_DIR = ROOT / "apps/web/public/maps/ingame"
V1_DIR = ROOT / "apps/web/public/maps/v1"
V1_MATRICES_OUT = ROOT / "tools/maps/v1-matrices.json"

COMPETITIVE_2026 = [
    "arsenal",
    "coastal",
    "combine",
    "crossroads-strike",
    "firing-range",
    "hacienda",
    "meltdown",
    "raid",
    "slums",
    "standoff",
    "summit",
    "takeoff",
    "tunisia",
]

STAGE_BG = (11, 13, 17)
SIZE = 2000
USABLE = 1840.0


def invert_affine_2x3(m: list[float]) -> tuple[float, float, float, float, float, float]:
    """Invert forward matrix [a, b, tx, c, d, ty] mapping X -> U into PIL inverse U -> X."""
    a, b, tx, c, d, ty = m
    det = a * d - b * c
    ia = d / det
    ib = -b / det
    ic = -c / det
    id_ = a / det
    itx = -(ia * tx + ib * ty)
    ity = -(ic * tx + id_ * ty)
    return (ia, ib, itx, ic, id_, ity)


def compose_2x3(m1: list[float] | tuple[float, ...], m2: list[float] | tuple[float, ...]) -> list[float]:
    """Compose 2D affine matrices m1 * m2."""
    a1, b1, tx1, c1, d1, ty1 = m1
    a2, b2, tx2, c2, d2, ty2 = m2
    return [
        a1 * a2 + b1 * c2,
        a1 * b2 + b1 * d2,
        a1 * tx2 + b1 * ty2 + tx1,
        c1 * a2 + d1 * c2,
        c1 * b2 + d1 * d2,
        c1 * tx2 + d1 * ty2 + ty1,
    ]


def expand_bounds_to_include_tactical(slug: str, ref_m: list[float], cloud_bounds: dict) -> dict:
    """Ensures world bounds encompass both .bin telemetry AND the full reference floorplan silhouette."""
    tac_path = TACTICAL_DIR / f"{slug}.png"
    bbox = snm.analyze_image(tac_path, "tactical", 250)["bbox"]
    scale_px = 2000.0 / 250.0
    x0, y0, x1, y1 = [v * scale_px for v in bbox]
    inv = invert_affine_2x3(ref_m)
    ia, ib, itx, ic, id_, ity = inv
    corners_px = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
    wxs = [ia * px + ib * py + itx for px, py in corners_px]
    wzs = [ic * px + id_ * py + ity for px, py in corners_px]
    return {
        "minX": round(min(cloud_bounds["minX"], min(wxs)), 2),
        "maxX": round(max(cloud_bounds["maxX"], max(wxs)), 2),
        "minY": cloud_bounds.get("minY", -2.0),
        "maxY": cloud_bounds.get("maxY", 10.0),
        "minZ": round(min(cloud_bounds["minZ"], min(wzs)), 2),
        "maxZ": round(max(cloud_bounds["maxZ"], max(wzs)), 2),
    }


def snap_orthonormal_basis(ref_m: list[float], bounds: dict) -> tuple[list[float], dict]:
    """
    Derives a clean 90-degree-snapped, isotropic 1:1 world->2000px matrix (zero stretch, zero shear)
    preserving the reference tactical floorplan's natural wide/upright reading orientation.
    Note: Allows small tilt only if Crossroads Strike has a slightly rotated floorplan axis, OR snaps cleanly to 90deg.
    """
    a, b, _tx, c, d, _ty = ref_m
    det = a * d - b * c
    # Preserve handedness (mirror status relative to standard world)
    # Unit direction of +X_world and +Z_world in screen space:
    ang_x = math.atan2(c, a)
    # Snap +X_world direction to nearest 90 degrees (0, 90, 180, -90)
    snapped_step = round(ang_x / (math.pi / 2.0))
    ang_snapped = snapped_step * (math.pi / 2.0)
    ux_x, ux_y = round(math.cos(ang_snapped)), round(math.sin(ang_snapped))
    # +Z_world is +/- 90 deg from +X_world; pick sign matching determinant of ref_m
    # det([ux_x, uz_x; ux_y, uz_y]) = ux_x * uz_y - uz_x * ux_y
    cand_z1 = (-ux_y, ux_x)
    cand_z2 = (ux_y, -ux_x)
    det_cand1 = ux_x * cand_z1[1] - cand_z1[0] * ux_y
    uz_x, uz_y = cand_z1 if (det_cand1 * det > 0) else cand_z2

    # Check bounding extents in screen unit directions; rotate 90deg if vertical > 1.15 * horizontal
    # (Wait: only rotate if map would be needlessly tall skinny in 16:9 viewport? Actually preserve user's familiar
    # Gamecoach orientation because Gamecoach already drew Arsenal/Summit/Hacienda/Takeoff/Combine wide!)
    min_x = bounds["minX"] - 4.0
    max_x = bounds["maxX"] + 4.0
    min_z = bounds["minZ"] - 4.0
    max_z = bounds["maxZ"] + 4.0
    corners = [(min_x, min_z), (max_x, min_z), (max_x, max_z), (min_x, max_z)]
    pxs = [ux_x * x + uz_x * z for x, z in corners]
    pys = [ux_y * x + uz_y * z for x, z in corners]
    w_span = max(pxs) - min(pxs)
    h_span = max(pys) - min(pys)

    # If the snapped orientation happens to make map taller than wide by >15%, check if rotating 90deg makes it horizontal!
    if h_span > w_span * 1.15:
        # Rotate 90deg CCW: (nx, ny) = (y, -x)
        ux_x, ux_y = ux_y, -ux_x
        uz_x, uz_y = uz_y, -uz_x
        pxs = [ux_x * x + uz_x * z for x, z in corners]
        pys = [ux_y * x + uz_y * z for x, z in corners]
        w_span = max(pxs) - min(pxs)
        h_span = max(pys) - min(pys)

    scale = round(USABLE / max(w_span, h_span), 6)
    mid_u = (min(pxs) + max(pxs)) / 2.0
    mid_v = (min(pys) + max(pys)) / 2.0

    m_a = round(ux_x * scale, 6)
    m_b = round(uz_x * scale, 6)
    m_tx = round((SIZE / 2.0) - scale * mid_u, 6)
    m_c = round(ux_y * scale, 6)
    m_d = round(uz_y * scale, 6)
    m_ty = round((SIZE / 2.0) - scale * mid_v, 6)

    padded_bounds = {
        "minX": round(min_x, 2),
        "maxX": round(max_x, 2),
        "minY": round(bounds.get("minY", -2.0), 2),
        "maxY": round(bounds.get("maxY", 10.0), 2),
        "minZ": round(min_z, 2),
        "maxZ": round(max_z, 2),
    }
    return [m_a, m_b, m_tx, m_c, m_d, m_ty], padded_bounds


def scrub_isolated_glyphs(img: Image.Image) -> Image.Image:
    """
    Removes isolated bright/gray glyph strokes ('(G) gamecoach.gg' watermark and baked 'P1'/'P2'/'A'/'B' text)
    using 1000x1000 detection + fast ROI-only median replacement (preserving all structural walls & stairs).
    """
    S = 1000
    small = img.resize((S, S), Image.Resampling.BILINEAR)
    px = list(small.convert("RGB").getdata())
    lum = [0.299 * r + 0.587 * g + 0.114 * b for r, g, b in px]

    med_small = small.convert("L").filter(ImageFilter.MedianFilter(19))
    med = list(med_small.getdata())

    # Include watermark contrast down to diff >= 9 on dark slate/void backgrounds
    cand = [False] * (S * S)
    for i in range(S * S):
        diff = lum[i] - med[i]
        if diff >= 9.0 and 45.0 <= lum[i] <= 215.0 and med[i] <= 86.0:
            cand[i] = True

    visited = [False] * (S * S)
    glyph_boxes: list[tuple[int, int, int, int]] = []
    erase_mask = [0] * (S * S)

    for start_idx in range(S * S):
        if not cand[start_idx] or visited[start_idx]:
            continue
        q = deque([start_idx])
        visited[start_idx] = True
        comp = []
        minx = maxx = start_idx % S
        miny = maxy = start_idx // S
        while q:
            idx = q.popleft()
            comp.append(idx)
            y, x = divmod(idx, S)
            if x < minx: minx = x
            if x > maxx: maxx = x
            if y < miny: miny = y
            if y > maxy: maxy = y
            for nx, ny in (
                (x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1),
                (x + 1, y + 1), (x - 1, y - 1), (x + 1, y - 1), (x - 1, y + 1),
            ):
                if 0 <= nx < S and 0 <= ny < S:
                    ni = ny * S + nx
                    if cand[ni] and not visited[ni]:
                        visited[ni] = True
                        q.append(ni)

        bw = maxx - minx + 1
        bh = maxy - miny + 1
        area = len(comp)
        # Watermark word chunks can touch horizontally (up to ~85px at 1000px res, <= 20px tall);
        # also catch rotated vertical glyphs (bw <= 20, bh <= 85) and small single characters.
        is_text_like = (
            (bw <= 165 and bh <= 26 and 2 <= area <= 1100)
            or (bh <= 165 and bw <= 26 and 2 <= area <= 1100)
        )
        if is_text_like:
            bright_ring = 0
            ring_total = 0
            for ry in range(max(0, miny - 2), min(S, maxy + 3)):
                for rx in range(max(0, minx - 2), min(S, maxx + 3)):
                    if minx <= rx <= maxx and miny <= ry <= maxy:
                        continue
                    ring_total += 1
                    if lum[ry * S + rx] > 105:
                        bright_ring += 1
            if ring_total == 0 or (bright_ring / ring_total) <= 0.14:
                for idx in comp:
                    erase_mask[idx] = 255
                glyph_boxes.append((minx, miny, maxx, maxy))

    if not glyph_boxes:
        return img

    mask_small = Image.new("L", (S, S))
    mask_small.putdata(erase_mask)
    mask_small = mask_small.filter(ImageFilter.MaxFilter(5))
    mask_full = mask_small.resize((SIZE, SIZE), Image.Resampling.BILINEAR)

    # Fast ROI-only median replacement (tens of ms total instead of seconds over whole 2000x2000 image)
    out = img.copy()
    for bx0, by0, bx1, by1 in glyph_boxes:
        x0 = max(0, bx0 * 2 - 14)
        y0 = max(0, by0 * 2 - 14)
        x1 = min(SIZE, (bx1 + 1) * 2 + 14)
        y1 = min(SIZE, (by1 + 1) * 2 + 14)
        crop_src = out.crop((x0, y0, x1, y1))
        crop_med = crop_src.filter(ImageFilter.MedianFilter(15))
        crop_msk = mask_full.crop((x0, y0, x1, y1))
        out.paste(Image.composite(crop_med, crop_src, crop_msk), (x0, y0))
    return out


def harmonize_dark_palette(img: Image.Image) -> Image.Image:
    """Normalizes warped background/slate contrast in C-speed using Pillow point LUT + ImageChops."""
    from PIL import ImageChops
    rgb = img.convert("RGB")
    diff = ImageChops.difference(rgb, Image.new("RGB", rgb.size, STAGE_BG))
    max_diff = diff.convert("L").point(lambda v: 255 if v > 8 else 0)
    lut_r = [max(STAGE_BG[0], int(i * 0.88 + 2)) if i < 72 else i for i in range(256)]
    lut_g = [max(STAGE_BG[1], int(i * 0.91 + 3)) if i < 72 else i for i in range(256)]
    lut_b = [max(STAGE_BG[2], int(i * 0.98 + 5)) if i < 72 else i for i in range(256)]
    graded = rgb.point(lut_r + lut_g + lut_b)
    return Image.composite(graded, Image.new("RGB", rgb.size, STAGE_BG), max_diff)


def pick_best_reference_matrix(slug: str, cat_entry: dict, fit_entry: dict | None, cloud_entry: dict | None) -> list[float]:
    cm = cat_entry.get("tacticalMapMatrix")
    fm = (fit_entry or {}).get("tactical", {}).get("matrix")
    if not fm:
        return cm
    if not cm or not cloud_entry or not cloud_entry.get("pts"):
        return fm
    png = TACTICAL_DIR / f"{slug}.png"
    im_info = snm.analyze_image(png, "tactical", 250)
    pts = [p for p in cloud_entry["pts"] if abs(p[0]) > 0.05 or abs(p[2]) > 0.05]
    stride = max(1, len(pts) // 2500)
    xs = [p[0] for p in pts[::stride]]
    zs = [p[2] for p in pts[::stride]]
    sc_c, fl_c, in_c, cv_c = snm.eval_fit(im_info, xs, zs, [], [], cm)
    sc_f, fl_f, in_f, cv_f = snm.eval_fit(im_info, xs, zs, [], [], fm)
    score_c = fl_c + 0.6 * cv_c + 1.2 * in_c
    score_f = fl_f + 0.6 * cv_f + 1.2 * in_f
    return fm if score_f >= score_c else cm


def compute_meltdown_bounds_and_v1_matrix() -> tuple[list[float], list[float], dict]:
    """Computes clean isotropic centered bounds & v1Matrix for Meltdown (no local .bin yet)."""
    tac_path = TACTICAL_DIR / "meltdown.png"
    im = Image.open(tac_path).convert("RGB")
    bbox = snm.analyze_image(tac_path, "tactical", 250)["bbox"]
    scale = 2000.0 / 250.0
    x0, y0, x1, y1 = [v * scale for v in bbox]
    bw = max(200.0, x1 - x0)
    bh = max(200.0, y1 - y0)
    cx_px = (x0 + x1) / 2.0
    cy_px = (y0 + y1) / 2.0
    # Meltdown is roughly ~120m across longest axis
    world_per_px = 122.0 / max(bw, bh)
    half_x = round((bw / 2.0) * world_per_px + 4.0, 2)
    half_z = round((bh / 2.0) * world_per_px + 4.0, 2)
    s_ref = 1.0 / world_per_px
    ref_m = [round(s_ref, 6), 0.0, round(cx_px, 6), 0.0, round(-s_ref, 6), round(cy_px, 6)]
    bounds = {"minX": -half_x, "maxX": half_x, "minY": -2.0, "maxY": 10.0, "minZ": -half_z, "maxZ": half_z}
    v1_m, padded = snap_orthonormal_basis(ref_m, bounds)
    return ref_m, v1_m, padded


def draw_grid_and_reinforce_bin(canvas: Image.Image, v1_m: list[float], bounds: dict, obs_entry: dict | None) -> Image.Image:
    """Adds subtle 10m CAD world grid behind non-floor stage & extends missing .bin spawn floors + crisp walls."""
    def w2px(wx: float, wz: float) -> tuple[float, float]:
        return (v1_m[0] * wx + v1_m[1] * wz + v1_m[2], v1_m[3] * wx + v1_m[4] * wz + v1_m[5])

    # Layer 1: Subtle world coordinate grid ONLY over empty STAGE_BG areas
    grid_img = Image.new("RGB", (SIZE, SIZE), STAGE_BG)
    gdraw = ImageDraw.Draw(grid_img, "RGBA")
    step = 10
    gx = math.ceil(bounds["minX"] / step) * step
    while gx <= bounds["maxX"]:
        p0 = w2px(gx, bounds["minZ"])
        p1 = w2px(gx, bounds["maxZ"])
        major = (gx % 20 == 0)
        gdraw.line([p0, p1], fill=(28, 35, 48, 255) if major else (19, 24, 33, 255), width=2 if major else 1)
        gx += step

    gz = math.ceil(bounds["minZ"] / step) * step
    while gz <= bounds["maxZ"]:
        p0 = w2px(bounds["minX"], gz)
        p1 = w2px(bounds["maxX"], gz)
        major = (gz % 20 == 0)
        gdraw.line([p0, p1], fill=(28, 35, 48, 255) if major else (19, 24, 33, 255), width=2 if major else 1)
        gz += step

    from PIL import ImageChops
    rgb = canvas.convert("RGB")
    diff = ImageChops.difference(rgb, Image.new("RGB", rgb.size, STAGE_BG))
    fg_mask = diff.convert("L").point(lambda v: 0 if v <= 5 else 255)

    # Layer 2: If .bin walkable cells exist where Gamecoach clipped outer spawns/lanes (e.g. Arsenal spawns),
    # render clean chamfered dark-slate walkable extension UNDER the warped tactical map, then crisp outer contour!
    if obs_entry and obs_entry.get("walkableCells"):
        cell_sz = float(obs_entry.get("cellSizeM", 1.5))
        outer, _holes = rmb.extract_contours(obs_entry["walkableCells"], cell_sz, True)
        ext_layer = Image.new("RGB", (SIZE, SIZE), STAGE_BG)
        edraw = ImageDraw.Draw(ext_layer, "RGBA")
        # Copy grid first
        ext_layer.paste(grid_img)
        for poly in outer:
            ppts = [w2px(wx, wz) for wx, wz in poly]
            edraw.polygon(ppts, fill=(31, 40, 52, 255))
            edraw.line(ppts + [ppts[0]], fill=(120, 136, 158, 220), width=4)
        base = ext_layer
    else:
        base = grid_img

    # Composite crisp warped floorplan ON TOP of grid/bin-extension using fg_mask
    composited = Image.composite(rgb, base, fg_mask)

    # Layer 3: Subtle translucent 2F / elevated deck tint using empirical Y-elevation cells (no harsh outlines)
    if obs_entry and obs_entry.get("walkableCells"):
        elev_cells = [c for c in obs_entry["walkableCells"] if c.get("elevated")]
        if len(elev_cells) >= 4:
            cell_sz = float(obs_entry.get("cellSizeM", 1.5))
            e_outer, _ = rmb.extract_contours(elev_cells, cell_sz, False)
            if e_outer:
                ov = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
                odraw = ImageDraw.Draw(ov, "RGBA")
                for ep in e_outer:
                    ppts = [w2px(wx, wz) for wx, wz in ep]
                    odraw.polygon(ppts, fill=(96, 165, 250, 20))
                composited = Image.alpha_composite(composited.convert("RGBA"), ov).convert("RGB")

    return composited


def main() -> None:
    cat = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
    cat_by_slug = {m["slug"]: m for m in cat["maps"]}
    clouds = json.loads(CLOUDS_PATH.read_text(encoding="utf-8")) if CLOUDS_PATH.exists() else {}
    fitted = json.loads(FITTED_PATH.read_text(encoding="utf-8")) if FITTED_PATH.exists() else {}
    obs = json.loads(OBS_PATH.read_text(encoding="utf-8")) if OBS_PATH.exists() else {}

    V1_DIR.mkdir(parents=True, exist_ok=True)
    v1_results = {}

    for slug in COMPETITIVE_2026:
        cat_entry = cat_by_slug[slug]
        cloud_entry = clouds.get(slug)
        obs_entry = obs.get(slug) or obs.get(str(cat_entry["mapId"]))

        if slug == "meltdown" or not cloud_entry:
            ref_m, v1_m, padded_bounds = compute_meltdown_bounds_and_v1_matrix()
        else:
            ref_m = pick_best_reference_matrix(slug, cat_entry, fitted.get(slug), cloud_entry)
            union_bounds = expand_bounds_to_include_tactical(slug, ref_m, cloud_entry["bounds"])
            v1_m, padded_bounds = snap_orthonormal_basis(ref_m, union_bounds)

        # Inverse transform mapping target (SIZE x SIZE) output coords -> source tactical PNG coords:
        # source_px = ref_m * world = (ref_m * inv(v1_m)) * target_px
        map_tgt_to_src = compose_2x3(ref_m, invert_affine_2x3(v1_m))
        a, b, tx, c, d, ty = map_tgt_to_src

        tac_src = Image.open(TACTICAL_DIR / f"{slug}.png").convert("RGB")
        warped = tac_src.transform(
            (SIZE, SIZE),
            Image.Transform.AFFINE,
            (a, b, tx, c, d, ty),
            resample=Image.Resampling.BICUBIC,
            fillcolor=STAGE_BG,
        )

        # Scrub watermark & small baked text letters cleanly without losing walls
        scrubbed = scrub_isolated_glyphs(warped)
        graded = harmonize_dark_palette(scrubbed)
        final_v1 = draw_grid_and_reinforce_bin(graded, v1_m, padded_bounds, obs_entry)

        out_png = V1_DIR / f"{slug}.png"
        final_v1.save(out_png, format="PNG", compress_level=6)

        scale_px_m = round(math.hypot(v1_m[0], v1_m[3]), 4)
        meta = {
            "slug": slug,
            "mapId": cat_entry["mapId"],
            "alternateMapIds": cat_entry.get("alternateMapIds", []),
            "displayName": cat_entry["displayName"],
            "width": SIZE,
            "height": SIZE,
            "scalePxPerM": scale_px_m,
            "v1Url": f"/maps/v1/{slug}.png",
            "v1Matrix": v1_m,
            "bounds": padded_bounds,
            "observedHills": (obs_entry or {}).get("hillCenters", {}),
            "referenceRefMatrix": [round(float(v), 6) for v in ref_m],
        }
        (V1_DIR / f"{slug}.meta.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        v1_results[slug] = meta

        # Quick alignment score check on v1 PNG vs .bin cloud
        if cloud_entry and cloud_entry.get("pts"):
            im_info = snm.analyze_image(out_png, "tactical", 250)
            pts = [p for p in cloud_entry["pts"] if abs(p[0]) > 0.05 or abs(p[2]) > 0.05]
            xs = [p[0] for p in pts]; zs = [p[2] for p in pts]
            _sc, fl, ins, cov = snm.eval_fit(im_info, xs, zs, [], [], v1_m)
            print(f"[v1] {slug:18s} scale={scale_px_m:5.2f}px/m | flr={fl*100:5.1f}% ins={ins*100:5.1f}% cov={cov*100:5.1f}% -> {out_png.name}", flush=True)
        else:
            print(f"[v1] {slug:18s} scale={scale_px_m:5.2f}px/m | (reference-only normalized) -> {out_png.name}", flush=True)

    V1_MATRICES_OUT.write_text(json.dumps(v1_results, indent=2), encoding="utf-8")
    print(f"\nDone! Wrote 13 Version 1 1:1 maps to {V1_DIR} and metadata to {V1_MATRICES_OUT}")


if __name__ == "__main__":
    main()
