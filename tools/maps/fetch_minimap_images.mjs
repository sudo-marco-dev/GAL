#!/usr/bin/env node
/**
 * Fetches verified public CODM competitive map images from:
 *  - Gamecoach (tactical dark floorplans -> apps/web/public/maps/tactical/<slug>.webp)
 *  - Call of Duty Wiki / Fandom (in-game minimap PNGs -> apps/web/public/maps/ingame/<slug>.png)
 *
 * For local personal analytics use; never fabricates images if network is offline.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const TACTICAL_DIR = path.join(ROOT, "apps/web/public/maps/tactical");
const INGAME_DIR = path.join(ROOT, "apps/web/public/maps/ingame");

const GAMECOACH_URLS = {
  "firing-range": "https://gamecoach.gg/games/codm/firing-range/images/firing-range.webp",
  standoff: "https://gamecoach.gg/games/codm/standoff/images/standoff.webp",
  raid: "https://gamecoach.gg/games/codm/raid/images/raid.webp",
  summit: "https://gamecoach.gg/games/codm/summit/images/summit.webp",
  takeoff: "https://gamecoach.gg/games/codm/takeoff/images/takeoff.webp",
  slums: "https://gamecoach.gg/games/codm/slums/images/slums.webp",
  hacienda: "https://gamecoach.gg/games/codm/hacienda/images/hacienda.webp",
  tunisia: "https://gamecoach.gg/games/codm/tunisia/images/tunisia.webp",
  arsenal: "https://gamecoach.gg/games/codm/arsenal/images/arsenal.webp",
  combine: "https://gamecoach.gg/games/codm/combine/images/combine.webp",
  "crossroads-strike": "https://gamecoach.gg/games/codm/crossroads/images/crossroads.webp",
  coastal: "https://gamecoach.gg/games/codm/coastal/images/coastal.webp",
  meltdown: "https://gamecoach.gg/games/codm/meltdown/images/meltdown.webp",
};

const WIKI_INGAME_URLS = {
  takeoff:
    "https://static.wikia.nocookie.net/callofduty/images/6/63/Takeoff_MiniMap_CODM.png/revision/latest?cb=20210419015641",
  "firing-range":
    "https://static.wikia.nocookie.net/callofduty/images/b/b0/Firing_Range_MiniMap_CODM.png/revision/latest?cb=20210822214545",
  standoff:
    "https://static.wikia.nocookie.net/callofduty/images/1/1c/Standoff_MiniMap_CODM.png/revision/latest?cb=20210822214157",
  raid: "https://static.wikia.nocookie.net/callofduty/images/3/3b/Raid_MiniMap_CODM.png/revision/latest?cb=20210822214231",
  summit:
    "https://static.wikia.nocookie.net/callofduty/images/2/24/Summit_MiniMap_CODM.png/revision/latest?cb=20210822214634",
  slums:
    "https://static.wikia.nocookie.net/callofduty/images/2/29/Slums_MiniMap_CODM.png/revision/latest?cb=20210730002516",
  hacienda:
    "https://static.wikia.nocookie.net/callofduty/images/a/a9/Hacienda_MiniMap_CoDM.png/revision/latest?cb=20260414014645",
  tunisia:
    "https://static.wikia.nocookie.net/callofduty/images/7/7d/Tunisia_MiniMap_CODM.png/revision/latest?cb=20210822214809",
  coastal:
    "https://static.wikia.nocookie.net/callofduty/images/8/8b/Coastal_MiniMap_CODM.png/revision/latest?cb=20210822215135",
  meltdown:
    "https://static.wikia.nocookie.net/callofduty/images/e/ed/Meltdown_MiniMap_CODM.png/revision/latest?cb=20210822214657",
  combine:
    "https://static.wikia.nocookie.net/callofduty/images/6/6b/Combine_MiniMap_CoDM.png/revision/latest?cb=20260414014632",
  "crossroads-strike":
    "https://static.wikia.nocookie.net/callofduty/images/c/ce/CrossroadsStrike_MiniMap_CoDM.png/revision/latest?cb=20260414014635",
};

async function downloadFile(url, outPath) {
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 2048) {
    return { status: "cached", bytes: fs.statSync(outPath).size };
  }
  const res = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; CODM-Tactical-Lab/1.0)",
      Accept: "image/webp,image/png,image/*,*/*;q=0.8",
    },
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 1024) {
    throw new Error(`Response too small (${buf.length} bytes) for ${url}`);
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, buf);
  return { status: "downloaded", bytes: buf.length };
}

async function main() {
  fs.mkdirSync(TACTICAL_DIR, { recursive: true });
  fs.mkdirSync(INGAME_DIR, { recursive: true });

  let ok = 0;
  let failed = 0;

  for (const [slug, url] of Object.entries(GAMECOACH_URLS)) {
    const outPath = path.join(TACTICAL_DIR, `${slug}.webp`);
    try {
      const r = await downloadFile(url, outPath);
      console.log(`[tactical] ${slug}: ${r.status} (${r.bytes} bytes)`);
      ok++;
    } catch (err) {
      console.warn(`[tactical] ${slug}: FAILED - ${err.message}`);
      failed++;
    }
  }

  for (const [slug, url] of Object.entries(WIKI_INGAME_URLS)) {
    const outPath = path.join(INGAME_DIR, `${slug}.png`);
    try {
      const r = await downloadFile(url, outPath);
      console.log(`[ingame] ${slug}: ${r.status} (${r.bytes} bytes)`);
      ok++;
    } catch (err) {
      console.warn(`[ingame] ${slug}: FAILED - ${err.message}`);
      failed++;
    }
  }

  console.log(`Done: ${ok} images ready, ${failed} failed.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
