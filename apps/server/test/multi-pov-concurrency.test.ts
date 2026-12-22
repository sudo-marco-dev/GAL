import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { MatchReplayV1 } from "@codm/replay-parser";
import { ingestRawBufferToTeam, REPLAYS_CREP_BUCKET } from "../src/services/cloud-ingest.js";
import { closeCloudConnections, getAdminSupabaseClient, getPgPool } from "../src/services/supabase.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvLocal = path.resolve(__dirname, "../../..", ".env.local");
if (typeof process.loadEnvFile === "function" && fs.existsSync(rootEnvLocal)) {
  process.loadEnvFile(rootEnvLocal);
}

const HAS_CLOUD_ENV = Boolean(
  process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.DATABASE_URL,
);

function buildSyntheticPovReplay(sessionId: string, povIdx: number): MatchReplayV1 {
  const players = Array.from({ length: 10 }, (_, i) => ({
    id: `uid_${i + 1}`,
    entityId: i + 1,
    ign: `NER_Player${i + 1}`,
    team: (i < 5 ? 0 : 1) as 0 | 1,
    slot: i % 5,
    isBot: false,
    isSpectator: false,
    isPov: i === povIdx,
    weaponLoadouts: [10101],
    stats: {
      kills: i === 0 ? 10 : 2,
      deaths: i === 5 ? 10 : 2,
      assists: 1,
      score: 1200,
      damage: 1000,
      objectiveTicks: i < 5 ? 30 : 10,
    },
    profile: {
      accountBind: "garena" as const,
      deviceModel: "Xiaomi 2312DRA50G",
      osVersion: "Android OS 16",
      ispCarrier: "SMART",
      networkType: "WiFi",
      avgPingMs: 32 + povIdx,
      maxPingMs: 58,
    },
  }));

  const events: MatchReplayV1["events"] = [
    {
      tMs: 1000,
      type: "round_start",
      data: { roundIndex: 0 },
    },
    {
      tMs: 5000,
      type: "damage",
      actorId: "uid_1",
      targetId: "uid_6",
      weaponId: 10101,
      team: 0,
      x: 10,
      y: 0,
      z: 10,
      data: { damage: 45, hitboxZone: 1, headshot: true },
    },
    {
      tMs: 5150,
      type: "kill",
      actorId: "uid_1",
      targetId: "uid_6",
      weaponId: 10101,
      team: 0,
      x: 10,
      y: 0,
      z: 10,
      data: { distanceM: 12 },
    },
  ];

  // Add one unique utility throw only observed in this teammate's POV
  events.push({
    tMs: 9000 + povIdx * 1000,
    type: "utility_use",
    actorId: `uid_${povIdx + 1}`,
    weaponId: 30101,
    team: 0,
    x: 20 + povIdx,
    y: 0,
    z: 15,
    data: { objectId: 700 + povIdx, kind: "smoke" },
  });

  const ticks = Array.from({ length: 20 }, (_, t) => ({
    tMs: t * 1000,
    entities: players.map((p, i) => ({
      playerId: p.id,
      x: i * 2 + (t % 3),
      y: 0,
      z: i * 1.5,
      yawDeg: 90,
      hp: 100,
      alive: true,
    })),
  }));

  return {
    schemaVersion: 1,
    parserPlugin: "garena-v1",
    meta: {
      replayHash: crypto.randomBytes(32).toString("hex"),
      matchSessionId: sessionId,
      region: "garena",
      recordedAt: Date.now(),
      mapId: 269549592,
      mapName: "Summit",
      mode: "hardpoint",
      roomType: "custom",
      hasRules: true,
      liveStartMs: 0,
      durationMs: 20_000,
      finalScore: [250, 180],
      povPlayerIds: [`uid_${povIdx + 1}`],
      formatVersion: 5002,
      bounds: { minX: -50, maxX: 50, minZ: -50, maxZ: 50 },
    },
    players,
    ticks,
    events,
    rounds: [
      {
        index: 0,
        label: "P1",
        startMs: 0,
        endMs: 20_000,
        hillIndex: 0,
        scoreAfter: [250, 180],
      },
    ],
  };
}

describe.skipIf(!HAS_CLOUD_ENV)("PRISM concurrent 5-POV multi-upload lock test (live Supabase)", () => {
  let tempTeamId = "";
  const sessionId = `race-test-${crypto.randomUUID()}`;
  const createdCrepPaths: string[] = [];

  beforeAll(async () => {
    const admin = getAdminSupabaseClient();
    const slug = `race-${crypto.randomBytes(4).toString("hex")}`;
    const { data, error } = await admin
      .from("teams")
      .insert({ name: "PRISM Race Test Team", slug, clan_tag: "TEST" })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(`Failed to create temp test team: ${error?.message}`);
    }
    tempTeamId = data.id;
  }, 30_000);

  afterAll(async () => {
    const admin = getAdminSupabaseClient();
    if (createdCrepPaths.length > 0) {
      await admin.storage.from(REPLAYS_CREP_BUCKET).remove(createdCrepPaths).catch(() => {});
    }
    if (tempTeamId) {
      await admin.from("teams").delete().eq("id", tempTeamId);
    }
    await closeCloudConnections();
  }, 30_000);

  it(
    "serializes 5 simultaneous teammate POV uploads into ONE match row and ONE .crep with zero double counts",
    async () => {
      const results = await Promise.all(
        [0, 1, 2, 3, 4].map((povIdx) => {
          const replay = buildSyntheticPovReplay(sessionId, povIdx);
          const fakeBuf = new Uint8Array(Buffer.from(`pov-${sessionId}-${povIdx}`, "utf8"));
          return ingestRawBufferToTeam({
            teamId: tempTeamId,
            buffer: fakeBuf,
            filename: `summit_pov_${povIdx + 1}.bin`,
            preParsedReplay: replay,
          });
        }),
      );

      for (const r of results) {
        if (!createdCrepPaths.includes(r.crepStoragePath)) {
          createdCrepPaths.push(r.crepStoragePath);
        }
        expect(r.duplicate).toBe(false);
      }

      const uniqueMatchIds = new Set(results.map((r) => r.matchId));
      expect(uniqueMatchIds.size).toBe(1);
      const matchId = results[0].matchId;

      const sql = getPgPool();
      const [matchCnt] = await sql<Array<{ cnt: number }>>`
        SELECT count(*)::int AS cnt
        FROM public.matches
        WHERE team_id = ${tempTeamId}::uuid AND match_session_id = ${sessionId}
      `;
      expect(matchCnt.cnt).toBe(1);

      const [matchRow] = await sql<
        Array<{ crep_version: number; pov_count: number; pov_player_uids: string[] }>
      >`
        SELECT crep_version, pov_count, pov_player_uids
        FROM public.matches
        WHERE id = ${matchId}::uuid
      `;
      expect(matchRow.crep_version).toBe(5);
      expect(matchRow.pov_count).toBe(5);
      expect(new Set(matchRow.pov_player_uids).size).toBe(5);

      const [povCnt] = await sql<Array<{ cnt: number }>>`
        SELECT count(*)::int AS cnt FROM public.match_povs WHERE match_id = ${matchId}::uuid
      `;
      expect(povCnt.cnt).toBe(5);

      const [playerAgg] = await sql<
        Array<{ player_cnt: number; total_kills: number; total_headshots: number }>
      >`
        SELECT
          count(*)::int AS player_cnt,
          sum(kills)::int AS total_kills,
          sum(headshots)::int AS total_headshots
        FROM public.match_players
        WHERE match_id = ${matchId}::uuid
      `;
      expect(playerAgg.player_cnt).toBe(10);
      expect(playerAgg.total_kills).toBe(28); // 10 + 9*2 — ZERO double counting!
      expect(playerAgg.total_headshots).toBe(1);

      const [killEvtCnt] = await sql<Array<{ cnt: number }>>`
        SELECT count(*)::int AS cnt
        FROM public.match_events
        WHERE match_id = ${matchId}::uuid AND event_type = 'kill'
      `;
      expect(killEvtCnt.cnt).toBe(1);

      const [utilEvtCnt] = await sql<Array<{ cnt: number }>>`
        SELECT count(*)::int AS cnt
        FROM public.match_events
        WHERE match_id = ${matchId}::uuid AND event_type = 'utility_use'
      `;
      expect(utilEvtCnt.cnt).toBe(5);

      // Re-uploading the exact same POV #1 buffer must be an instant idempotent duplicate
      const dupBuf = new Uint8Array(Buffer.from(`pov-${sessionId}-0`, "utf8"));
      const dupRes = await ingestRawBufferToTeam({
        teamId: tempTeamId,
        buffer: dupBuf,
        filename: "summit_pov_1.bin",
        preParsedReplay: buildSyntheticPovReplay(sessionId, 0),
      });
      expect(dupRes.duplicate).toBe(true);
      expect(dupRes.matchId).toBe(matchId);
    },
    60_000,
  );
});
