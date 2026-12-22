#!/usr/bin/env python3
"""Fetch targeted keyframes + minimap crops from CODM Replay Viewer MP4s.

Supports both wireless ADB (moov-only byte-range fetch, no multi-GB pull)
and local MP4 files. Outputs PNG frames, minimap crops, a median-cleaned
static minimap background, and a JSON manifest.
"""
from __future__ import annotations

import argparse
import json
import os
import struct
import subprocess
import sys
from pathlib import Path
from typing import Any

from PIL import Image

DEFAULT_FFMPEG = r"C:\Users\Marco\AppData\Local\Microsoft\WinGet\Packages\Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe\ffmpeg-9.1-full_build\bin\ffmpeg.exe"


def find_ffmpeg(explicit: str | None = None) -> str:
    if explicit and os.path.exists(explicit):
        return explicit
    if os.path.exists(DEFAULT_FFMPEG):
        return DEFAULT_FFMPEG
    return "ffmpeg"


def adb_file_size(device: str, remote_path: str) -> int:
    cmd = ["adb", "-s", device, "shell", f"stat -c %s '{remote_path}'"]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    return int(res.stdout.strip().splitlines()[-1])


def adb_read_range(device: str, remote_path: str, offset: int, length: int) -> bytes:
    bs = 4096
    start_block = offset // bs
    start_pad = offset - start_block * bs
    end = offset + length
    end_block = (end + bs - 1) // bs
    count_blocks = end_block - start_block
    cmd = [
        "adb",
        "-s",
        device,
        "exec-out",
        f"dd if='{remote_path}' bs={bs} skip={start_block} count={count_blocks} 2>/dev/null",
    ]
    res = subprocess.run(cmd, capture_output=True, check=True)
    data = res.stdout[start_pad : start_pad + length]
    if len(data) != length:
        raise RuntimeError(
            f"Short read {remote_path}@{offset}+{length}: got {len(data)} (raw {len(res.stdout)})"
        )
    return data


def read_local_range(path: str, offset: int, length: int) -> bytes:
    with open(path, "rb") as f:
        f.seek(offset)
        data = f.read(length)
    if len(data) != length:
        raise RuntimeError(f"Short local read {path}@{offset}+{length}: got {len(data)}")
    return data


def find_moov_box_adb(device: str, remote_path: str, file_size: int) -> tuple[int, int]:
    pos = 0
    while pos + 8 <= file_size:
        hdr = adb_read_range(device, remote_path, pos, min(16, file_size - pos))
        size, btype = struct.unpack_from(">I4s", hdr, 0)
        if size == 1:
            size = struct.unpack_from(">Q", hdr, 8)[0]
        elif size == 0:
            size = file_size - pos
        if btype == b"moov":
            return pos, size
        if size <= 0:
            break
        pos += size
    raise RuntimeError(f"Could not locate moov box in {remote_path}")


def find_moov_box_local(path: str) -> tuple[int, int]:
    file_size = os.path.getsize(path)
    pos = 0
    with open(path, "rb") as f:
        while pos + 8 <= file_size:
            f.seek(pos)
            hdr = f.read(16)
            size, btype = struct.unpack_from(">I4s", hdr, 0)
            if size == 1:
                size = struct.unpack_from(">Q", hdr, 8)[0]
            elif size == 0:
                size = file_size - pos
            if btype == b"moov":
                return pos, size
            if size <= 0:
                break
            pos += size
    raise RuntimeError(f"Could not locate moov box in {path}")


def iter_boxes(data: bytes, start: int = 0, end: int | None = None):
    if end is None:
        end = len(data)
    pos = start
    while pos + 8 <= end:
        size, btype = struct.unpack_from(">I4s", data, pos)
        hdr = 8
        if size == 1:
            size = struct.unpack_from(">Q", data, pos + 8)[0]
            hdr = 16
        elif size == 0:
            size = end - pos
        yield btype.decode("latin1"), pos + hdr, pos + size
        pos += size


def find_box(data: bytes, path: list[str], start: int = 0, end: int | None = None):
    if not path:
        return None
    target = path[0]
    for btype, s, e in iter_boxes(data, start, end):
        if btype == target:
            if len(path) == 1:
                return s, e
            res = find_box(data, path[1:], s, e)
            if res is not None:
                return res
    return None


def parse_video_trak(moov_inner: bytes) -> dict[str, Any]:
    for btype, s, e in iter_boxes(moov_inner, 0, len(moov_inner)):
        if btype != "trak":
            continue
        hdlr = find_box(moov_inner, ["mdia", "hdlr"], s, e)
        if not hdlr or moov_inner[hdlr[0] + 8 : hdlr[0] + 12] != b"vide":
            continue
        mdhd = find_box(moov_inner, ["mdia", "mdhd"], s, e)
        ver = moov_inner[mdhd[0]]
        timescale = struct.unpack_from(">I", moov_inner, mdhd[0] + (20 if ver == 1 else 12))[0]

        stbl = find_box(moov_inner, ["mdia", "minf", "stbl"], s, e)
        stsd = find_box(moov_inner, ["stsd"], stbl[0], stbl[1])
        entry_s = stsd[0] + 8
        entry_size = struct.unpack_from(">I", moov_inner, entry_s)[0]
        entry_e = entry_s + entry_size
        width, height = struct.unpack_from(">HH", moov_inner, entry_s + 32)

        nal_len_size = 4
        ps_nals: list[bytes] = []
        codec = None
        for ct, cs, ce in iter_boxes(moov_inner, entry_s + 86, entry_e):
            if ct == "avcC":
                codec = "h264"
                cfg = moov_inner[cs:ce]
                nal_len_size = (cfg[4] & 0x03) + 1
                num_sps = cfg[5] & 0x1F
                p = 6
                for _ in range(num_sps):
                    ln = struct.unpack_from(">H", cfg, p)[0]
                    p += 2
                    ps_nals.append(cfg[p : p + ln])
                    p += ln
                num_pps = cfg[p]
                p += 1
                for _ in range(num_pps):
                    ln = struct.unpack_from(">H", cfg, p)[0]
                    p += 2
                    ps_nals.append(cfg[p : p + ln])
                    p += ln
            elif ct == "hvcC":
                codec = "hevc"
                cfg = moov_inner[cs:ce]
                nal_len_size = (cfg[21] & 0x03) + 1
                num_arrays = cfg[22]
                p = 23
                for _ in range(num_arrays):
                    num_nalus = struct.unpack_from(">H", cfg, p + 1)[0]
                    p += 3
                    for _ in range(num_nalus):
                        ln = struct.unpack_from(">H", cfg, p)[0]
                        p += 2
                        ps_nals.append(cfg[p : p + ln])
                        p += ln

        stts = find_box(moov_inner, ["stts"], stbl[0], stbl[1])
        stts_n = struct.unpack_from(">I", moov_inner, stts[0] + 4)[0]
        times: list[float] = []
        cur_t = 0
        p = stts[0] + 8
        for _ in range(stts_n):
            cnt, delta = struct.unpack_from(">II", moov_inner, p)
            p += 8
            for _ in range(cnt):
                times.append(cur_t / timescale)
                cur_t += delta

        stsz = find_box(moov_inner, ["stsz"], stbl[0], stbl[1])
        sample_size, sample_count = struct.unpack_from(">II", moov_inner, stsz[0] + 4)
        if sample_size == 0:
            sizes = list(struct.unpack_from(f">{sample_count}I", moov_inner, stsz[0] + 12))
        else:
            sizes = [sample_size] * sample_count

        stsc = find_box(moov_inner, ["stsc"], stbl[0], stbl[1])
        stsc_n = struct.unpack_from(">I", moov_inner, stsc[0] + 4)[0]
        stsc_entries = [
            struct.unpack_from(">III", moov_inner, stsc[0] + 8 + i * 12) for i in range(stsc_n)
        ]

        stco = find_box(moov_inner, ["stco"], stbl[0], stbl[1])
        if stco:
            cnt = struct.unpack_from(">I", moov_inner, stco[0] + 4)[0]
            chunk_offsets = list(struct.unpack_from(f">{cnt}I", moov_inner, stco[0] + 8))
        else:
            co64 = find_box(moov_inner, ["co64"], stbl[0], stbl[1])
            cnt = struct.unpack_from(">I", moov_inner, co64[0] + 4)[0]
            chunk_offsets = list(struct.unpack_from(f">{cnt}Q", moov_inner, co64[0] + 8))

        offsets: list[int] = []
        sidx = 0
        for cidx, off in enumerate(chunk_offsets):
            chunk_num = cidx + 1
            spc = stsc_entries[0][1]
            for fc, spc_e, _ in stsc_entries:
                if fc <= chunk_num:
                    spc = spc_e
                else:
                    break
            for _ in range(spc):
                if sidx >= sample_count:
                    break
                offsets.append(off)
                off += sizes[sidx]
                sidx += 1

        stss = find_box(moov_inner, ["stss"], stbl[0], stbl[1])
        if stss:
            cnt = struct.unpack_from(">I", moov_inner, stss[0] + 4)[0]
            syncs = [x - 1 for x in struct.unpack_from(f">{cnt}I", moov_inner, stss[0] + 8)]
        else:
            syncs = list(range(sample_count))

        return {
            "codec": codec,
            "width": width,
            "height": height,
            "timescale": timescale,
            "duration_s": cur_t / timescale,
            "nal_len_size": nal_len_size,
            "ps_nals": ps_nals,
            "times": times,
            "sizes": sizes,
            "offsets": offsets,
            "syncs": syncs,
        }
    raise RuntimeError("No video trak found")


def sample_to_annexb(raw: bytes, nal_len_size: int, ps_nals: list[bytes]) -> bytes:
    out = bytearray()
    for nal in ps_nals:
        out += b"\x00\x00\x00\x01" + nal
    p = 0
    while p + nal_len_size <= len(raw):
        ln = int.from_bytes(raw[p : p + nal_len_size], "big")
        p += nal_len_size
        if ln <= 0 or p + ln > len(raw):
            break
        out += b"\x00\x00\x00\x01" + raw[p : p + ln]
        p += ln
    return bytes(out)


def decode_keyframe(ffmpeg: str, bitstream: bytes, codec: str, out_png: str) -> None:
    ext = ".h264" if codec == "h264" else ".hevc"
    tmp_bs = out_png + ext
    with open(tmp_bs, "wb") as f:
        f.write(bitstream)
    subprocess.run(
        [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", tmp_bs, "-frames:v", "1", out_png],
        check=True,
    )
    os.remove(tmp_bs)


def compute_median_image(paths: list[str], out_path: str) -> None:
    imgs = [Image.open(p).convert("RGB") for p in paths]
    w, h = imgs[0].size
    raw_list = [im.tobytes() for im in imgs]
    n = len(raw_list)
    mid = n // 2
    out = bytearray(w * h * 3)
    # Process row-by-row in pure Python for low memory; fast on ~650x650 crops
    for i in range(w * h * 3):
        vals = sorted(r[i] for r in raw_list)
        out[i] = vals[mid]
    Image.frombytes("RGB", (w, h), bytes(out)).save(out_path)


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch synchronized keyframes & minimap crops from VOD MP4.")
    ap.add_argument("--source", required=True, help="Remote ADB path or local MP4 path")
    ap.add_argument("--adb-device", default=None, help="ADB device id when reading from device")
    ap.add_argument("--slug", required=True, help="Map slug (e.g. summit, raid)")
    ap.add_argument("--out-dir", required=True, help="Output directory for frames & manifest")
    ap.add_argument("--times", required=True, help="Comma-separated target timestamps in seconds")
    ap.add_argument("--crop", default="0,550,760,1220", help="Minimap crop x0,y0,x1,y1 in full frame px")
    ap.add_argument("--moov-cache", default=None, help="Optional cached moov file path")
    ap.add_argument("--ffmpeg", default=None, help="Explicit ffmpeg binary path")
    ap.add_argument("--median-out", default=None, help="Optional path for clean median minimap PNG")
    ap.add_argument("--keep-full", action="store_true", help="Keep full 2712x1220 frames")
    args = ap.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = find_ffmpeg(args.ffmpeg)
    x0, y0, x1, y1 = [int(v) for v in args.crop.split(",")]
    want_times = [float(t.strip()) for t in args.times.split(",") if t.strip()]

    if args.moov_cache and os.path.exists(args.moov_cache):
        moov = Path(args.moov_cache).read_bytes()
    elif args.adb_device:
        fsize = adb_file_size(args.adb_device, args.source)
        moov_off, moov_len = find_moov_box_adb(args.adb_device, args.source, fsize)
        moov = adb_read_range(args.adb_device, args.source, moov_off, moov_len)
        if args.moov_cache:
            Path(args.moov_cache).write_bytes(moov)
    else:
        moov_off, moov_len = find_moov_box_local(args.source)
        moov = read_local_range(args.source, moov_off, moov_len)

    trak = parse_video_trak(moov[8:])
    picked = []
    used = set()
    for wt in want_times:
        best = min(trak["syncs"], key=lambda idx: abs(trak["times"][idx] - wt))
        if best not in used:
            used.add(best)
            picked.append((wt, best))

    frames_meta = []
    crop_paths = []
    for wt, idx in picked:
        t_s = trak["times"][idx]
        full_png = out_dir / f"{args.slug}_{int(round(t_s)):04d}s_full.png"
        crop_png = out_dir / f"{args.slug}_{int(round(t_s)):04d}s_minimap.png"
        if not crop_png.exists():
            print(f"[{args.slug}] t={t_s:.2f}s (target {wt:.1f}s, sample {idx}, {trak['sizes'][idx]}B)")
            if args.adb_device:
                raw = adb_read_range(args.adb_device, args.source, trak["offsets"][idx], trak["sizes"][idx])
            else:
                raw = read_local_range(args.source, trak["offsets"][idx], trak["sizes"][idx])
            bs = sample_to_annexb(raw, trak["nal_len_size"], trak["ps_nals"])
            decode_keyframe(ffmpeg, bs, trak["codec"], str(full_png))
            im = Image.open(full_png)
            cx0, cy0 = max(0, x0), max(0, y0)
            cx1, cy1 = min(im.width, x1), min(im.height, y1)
            im.crop((cx0, cy0, cx1, cy1)).save(crop_png)
            if not args.keep_full and full_png.exists():
                full_png.unlink()
        crop_paths.append(str(crop_png))
        frames_meta.append(
            {
                "target_s": wt,
                "actual_s": round(t_s, 3),
                "sample": idx,
                "minimap_png": str(crop_png),
                "crop": [x0, y0, x1, y1],
                "full_size": [trak["width"], trak["height"]],
            }
        )

    median_path = args.median_out or str(out_dir / f"minimap_{args.slug}_clean.png")
    if len(crop_paths) >= 3:
        print(f"[{args.slug}] Computing median background from {len(crop_paths)} frames -> {median_path}")
        compute_median_image(crop_paths, median_path)

    manifest = {
        "slug": args.slug,
        "source": args.source,
        "duration_s": round(trak["duration_s"], 3),
        "codec": trak["codec"],
        "full_size": [trak["width"], trak["height"]],
        "crop": [x0, y0, x1, y1],
        "median_minimap_png": median_path if os.path.exists(median_path) else None,
        "frames": frames_meta,
    }
    manifest_path = out_dir / f"manifest_{args.slug}.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"DONE -> {manifest_path}")


if __name__ == "__main__":
    main()
