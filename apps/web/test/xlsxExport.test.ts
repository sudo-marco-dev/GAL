import { describe, expect, it } from "vitest";
import type { PlayerProfileAnalysis } from "@codm/analytics";
import { buildPlayerStatsXlsxBytes, buildXlsxBytes } from "../src/lib/xlsxExport";

function decodeAsciiZipNames(bytes: Uint8Array): string[] {
  const names: string[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos + 30 <= bytes.length) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameBytes = bytes.slice(pos + 30, pos + 30 + nameLen);
    names.push(new TextDecoder().decode(nameBytes));
    pos += 30 + nameLen + extraLen + compSize;
  }
  return names;
}

describe("xlsxExport", () => {
  it("builds a valid ZIP container with XML escaping and OOXML sheets", () => {
    const bytes = buildXlsxBytes([
      {
        name: "Test<Sheet>",
        rows: [
          ["Header & Co", "Numeric"],
          ["A < B > C", 42.5],
        ],
      },
    ]);

    // ZIP local file header PK\x03\x04 and EOCD signature PK\x05\x06
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);

    const names = decodeAsciiZipNames(bytes);
    expect(names).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/worksheets/sheet1.xml",
    ]);

    const xmlText = new TextDecoder().decode(bytes);
    expect(xmlText).toContain("Header &amp; Co");
    expect(xmlText).toContain("A &lt; B &gt; C");
    expect(xmlText).toContain("<v>42.5</v>");
  });

  it("exports 4 worksheets (Summary, By Mode, By Map, Match Log) for PlayerProfileAnalysis", () => {
    const profile: PlayerProfileAnalysis = {
      focusPlayerId: "p1",
      focusIgn: "AE V0ID RV",
      availablePlayers: [],
      totals: {
        maps: 2,
        wins: 2,
        losses: 0,
        draws: 0,
        winRatePct: 100,
        kills: 40,
        deaths: 20,
        kd: 2.0,
        assists: 8,
        rating: 1.32,
        ratingFactors: {
          kills: 1.25,
          dmg: 1.15,
          surv: 1.1,
          assists: 1.0,
          trades: 1.2,
          obj: 1.05,
          open: 1.3,
          util: 1.0,
          rot: 1.1,
        },
        killsPerMap: 20,
        teamKillSharePct: 24,
        trades: 6,
        tradesPerMap: 3,
        shotsHit: 180,
        shotsHitPerMap: 90,
        headshots: 36,
        headshotPct: 20,
        damage: 4800,
        weaponDamage: 4300,
        dmgPerMap: 2400,
        dmgPerHpMap: 2400,
        dmgPerKill: 120,
        shareOfTeamDamagePct: 22,
        avgAliveSecPerLife: 24.5,
      },
      teamRanks: {},
      standouts: { ready: false, minMaps: 5, strengths: [], toWorkOn: [], note: "" },
      youVsLobbies: {
        mapsCompared: 2,
        biggestGap: null,
        ahead: null,
        rows: [
          {
            key: "hs",
            label: "Headshot % (of hits)",
            group: "aim",
            sub: "test",
            unit: "%",
            hiBetter: true,
            mine: 20,
            lobby: 16,
            sampleN: 10,
            gap: 4,
          },
        ],
      },
      hardpointFunnel: null,
      roundModesFunnel: null,
      mapSeries: [
        {
          replayId: "r1",
          recordedAt: 1730000000000,
          dateLabel: "26/10",
          mapId: 269549592,
          mapName: "Takeoff",
          mode: "hardpoint",
          opponent: "Bravo",
          scoreLabel: "250-190",
          won: true,
          kills: 20,
          deaths: 10,
          kd: 2.0,
          rating: 1.32,
          trades: 3,
          hillTimeSec: 45,
        },
      ],
      byMode: [
        {
          mode: "hardpoint",
          modeLabel: "Hardpoint",
          matches: 2,
          wins: 2,
          winRatePct: 100,
          kills: 40,
          deaths: 20,
          kd: 2.0,
          killsPerMap: 20,
          trades: 6,
          firstKills: 3,
          firstDeaths: 1,
        },
      ],
      byMap: [
        {
          mapId: 269549592,
          mapName: "Takeoff",
          mode: "hardpoint",
          matches: 2,
          wins: 2,
          winRatePct: 100,
          kills: 40,
          deaths: 20,
          kd: 2.0,
          killsPerMap: 20,
          trades: 6,
          firstKills: 3,
          firstDeaths: 1,
        },
      ],
      weaponsAndEquipment: {
        categoryBars: [],
        perWeaponTable: [],
        lethalSummary: { throwsPerMap: 0, directPct: 0, pressurePct: 0, voidPct: 0, kills: 0 },
        tacticalSummary: { throwsPerMap: 0, directPct: 0, pressurePct: 0, voidPct: 0, stops: 0 },
        utilityItemTable: [],
        trophyStopsTotal: 0,
      },
      skillsAndStreaks: {
        skillUsesPerMap: 0,
        skillActivations: 0,
        killsPerSkillUse: 0,
        skillKills: 0,
        usefulSkillPct: 0,
        streaksPerMap: 0,
        streakActivations: 0,
        streakKills: 0,
        noGunDeathPct: 0,
        noGunCount: 0,
        noGunBreakdown: [],
      },
      fights: {
        shareOfTeamDamagePct: 22,
        dmgPerHpMap: 2400,
        dmgPerKill: 120,
        caughtSprintingPct: 10,
        lobbySprintPct: 15,
        diedAlonePct: 20,
        lobbyIsoPct: 25,
        duels: {
          "<10m": { wins: 5, losses: 3 },
          "10-25m": { wins: 10, losses: 5 },
          ">25m": { wins: 4, losses: 2 },
        },
      },
      progression: {
        metricKey: "match_rating",
        label: "Match Rating",
        unit: "",
        comparator: "gte",
        kind: "none",
        objectiveTitle: null,
        targetValue: null,
        beforeAvg: null,
        beforeCount: 0,
        afterAvg: null,
        afterCount: 0,
        confidence: "first_lead",
        points: [],
      },
      formOverTime: { ready: false, sessions: [], mentalSplits: [] },
      spotMap: null,
    };

    const bytes = buildPlayerStatsXlsxBytes(profile);
    const names = decodeAsciiZipNames(bytes);
    expect(names).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/workbook.xml",
      "xl/_rels/workbook.xml.rels",
      "xl/worksheets/sheet1.xml",
      "xl/worksheets/sheet2.xml",
      "xl/worksheets/sheet3.xml",
      "xl/worksheets/sheet4.xml",
    ]);
    const xml = new TextDecoder().decode(bytes);
    expect(xml).toContain('name="Summary"');
    expect(xml).toContain('name="By Mode"');
    expect(xml).toContain('name="By Map"');
    expect(xml).toContain('name="Match Log"');
    expect(xml).toContain("AE V0ID RV");
    expect(xml).toContain("Takeoff");
  });
});
