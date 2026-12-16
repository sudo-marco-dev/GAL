#!/usr/bin/env python3
"""
Fast normalizer converting downloaded Gamecoach WebPs (tactical) and CODM Wiki PNGs (ingame)
into clean borderless 2000x2000 PNG assets aligned centered on the map stage.
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
TACTICAL_DIR = ROOT / "apps/web/public/maps/tactical"
INGAME_DIR = ROOT / "apps/web/public/maps/ingame"
STAGE_BG = (11, 13, 17)


def find_footer_cut(img: Image.Image) -> int:
    rgb = img.convert("RGB")
    w, h = rgb.size
    bg = rgb.getpixel((8, 8))
    px = rgb.load()
    min_y = int(h * 0.80)
    max_y = int(h * 0.94)
    for y in range(max_y, min_y, -1):
        uniform = True
        for x in range(40, w - 40, 20):
            r, g, b = px[x, y]
            if abs(r - bg[0]) > 14 or abs(g - bg[1]) > 14 or abs(b - bg[2]) > 14:
                uniform = False
                break
        if uniform:
            has_below = any(
                abs(px[x, yy][0] - bg[0]) > 24
                for yy in range(y + 4, min(h - 4, y + 60), 8)
                for x in range(40, w - 40, 32)
            )
            if has_below:
                return y
    return int(h * 0.89)


def recolor_outer_bg_fast(img: Image.Image, thresh: int, white_mode: bool = False) -> Image.Image:
    """Computes exterior background mask at 1/4 res in milliseconds and composites onto STAGE_BG."""
    rgb = img.convert("RGB")
    sw = max(64, rgb.width // 4)
    sh = max(64, rgb.height // 4)
    small = rgb.resize((sw, sh), Image.Resampling.BILINEAR)
    px = small.load()

    # Build L-mode mask (0 = keep, 255 = replace with STAGE_BG) via BFS on small grid
    from collections import deque

    visited = [[False] * sw for _ in range(sh)]
    mask_px = [0] * (sw * sh)
    q: deque[tuple[int, int]] = deque()
    for sx, sy in [(0, 0), (sw - 1, 0), (0, sh - 1), (sw - 1, sh - 1)]:
        visited[sy][sx] = True
        q.append((sx, sy))

    seed = px[0, 0]
    while q:
        x, y = q.popleft()
        r, g, b = px[x, y]
        if white_mode:
            is_bg = r > 225 and g > 225 and b > 225
        else:
            is_bg = abs(r - seed[0]) <= thresh and abs(g - seed[1]) <= thresh and abs(b - seed[2]) <= thresh
        if not is_bg:
            continue
        mask_px[y * sw + x] = 255
        for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
            if 0 <= nx < sw and 0 <= ny < sh and not visited[ny][nx]:
                visited[ny][nx] = True
                q.append((nx, ny))

    mask_small = Image.new("L", (sw, sh))
    mask_small.putdata(mask_px)
    mask_full = mask_small.resize(rgb.size, Image.Resampling.BILINEAR)
    bg_layer = Image.new("RGB", rgb.size, STAGE_BG)
    return Image.composite(bg_layer, rgb, mask_full)


def normalize_tactical(webp_path: Path, out_png: Path) -> None:
    im = Image.open(webp_path).convert("RGB")
    cut_y = find_footer_cut(im)
    cropped = im.crop((0, 0, im.width, cut_y))
    cleaned = recolor_outer_bg_fast(cropped, thresh=15, white_mode=False)

    target_box = 1900
    scale = min(target_box / cleaned.width, target_box / cleaned.height)
    nw = max(1, round(cleaned.width * scale))
    nh = max(1, round(cleaned.height * scale))
    resized = cleaned.resize((nw, nh), Image.Resampling.LANCZOS)

    canvas = Image.new("RGB", (2000, 2000), STAGE_BG)
    canvas.paste(resized, ((2000 - nw) // 2, (2000 - nh) // 2))
    canvas.save(out_png, format="PNG", compress_level=6)


def normalize_ingame(png_path: Path) -> None:
    im = Image.open(png_path).convert("RGB")
    tl = im.getpixel((2, 2))
    cleaned = (
        recolor_outer_bg_fast(im, thresh=22, white_mode=True)
        if tl[0] > 230 and tl[1] > 230 and tl[2] > 230
        else im
    )
    target_box = 1900
    scale = min(target_box / cleaned.width, target_box / cleaned.height)
    nw = max(1, round(cleaned.width * scale))
    nh = max(1, round(cleaned.height * scale))
    resized = cleaned.resize((nw, nh), Image.Resampling.LANCZOS)

    canvas = Image.new("RGB", (2000, 2000), STAGE_BG)
    canvas.paste(resized, ((2000 - nw) // 2, (2000 - nh) // 2))
    canvas.save(png_path, format="PNG", compress_level=6)


def main() -> None:
    tac_count = 0
    for webp in sorted(TACTICAL_DIR.glob("*.webp")):
        out_png = webp.with_suffix(".png")
        normalize_tactical(webp, out_png)
        webp.unlink()
        tac_count += 1
    in_count = 0
    for png in sorted(INGAME_DIR.glob("*.png")):
        if png.name.startswith("scene-"):
            continue
        normalize_ingame(png)
        in_count += 1

    for folder in (TACTICAL_DIR, INGAME_DIR):
        src = folder / "takeoff.png"
        if src.exists():
            (folder / "scene-269549592.png").write_bytes(src.read_bytes())

    print(f"Normalized {tac_count} tactical PNGs and {in_count} ingame PNGs to 2000x2000.")


if __name__ == "__main__":
    main()
