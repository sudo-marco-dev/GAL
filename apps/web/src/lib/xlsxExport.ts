import type { PlayerProfileAnalysis } from "@codm/analytics";

type CellValue = string | number | boolean | null | undefined;

export interface WorksheetSpec {
  name: string;
  rows: CellValue[][];
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colLetter(idx: number): string {
  let n = idx + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function encodeWorksheetXml(rows: CellValue[][]): string {
  const rowXml: string[] = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const cells: string[] = [];
    for (let c = 0; c < row.length; c++) {
      const val = row[c];
      if (val === null || val === undefined) continue;
      const ref = `${colLetter(c)}${r + 1}`;
      if (typeof val === "number" && Number.isFinite(val)) {
        cells.push(`<c r="${ref}"><v>${val}</v></c>`);
      } else if (typeof val === "boolean") {
        cells.push(`<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`);
      } else {
        cells.push(
          `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(val))}</t></is></c>`,
        );
      }
    }
    rowXml.push(`<row r="${r + 1}">${cells.join("")}</row>`);
  }
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rowXml.join("")}</sheetData>` +
    `</worksheet>`
  );
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntryInput {
  name: string;
  data: Uint8Array;
}

function buildStoreZip(entries: ZipEntryInput[]): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed
    lv.setUint16(6, 0, true); // Flags
    lv.setUint16(8, 0, true); // Compression 0 = Store
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x5421, true); // Mod date
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, data);
    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  out.set(eocd, cursor);
  return out;
}

export function buildXlsxBytes(sheets: WorksheetSpec[]): Uint8Array {
  const safeSheets = sheets.map((s, idx) => ({
    name: (s.name || `Sheet${idx + 1}`).replace(/[\[\]:*?/\\]/g, "_").slice(0, 31),
    rows: s.rows,
  }));

  const enc = new TextEncoder();
  const entries: ZipEntryInput[] = [];

  const overrides = safeSheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    overrides +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const sheetNodes = safeSheets
    .map(
      (s, idx) =>
        `<sheet name="${escapeXml(s.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join("");

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${sheetNodes}</sheets>` +
    `</workbook>`;

  const workbookRels = safeSheets
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join("");

  const workbookRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    workbookRels +
    `</Relationships>`;

  entries.push({ name: "[Content_Types].xml", data: enc.encode(contentTypesXml) });
  entries.push({ name: "_rels/.rels", data: enc.encode(rootRelsXml) });
  entries.push({ name: "xl/workbook.xml", data: enc.encode(workbookXml) });
  entries.push({ name: "xl/_rels/workbook.xml.rels", data: enc.encode(workbookRelsXml) });

  for (let i = 0; i < safeSheets.length; i++) {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: enc.encode(encodeWorksheetXml(safeSheets[i].rows)),
    });
  }

  return buildStoreZip(entries);
}

export function buildPlayerStatsXlsxBytes(profile: PlayerProfileAnalysis): Uint8Array {
  const t = profile.totals;
  const f = profile.totals.ratingFactors;

  const summaryRows: CellValue[][] = [
    ["PRISM — Packet Replay Intel & Scrim Metrics · Stats Export"],
    ["Player", profile.focusIgn],
    ["Player ID", profile.focusPlayerId ?? ""],
    ["Maps Played", t.maps],
    ["Wins", t.wins],
    ["Losses", t.losses],
    ["Draws", t.draws],
    ["Win Rate (%)", t.winRatePct],
    ["Kills", t.kills],
    ["Deaths", t.deaths],
    ["Assists", t.assists],
    ["K/D", t.kd],
    ["Match Rating (1.00 = avg)", t.rating],
    ["Damage / Map", t.dmgPerMap],
    ["Weapon Damage Total", t.weaponDamage],
    ["Shots Hit / Map", t.shotsHitPerMap],
    ["Headshot % (of hits)", t.headshotPct],
    ["Trades", t.trades],
    ["Trades / Map", t.tradesPerMap],
    ["Avg Alive / Life (s)", t.avgAliveSecPerLife],
    [],
    ["9-Factor Rating Breakdown", "Multiplier (1.00 = Lobby Avg)"],
    ["Kills", f.kills],
    ["Damage", f.dmg],
    ["Survival", f.surv],
    ["Assists", f.assists],
    ["Trades", f.trades],
    ["Objective", f.obj],
    ["Opening Duels", f.open],
    ["Utility", f.util],
    ["Rotation Cuts", f.rot],
    [],
    ["You vs Lobbies", "Yours", "Lobby Avg", "Sample", "Gap"],
    ...profile.youVsLobbies.rows.map((r) => [`${r.label} (${r.unit})`, r.mine, r.lobby, r.sampleN, r.rawDiff ?? r.gap]),
  ];

  const byModeRows: CellValue[][] = [
    ["Mode", "Maps", "Wins", "Win Rate (%)", "Kills", "Deaths", "K/D", "Kills/Map", "Trades", "First Kills", "First Deaths"],
    ...profile.byMode.map((m) => [
      m.modeLabel,
      m.matches,
      m.wins,
      m.winRatePct,
      m.kills,
      m.deaths,
      m.kd,
      m.killsPerMap,
      m.trades,
      m.firstKills,
      m.firstDeaths,
    ]),
  ];

  const byMapRows: CellValue[][] = [
    ["Map", "Mode", "Maps", "Wins", "Win Rate (%)", "Kills", "Deaths", "K/D", "Kills/Map", "Trades", "First Kills", "First Deaths"],
    ...profile.byMap.map((m) => [
      m.mapName,
      m.mode,
      m.matches,
      m.wins,
      m.winRatePct,
      m.kills,
      m.deaths,
      m.kd,
      m.killsPerMap,
      m.trades,
      m.firstKills,
      m.firstDeaths,
    ]),
  ];

  const matchLogRows: CellValue[][] = [
    ["Date", "Map", "Mode", "Opponent", "Score", "Won", "Kills", "Deaths", "K/D", "Rating", "Trades", "Hill Sec"],
    ...profile.mapSeries.map((m) => [
      m.dateLabel,
      m.mapName,
      m.mode,
      m.opponent ?? "",
      m.scoreLabel,
      m.won ? "W" : "L",
      m.kills,
      m.deaths,
      m.kd,
      m.rating,
      m.trades,
      m.hillTimeSec,
    ]),
  ];

  return buildXlsxBytes([
    { name: "Summary", rows: summaryRows },
    { name: "By Mode", rows: byModeRows },
    { name: "By Map", rows: byMapRows },
    { name: "Match Log", rows: matchLogRows },
  ]);
}

export function downloadPlayerStatsXlsx(profile: PlayerProfileAnalysis, filename?: string): void {
  const bytes = buildPlayerStatsXlsxBytes(profile);
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download =
    filename ??
    `codm-my-stats-${(profile.focusIgn || "player").replace(/[^a-zA-Z0-9_-]+/g, "_")}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
