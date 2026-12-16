"""
Render high-resolution (2000x2000, 2x supersampled from 4000x4000 LANCZOS)
monochrome architectural radar/floorplan blueprint PNGs into apps/web/public/maps/.

Uses clean-room vector map layouts + Chaikin-smoothed empirical contours from
tools/maps/observed-geometry.json so maps display crisp outer/interior wall
outlines, subtle coordinate grids, elevated decks, doorways, cover props, and
zone markers instead of jagged 2m grid blocks.
"""
import json
import math
import os
import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
CATALOG_PATH = ROOT / "packages/codm-maps/src/catalog.json"
OBS_PATH = ROOT / "tools/maps/observed-geometry.json"
OUT_DIR = ROOT / "apps/web/public/maps"

SS = 4000  # 2x supersample canvas -> LANCZOS downsample to 2000x2000
FINAL_SIZE = 2000


def parse_svg_rects_and_paths(svg_path: Path):
    """Extract lanes, structures, and contours from generated clean-room SVGs when available."""
    if not svg_path.exists():
        return [], []
    txt = svg_path.read_text(encoding="utf-8")
    # Also read directly from observed-geometry & catalog for exact world fidelity
    return txt, []


def chamfer_rectilinear(pts, chamfer=0.4):
    cur = list(pts)
    for _ in range(2):
        cleaned = []
        n = len(cur)
        for i in range(n):
            a, b, c = cur[(i - 1) % n], cur[i], cur[(i + 1) % n]
            lab = math.hypot(b[0] - a[0], b[1] - a[1])
            lbc = math.hypot(c[0] - b[0], c[1] - b[1])
            dac = math.hypot(c[0] - a[0], c[1] - a[1])
            if lab <= 2.05 and lbc <= 2.05 and dac <= 3.1:
                continue
            cleaned.append(b)
        if len(cleaned) >= 4:
            cur = cleaned
    out = []
    n = len(cur)
    for i in range(n):
        pp, pc, pn = cur[(i - 1) % n], cur[i], cur[(i + 1) % n]
        d1 = math.hypot(pc[0] - pp[0], pc[1] - pp[1])
        d2 = math.hypot(pn[0] - pc[0], pn[1] - pc[1])
        r1 = min(chamfer, d1 * 0.25) / d1 if d1 > 0.1 else 0.0
        r2 = min(chamfer, d2 * 0.25) / d2 if d2 > 0.1 else 0.0
        out.append((pc[0] + (pp[0] - pc[0]) * r1, pc[1] + (pp[1] - pc[1]) * r1))
        out.append((pc[0] + (pn[0] - pc[0]) * r2, pc[1] + (pn[1] - pc[1]) * r2))
    return out


def simplify_collinear(pts):
    out = []
    n = len(pts)
    for i in range(n):
        px, pz = pts[(i - 1) % n]
        cx, cz = pts[i]
        nx, nz = pts[(i + 1) % n]
        if abs((cx - px) * (nz - cz) - (cz - pz) * (nx - cx)) > 1e-6:
            out.append((cx, cz))
    return out if len(out) >= 3 else pts


def extract_contours(cells, cell_size=2.0, fill_holes=True):
    if not cells:
        return [], []
    cset = set()
    min_ix = min_iz = 10**9
    max_ix = max_iz = -(10**9)
    for c in cells:
        ix = round(c["x"] / cell_size)
        iz = round(c["z"] / cell_size)
        cset.add((ix, iz))
        min_ix = min(min_ix, ix)
        max_ix = max(max_ix, ix)
        min_iz = min(min_iz, iz)
        max_iz = max(max_iz, iz)

    if fill_holes:
        adds = []
        for iz in range(min_iz, max_iz + 1):
            for ix in range(min_ix, max_ix + 1):
                if (ix, iz) in cset:
                    continue
                nbr = sum(
                    1
                    for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1))
                    if (ix + dx, iz + dz) in cset
                )
                if nbr >= 3:
                    adds.append((ix, iz))
        cset.update(adds)

    edges = {}

    def add_edge(x0, z0, x1, z1):
        edges.setdefault((x0, z0), []).append([x0, z0, x1, z1, False])

    for ix, iz in cset:
        if (ix, iz + 1) not in cset:
            add_edge(ix + 1, iz + 1, ix, iz + 1)
        if (ix - 1, iz) not in cset:
            add_edge(ix, iz + 1, ix, iz)
        if (ix, iz - 1) not in cset:
            add_edge(ix, iz, ix + 1, iz)
        if (ix + 1, iz) not in cset:
            add_edge(ix + 1, iz, ix + 1, iz + 1)

    outer, holes = [], []
    for elist in edges.values():
        for start in elist:
            if start[4]:
                continue
            start[4] = True
            pts = [(start[0] * cell_size, start[1] * cell_size), (start[2] * cell_size, start[3] * cell_size)]
            cx, cz = start[2], start[3]
            pdx, pdz = start[2] - start[0], start[3] - start[1]
            guard = 0
            while (cx != start[0] or cz != start[1]) and guard < 25000:
                guard += 1
                best = None
                bscore = -999
                for cand in edges.get((cx, cz), []):
                    if cand[4]:
                        continue
                    dx, dz = cand[2] - cand[0], cand[3] - cand[1]
                    cross = pdx * dz - pdz * dx
                    dot = pdx * dx + pdz * dz
                    score = 2 if cross > 0 else (1 if dot > 0 else 0)
                    if score > bscore:
                        bscore = score
                        best = cand
                if best is None:
                    break
                best[4] = True
                cx, cz = best[2], best[3]
                pdx, pdz = best[2] - best[0], best[3] - best[1]
                if cx != start[0] or cz != start[1]:
                    pts.append((cx * cell_size, cz * cell_size))

            if len(pts) >= 4:
                area2 = sum(
                    pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
                    for i in range(len(pts))
                )
                if abs(area2) * 0.5 < 16.0:
                    continue
                sm = chamfer_rectilinear(simplify_collinear(pts), 0.4)
                if area2 > 0:
                    outer.append(sm)
                elif area2 < 0:
                    holes.append(sm)
    return outer, holes


def to_ss(matrix_1000, wx, wz):
    # Scale 1000-unit matrix by 4x for 4000x4000 supersampling (exact 2x final 2000px size)
    px = (matrix_1000[0] * wx + matrix_1000[1] * wz + matrix_1000[2]) * 4.0
    py = (matrix_1000[3] * wx + matrix_1000[4] * wz + matrix_1000[5]) * 4.0
    return (px, py)


def draw_dashed_poly(draw, pts, color, width=5, dash=22, gap=14):
    n = len(pts)
    for i in range(n):
        x0, y0 = pts[i]
        x1, y1 = pts[(i + 1) % n]
        dist = math.hypot(x1 - x0, y1 - y0)
        if dist < 1:
            continue
        ux, uy = (x1 - x0) / dist, (y1 - y0) / dist
        d = 0.0
        while d < dist:
            seg_end = min(dist, d + dash)
            draw.line([(x0 + ux * d, y0 + uy * d), (x0 + ux * seg_end, y0 + uy * seg_end)], fill=color, width=width)
            d += dash + gap


def render_one(entry, obs_geom):
    img = Image.new("RGB", (SS, SS), (11, 14, 19))
    draw = ImageDraw.Draw(img, "RGBA")
    m = entry["worldToSvgMatrix"]
    bounds = entry["bounds"]

    # Subtle 10m architectural radar grid across playable bounds
    span_x = bounds["maxX"] - bounds["minX"]
    step = 5 if span_x <= 40 else 10
    start_x = math.ceil(bounds["minX"] / step) * step
    wx = start_x
    while wx <= bounds["maxX"]:
        p1 = to_ss(m, wx, bounds["minZ"])
        p2 = to_ss(m, wx, bounds["maxZ"])
        is_major = abs(wx % (step * 2)) < 1e-6
        col = (28, 34, 46, 170) if is_major else (20, 25, 34, 120)
        draw.line([p1, p2], fill=col, width=3 if is_major else 2)
        wx += step

    start_z = math.ceil(bounds["minZ"] / step) * step
    wz = start_z
    while wz <= bounds["maxZ"]:
        p1 = to_ss(m, bounds["minX"], wz)
        p2 = to_ss(m, bounds["maxX"], wz)
        is_major = abs(wz % (step * 2)) < 1e-6
        col = (28, 34, 46, 170) if is_major else (20, 25, 34, 120)
        draw.line([p1, p2], fill=col, width=3 if is_major else 2)
        wz += step

    map_id_str = str(entry["mapId"])
    obs = obs_geom.get(map_id_str)
    if obs and obs.get("walkableCells"):
        outer, holes = extract_contours(obs["walkableCells"], 2.0, True)
        for poly in outer:
            ppts = [to_ss(m, x, z) for x, z in poly]
            draw.polygon(ppts, fill=(31, 38, 49, 255))
        # Subtle interior walkway sub-shading on elevated zones
        elev_cells = [c for c in obs["walkableCells"] if c.get("elevated")]
        if len(elev_cells) >= 3:
            e_outer, _ = extract_contours(elev_cells, 2.0, False)
            for ep in e_outer:
                ppts = [to_ss(m, x, z) for x, z in ep]
                draw.polygon(ppts, fill=(43, 52, 67, 195))
                draw.line(ppts + [ppts[0]], fill=(86, 102, 126, 220), width=4)

        # Cut holes dark with crisp interior building wall outlines
        for hpoly in holes:
            ppts = [to_ss(m, x, z) for x, z in hpoly]
            draw.polygon(ppts, fill=(17, 21, 28, 255))
            draw.line(ppts + [ppts[0]], fill=(122, 137, 160, 255), width=6)

        # Crisp exterior wall outline
        for poly in outer:
            ppts = [to_ss(m, x, z) for x, z in poly]
            draw.line(ppts + [ppts[0]], fill=(138, 154, 178, 255), width=7)
    else:
        # Clean-room SVG geometric parsing fallback for non-observed competitive maps
        svg_file = ROOT / "packages/codm-maps/svg" / entry["svgFile"]
        if svg_file.exists():
            txt = svg_file.read_text(encoding="utf-8")
            lanes_blk = re.search(r'<g id="tactical-lanes">([\s\S]*?)</g>', txt)
            if lanes_blk:
                for rm in re.finditer(r'<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"', lanes_blk.group(1)):
                    x, y, w, h = [float(v) * 4.0 for v in rm.groups()]
                    draw.rounded_rectangle([x, y, x + w, y + h], radius=16, fill=(32, 39, 50, 255), outline=(66, 79, 100, 255), width=5)

            struct_blk = re.search(r'<g id="structures">([\s\S]*?)</g>', txt)
            if struct_blk:
                for rm in re.finditer(r'<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"[^>]*fill="([^"]+)"', struct_blk.group(1)):
                    x, y, w, h = [float(v) * 4.0 for v in rm.groups()[:4]]
                    fill_hex = rm.group(5)
                    is_elev = fill_hex.lower() in ("#25334a", "#252c38")
                    fill_col = (41, 49, 64, 240) if is_elev else (18, 22, 29, 255)
                    draw.rounded_rectangle([x, y, x + w, y + h], radius=10, fill=fill_col, outline=(122, 137, 160, 255), width=6)
                    if is_elev and w > 48 and h > 48:
                        draw.rounded_rectangle([x + 12, y + 12, x + w - 12, y + h - 12], radius=6, outline=(96, 114, 140, 180), width=3)

    # Architectural subtle label font for structural callouts
    try:
        font_callout = ImageFont.truetype("C:/Windows/Fonts/consola.ttf", 34)
    except Exception:
        font_callout = ImageFont.load_default()

    for co in entry.get("callouts", []):
        px, py = to_ss(m, co["x"], co["z"])
        draw.text((px, py), co["label"], fill=(148, 163, 184, 175), font=font_callout, anchor="mm")

    final_img = img.resize((FINAL_SIZE, FINAL_SIZE), Image.Resampling.LANCZOS)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = OUT_DIR / f"{entry['slug']}.png"
    final_img.save(out_path, format="PNG", optimize=True)
    return out_path


def main():
    catalog = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))["maps"]
    obs_geom = json.loads(OBS_PATH.read_text(encoding="utf-8")) if OBS_PATH.exists() else {}
    count = 0
    for entry in catalog:
        render_one(entry, obs_geom)
        count += 1
    print(f"Rendered {count} 2000x2000 architectural floorplan PNGs in {OUT_DIR}")


if __name__ == "__main__":
    main()
