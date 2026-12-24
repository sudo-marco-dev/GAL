#!/usr/bin/env python3
"""Generate reproducible PRISM PWA PNG icons and optional WebP map siblings.

Icons derive directly from PrismLogoMark in apps/web/src/pages/AuthGatePage.tsx:
  viewBox 0 0 28 28 on #08090a canvas with #d4ff3b acid-lime prism mark.

Usage:
  python3 tools/pwa/generate_pwa_assets.py              # generate icons only
  python3 tools/pwa/generate_pwa_assets.py --webp-maps  # also emit .webp siblings
"""

from __future__ import annotations

import argparse
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
PUBLIC = ROOT / "apps" / "web" / "public"
ICONS_DIR = PUBLIC / "icons"
MAPS_DIR = PUBLIC / "maps"

BG_HEX = (8, 9, 10, 255)          # #08090a canvas
LIME_HEX = (212, 255, 59, 255)    # #d4ff3b prism accent
LIME_MID = (212, 255, 59, 115)    # 0.45 opacity center axis
BONE_HEX = (244, 245, 247, 255)   # #f4f5f7 crosshair horizon


def render_prism_icon(size: int, mark_ratio: float = 0.68, rounded_bg: bool = False) -> Image.Image:
    """Render PRISM mark supersampled at 4x and Lanczos-downsampled for crisp edges."""
    scale = 4
    hi = size * scale
    img = Image.new("RGBA", (hi, hi), BG_HEX)
    overlay = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    # Subtle inset hairline frame for standard/any icons (skipped on maskable)
    if rounded_bg:
        pad = int(hi * 0.06)
        r = int(hi * 0.16)
        draw.rounded_rectangle(
            [pad, pad, hi - pad, hi - pad],
            radius=r,
            outline=(212, 255, 59, 64),
            width=max(2, int(hi * 0.01)),
        )

    # Map SVG viewBox (0..28, 0..28) centered within mark_ratio of icon size
    mark_box = hi * mark_ratio
    ox = (hi - mark_box) / 2.0
    oy = (hi - mark_box) / 2.0 + hi * 0.01  # optical centering for triangle base
    s = mark_box / 28.0

    def pt(x: float, y: float) -> tuple[float, float]:
        return (ox + x * s, oy + y * s)

    # Soft inner tint fill behind triangle for visual weight at small sizes
    tri = [pt(14, 3), pt(25, 22.5), pt(3, 22.5)]
    draw.polygon(tri, fill=(212, 255, 59, 22))

    # Center vertical spine (opacity 0.45)
    spine_w = max(2, int(round(1.1 * s)))
    draw.line([pt(14, 3), pt(14, 22.5)], fill=LIME_MID, width=spine_w)

    # Horizontal crosshair line in bone white
    bar_w = max(2, int(round(1.35 * s)))
    draw.line([pt(9, 15.5), pt(19, 15.5)], fill=BONE_HEX, width=bar_w)

    # Main triangle outline in acid lime with miter-like crisp corners
    stroke_w = max(3, int(round(1.9 * s)))
    draw.line([tri[0], tri[1], tri[2], tri[0]], fill=LIME_HEX, width=stroke_w, joint="curve")

    # Sharp apex/vertex circles to prevent bevel clipping on thick strokes
    vr = stroke_w / 2.0
    for px, py in tri:
        draw.ellipse([px - vr, py - vr, px + vr, py + vr], fill=LIME_HEX)

    # Center focal reticle dot
    cx, cy = pt(14, 15.5)
    dot_r = 2.0 * s
    draw.ellipse([cx - dot_r, cy - dot_r, cx + dot_r, cy + dot_r], fill=LIME_HEX)

    out = Image.alpha_composite(img, overlay).convert("RGB")
    return out.resize((size, size), Image.Resampling.LANCZOS)


def generate_icons() -> list[tuple[Path, tuple[int, int], int]]:
    ICONS_DIR.mkdir(parents=True, exist_ok=True)
    targets = [
        (PUBLIC / "apple-touch-icon.png", 180, 0.62, False),
        (ICONS_DIR / "icon-192.png", 192, 0.68, True),
        (ICONS_DIR / "icon-512.png", 512, 0.68, True),
        # Maskable safe zone is central ~66% diameter; keep mark at 0.50 for generous margin
        (ICONS_DIR / "icon-maskable-512.png", 512, 0.50, False),
    ]
    results = []
    for path, size, ratio, frame in targets:
        im = render_prism_icon(size, mark_ratio=ratio, rounded_bg=frame)
        im.save(path, format="PNG", optimize=True)
        results.append((path, im.size, path.stat().st_size))
    return results


def generate_webp_maps(quality: int = 82) -> tuple[int, int, int]:
    """Emit sibling .webp files under maps/{ingame,tactical,v1}/ without modifying .png."""
    count = 0
    total_png = 0
    total_webp = 0
    for sub in ("ingame", "tactical", "v1"):
        folder = MAPS_DIR / sub
        if not folder.exists():
            continue
        for png_path in sorted(folder.glob("*.png")):
            webp_path = png_path.with_suffix(".webp")
            png_bytes = png_path.stat().st_size
            with Image.open(png_path) as im:
                mode = "RGBA" if im.mode in ("RGBA", "LA", "P") else "RGB"
                im.convert(mode).save(webp_path, format="WEBP", quality=quality, method=4)
            webp_bytes = webp_path.stat().st_size
            count += 1
            total_png += png_bytes
            total_webp += webp_bytes
            pct = (1.0 - (webp_bytes / max(1, png_bytes))) * 100.0
            print(f"  {webp_path.relative_to(ROOT)}: {png_bytes/1024:.0f} KB -> {webp_bytes/1024:.0f} KB ({pct:.1f}% smaller)")
    return count, total_png, total_webp


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate PRISM PWA icons and optional WebP map copies.")
    parser.add_argument("--webp-maps", action="store_true", help="Also emit sibling .webp map files.")
    parser.add_argument("--quality", type=int, default=82, help="WebP quality (default: 82).")
    args = parser.parse_args()

    print("Generating PWA icons...")
    for path, size, nbytes in generate_icons():
        print(f"  {path.relative_to(ROOT)}: {size[0]}x{size[1]} ({nbytes/1024:.1f} KB)")

    if args.webp_maps:
        print("Generating sibling WebP maps...")
        count, png_b, webp_b = generate_webp_maps(quality=args.quality)
        pct = (1.0 - (webp_b / max(1, png_b))) * 100.0
        print(f"WebP summary: {count} maps, {png_b/1048576:.1f} MB -> {webp_b/1048576:.1f} MB ({pct:.1f}% reduction)")


if __name__ == "__main__":
    main()
