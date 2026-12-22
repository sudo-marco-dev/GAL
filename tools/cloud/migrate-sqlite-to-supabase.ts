import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { parseReplay, type MatchReplayV1 } from "@codm/replay-parser";
import { decodeCrepV1 } from "@codm/replay-parser/crep";
import {
  ANALYTICS_CACHE_SCHEMA_VERSION,
  computeReplayAnalyticsSnapshot,
  resolveReplayFocusTeam,
} from "../../apps/server/dist/services/analytics-cache.js";
import { buildReplaySummary } from "../../apps/server/dist/services/replay-ingest.js";
import { extractNormalizedMatchRows } from "../../apps/server/dist/services/replay-normalizer.js";
import {
  closeCloudConnections,
  getAdminSupabaseClient,
  getPgPool,
  normalizeMatchSessionId,
} from "../../apps/server/dist/services/supabase.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "../..");
const ENV_LOCAL = path.join(ROOT_DIR, ".env.local");
if (typeof process.loadEnvFile === "function" && fs.existsSync(ENV_LOCAL)) {
  process.loadEnvFile(ENV_LOCAL);
}

const ADMIN_EMAIL =
  process.argv.find((a) => a.startsWith("--admin-email="))?.slice("--admin-email=".length).trim() ||
  process.env.PRISM_ADMIN_EMAIL?.trim() ||
  "marcorye255@gmail.com";

const DB_PATH = path.resolve(ROOT_DIR, process.env.CODM_DB_PATH ?? "data/codm-analytics.db");
const TEAM_SLUG = "nerius-main-5";
const TEAM_NAME = "Nerius Main 5";
const TEAM_CLAN_TAG = "NER";
const REPLAYS_CREP_BUCKET = "replays-crep";
const EVENT_BATCH_SIZE = 400;

function toValidUuid(raw: string | null | undefined): string {
  if (raw && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) {
    return raw;
  }
  return crypto.randomUUID();
}

function loadLocalReplay(row: {
  crep_path: string | null;
  raw_path: string | null;
  parsed_json: string;
}): { replay: MatchReplayV1; crepBytes: Uint8Array | null } {
  if (row.crep_path && fs.existsSync(row.crep_path)) {
    const rawBytes = new Uint8Array(fs.readFileSync(row.crep_path));
    const replay = decodeCrepV1(rawBytes, (compressed) => new Uint8Array(zlib.gunzipSync(compressed)));
    return { replay, crepBytes: rawBytes };
  }
  if (row.raw_path && fs.existsSync(row.raw_path)) {
    const bin = new Uint8Array(fs.readFileSync(row.raw_path));
    return { replay: parseReplay(bin), crepBytes: null };
  }
  return { replay: JSON.parse(row.parsed_json) as MatchReplayV1, crepBytes: null };
}

async function ensureAdminUser(email: string): Promise<string> {
  const admin = getAdminSupabaseClient();
  const listRes = await admin.auth.admin.listUsers({ page: 1, perPage: 200 });
  const existing = listRes.data?.users?.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  let userId = existing?.id;

  if (!userId) {
    console.log(`Inviting admin user ${email}...`);
    const inv = await admin.auth.admin.inviteUserByEmail(email, {
      data: { full_name: "Marco (Nerius Admin)" },
    });
    if (inv.data?.user?.id) {
      userId = inv.data.user.id;
      console.log(`Invited ${email} (invite email sent by Supabase Auth).`);
    } else {
      console.warn(`inviteUserByEmail returned "${inv.error?.message}" — falling back to createUser(email_confirm: true).`);
      const created = await admin.auth.admin.createUser({
        email,
        email_confirm: true,
        user_metadata: { full_name: "Marco (Nerius Admin)" },
      });
      if (created.error || !created.data.user) {
        throw new Error(`Failed to provision admin user ${email}: ${created.error?.message}`);
      }
      userId = created.data.user.id;
      console.log(`Created confirmed user ${email} — use "Forgot password" or magic link to set password.`);
    }
  } else {
    console.log(`Found existing auth user ${email} (${userId}).`);
  }

  const sql = getPgPool();
  await sql`
    INSERT INTO public.profiles (id, email, display_name, is_platform_admin)
    VALUES (${userId}::uuid, ${email}, 'Marco', true)
    ON CONFLICT (id) DO UPDATE SET
      is_platform_admin = true,
      email = EXCLUDED.email
  `;
  return userId;
}

async function ensureNeriusTeam(adminUserId: string): Promise<string> {
  const admin = getAdminSupabaseClient();
  const existing = await admin.from("teams").select("id").eq("slug", TEAM_SLUG).maybeSingle();
  let teamId = existing.data?.id as string | undefined;

  if (!teamId) {
    const ins = await admin
      .from("teams")
      .insert({
        slug: TEAM_SLUG,
        name: TEAM_NAME,
        clan_tag: TEAM_CLAN_TAG,
        created_by: adminUserId,
      })
      .select("id")
      .single();
    if (ins.error || !ins.data) {
      throw new Error(`Failed to create ${TEAM_NAME}: ${ins.error?.message}`);
    }
    teamId = ins.data.id;
    console.log(`Created team "${TEAM_NAME}" (${teamId}).`);
  } else {
    console.log(`Found existing team "${TEAM_NAME}" (${teamId}).`);
  }

  await admin
    .from("team_members")
    .upsert({ team_id: teamId, user_id: adminUserId, role: "captain" }, { onConflict: "team_id,user_id" });

  await admin
    .from("profiles")
    .update({ default_team_id: teamId, is_platform_admin: true })
    .eq("id", adminUserId);

  return teamId;
}

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    throw new Error(`Local SQLite database not found: ${DB_PATH}`);
  }
  const sqlite = new DatabaseSync(DB_PATH);
  const admin = getAdminSupabaseClient();
  const sql = getPgPool();

  try {
    console.log(`\n=== PRISM Migration: SQLite -> Supabase (${TEAM_NAME}) ===`);
    const adminUserId = await ensureAdminUser(ADMIN_EMAIL);
    const teamId = await ensureNeriusTeam(adminUserId);

    // 1. Global Map Calibrations
    const cals = sqlite.prepare("SELECT * FROM map_calibrations").all() as Array<{
      map_id: string;
      mode: string;
      world_to_pixel_json: string;
      reflect_z: number;
      p1_json: string | null;
      p2_json: string | null;
      w1_json: string | null;
      w2_json: string | null;
      image_filename: string | null;
      notes: string | null;
      transform_json: string | null;
    }>;

    for (const c of cals) {
      const modeVal = ["svg", "local_image", "blueprint", "tactical", "ingame", "v1", "v2"].includes(c.mode)
        ? c.mode
        : "tactical";
      await sql`
        INSERT INTO public.global_map_calibrations (
          map_id, mode, world_to_pixel, reflect_z, p1, p2, w1, w2, transform, notes, updated_by
        ) VALUES (
          ${c.map_id},
          ${modeVal},
          ${sql.json(JSON.parse(c.world_to_pixel_json))},
          ${Boolean(c.reflect_z)},
          ${c.p1_json ? sql.json(JSON.parse(c.p1_json)) : null},
          ${c.p2_json ? sql.json(JSON.parse(c.p2_json)) : null},
          ${c.w1_json ? sql.json(JSON.parse(c.w1_json)) : null},
          ${c.w2_json ? sql.json(JSON.parse(c.w2_json)) : null},
          ${c.transform_json ? sql.json(JSON.parse(c.transform_json)) : null},
          ${c.notes ?? null},
          ${adminUserId}::uuid
        )
        ON CONFLICT (map_id) DO UPDATE SET
          mode = EXCLUDED.mode,
          world_to_pixel = EXCLUDED.world_to_pixel,
          reflect_z = EXCLUDED.reflect_z,
          p1 = EXCLUDED.p1,
          p2 = EXCLUDED.p2,
          w1 = EXCLUDED.w1,
          w2 = EXCLUDED.w2,
          transform = EXCLUDED.transform,
          notes = EXCLUDED.notes,
          updated_by = EXCLUDED.updated_by
      `;
    }
    console.log(`Migrated ${cals.length} global map calibration(s).`);

    // 2. Global Point Studio Geometry Settings (map_point_geometry:*)
    const pgRows = sqlite
      .prepare("SELECT key, value_json FROM app_settings WHERE key LIKE 'map_point_geometry:%'")
      .all() as Array<{ key: string; value_json: string }>;
    for (const r of pgRows) {
      await sql`
        INSERT INTO public.platform_settings (key, value_json)
        VALUES (${r.key}, ${sql.json(JSON.parse(r.value_json))})
        ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json
      `;
    }
    console.log(`Migrated ${pgRows.length} point studio geometry setting(s).`);

    // 3. Team Rosters
    const rosters = sqlite.prepare("SELECT * FROM team_rosters").all() as Array<{
      id: string;
      name: string;
      anchor_player_id: string | null;
      member_ids_json: string;
      is_default: number;
    }>;
    let defaultRosterId: string | null = null;
    for (const r of rosters) {
      const rid = toValidUuid(r.id);
      const memberIds = JSON.parse(r.member_ids_json || "[]") as string[];
      if (r.is_default === 1) defaultRosterId = rid;
      await sql`
        INSERT INTO public.team_rosters (id, team_id, name, anchor_player_id, member_ids, is_default)
        VALUES (${rid}::uuid, ${teamId}::uuid, ${r.name}, ${r.anchor_player_id ?? null}, ${memberIds}, ${r.is_default === 1})
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          anchor_player_id = EXCLUDED.anchor_player_id,
          member_ids = EXCLUDED.member_ids,
          is_default = EXCLUDED.is_default
      `;
    }
    if (defaultRosterId) {
      await admin.from("teams").update({ default_roster_id: defaultRosterId }).eq("id", teamId);
    }
    console.log(`Migrated ${rosters.length} team roster(s).`);

    // 4. Objectives
    const objectives = sqlite.prepare("SELECT * FROM objectives").all() as Array<{
      id: string;
      title: string;
      metric_key: string;
      target_value: number;
      comparator: string;
      scope_mode: string;
      notes: string | null;
      active: number;
    }>;
    for (const o of objectives) {
      const oid = toValidUuid(o.id);
      await sql`
        INSERT INTO public.objectives (id, team_id, user_id, title, metric_key, target_value, comparator, scope_mode, notes, active)
        VALUES (
          ${oid}::uuid,
          ${teamId}::uuid,
          ${adminUserId}::uuid,
          ${o.title},
          ${o.metric_key},
          ${o.target_value},
          ${o.comparator === "gte" ? "gte" : "lte"},
          ${["all", "hardpoint", "snd", "control"].includes(o.scope_mode) ? o.scope_mode : "all"},
          ${o.notes ?? null},
          ${o.active === 1}
        )
        ON CONFLICT (id) DO NOTHING
      `;
    }
    console.log(`Migrated ${objectives.length} objective(s).`);

    // 5. Callouts
    const callouts = sqlite.prepare("SELECT * FROM callouts").all() as Array<{
      id: string;
      map_id: string;
      name: string;
      x: number;
      z: number;
      color: string | null;
    }>;
    for (const co of callouts) {
      const cid = toValidUuid(co.id);
      await sql`
        INSERT INTO public.callouts (id, team_id, map_id, name, x, z, color, created_by)
        VALUES (${cid}::uuid, ${teamId}::uuid, ${co.map_id}, ${co.name}, ${co.x}, ${co.z}, ${co.color ?? null}, ${adminUserId}::uuid)
        ON CONFLICT (id) DO NOTHING
      `;
    }
    console.log(`Migrated ${callouts.length} callout(s).`);

    // 6. All 44 Replays (.crep -> Storage + normalized Postgres tables)
    const replays = sqlite.prepare("SELECT * FROM replays ORDER BY recorded_at ASC").all() as Array<{
      id: string;
      sha256: string;
      filename: string;
      raw_path: string | null;
      crep_path: string | null;
      region: string;
      package_name: string | null;
      match_session_id: string;
      recorded_at: number;
      map_id: number;
      map_name: string;
      mode: string;
      room_type: string | null;
      duration_ms: number;
      score_team0: number;
      score_team1: number;
      team_tag: string | null;
      notes: string | null;
      parsed_json: string;
      created_at: number;
    }>;

    let migrated = 0;
    let skipped = 0;

    for (const r of replays) {
      const matchId = toValidUuid(r.id);
      const canonicalSessionId = normalizeMatchSessionId(r.match_session_id, r.sha256);

      const existsCheck = await sql<Array<{ id: string }>>`
        SELECT id FROM public.matches
        WHERE team_id = ${teamId}::uuid AND match_session_id = ${canonicalSessionId}
        LIMIT 1
      `;
      if (existsCheck.length > 0) {
        skipped += 1;
        continue;
      }

      const { replay, crepBytes } = loadLocalReplay(r);
      const crepStoragePath = `${teamId}/${matchId}.crep`;

      if (!crepBytes) {
        throw new Error(`Missing .crep bytes for replay ${r.id} (${r.filename})`);
      }

      const { error: upErr } = await admin.storage
        .from(REPLAYS_CREP_BUCKET)
        .upload(crepStoragePath, crepBytes, {
          contentType: "application/octet-stream",
          upsert: true,
        });
      if (upErr) {
        throw new Error(`Storage upload failed for ${crepStoragePath}: ${upErr.message}`);
      }

      const snapshot = computeReplayAnalyticsSnapshot(replay);
      const normalized = extractNormalizedMatchRows(teamId, matchId, replay, snapshot);
      const focusTeam = resolveReplayFocusTeam(replay);
      const summary = buildReplaySummary(matchId, r.sha256, r.filename, replay, {
        packageName: r.package_name,
        scrimId: null,
        teamTag: r.team_tag ?? TEAM_CLAN_TAG,
        notes: r.notes,
        createdAt: r.created_at,
      });
      summary.focusTeam = focusTeam;

      await sql.begin(async (tx) => {
        await tx`SELECT public.acquire_match_ingest_lock(${teamId}::uuid, ${canonicalSessionId})`;

        await tx`
          INSERT INTO public.matches (
            id, team_id, scrim_id, match_session_id, primary_sha256, filename,
            crep_storage_path, crep_version, region, package_name, recorded_at,
            map_id, map_name, mode, room_type, has_rules, live_start_ms,
            duration_ms, score_team0, score_team1, focus_team, team_tag,
            pov_count, pov_player_uids, notes, forensics_json, summary_json,
            analytics_schema_version, analytics_json, uploaded_by
          ) VALUES (
            ${matchId}::uuid,
            ${teamId}::uuid,
            NULL,
            ${canonicalSessionId},
            ${r.sha256},
            ${r.filename},
            ${crepStoragePath},
            1,
            ${replay.meta.region === "global" ? "global" : "garena"},
            ${r.package_name ?? null},
            ${Math.round(r.recorded_at || replay.meta.recordedAt || Date.now())},
            ${Math.round(r.map_id)},
            ${r.map_name},
            ${["hardpoint", "snd", "control", "training", "unknown"].includes(r.mode) ? r.mode : "unknown"},
            ${r.room_type === "ranked" || r.room_type === "training" ? r.room_type : "custom"},
            ${Boolean(replay.meta.hasRules)},
            ${Math.max(0, Math.round(replay.meta.liveStartMs ?? 0))},
            ${Math.max(0, Math.round(r.duration_ms))},
            ${Math.round(r.score_team0)},
            ${Math.round(r.score_team1)},
            ${focusTeam},
            ${r.team_tag ?? TEAM_CLAN_TAG},
            1,
            ${replay.meta.povPlayerIds},
            ${r.notes ?? null},
            ${replay.forensics ? tx.json(replay.forensics as never) : null},
            ${tx.json(summary as never)},
            ${ANALYTICS_CACHE_SCHEMA_VERSION},
            ${tx.json(snapshot as never)},
            ${adminUserId}::uuid
          )
        `;

        await tx`
          INSERT INTO public.match_povs (match_id, team_id, sha256, filename, pov_player_uid, uploaded_by)
          VALUES (${matchId}::uuid, ${teamId}::uuid, ${r.sha256}, ${r.filename}, ${replay.meta.povPlayerIds[0] ?? null}, ${adminUserId}::uuid)
          ON CONFLICT ON CONSTRAINT uq_match_povs_team_sha256 DO NOTHING
        `;

        if (normalized.players.length > 0) {
          await tx`INSERT INTO public.match_players ${tx(normalized.players as never)}`;
        }
        if (normalized.playerWeapons.length > 0) {
          await tx`INSERT INTO public.match_player_weapons ${tx(normalized.playerWeapons as never)}`;
        }
        if (normalized.rounds.length > 0) {
          await tx`INSERT INTO public.match_rounds ${tx(normalized.rounds as never)}`;
        }
        for (let i = 0; i < normalized.events.length; i += EVENT_BATCH_SIZE) {
          const chunk = normalized.events.slice(i, i + EVENT_BATCH_SIZE);
          await tx`INSERT INTO public.match_events ${tx(chunk as never)}`;
        }
      });

      migrated += 1;
      if (migrated % 10 === 0 || migrated + skipped === replays.length) {
        console.log(`Progress: ${migrated} migrated, ${skipped} skipped / ${replays.length} total`);
      }
    }

    // 7. Create a reusable Player invite code for Nerius Main 5 teammates if none exist
    const existingInv = await admin
      .from("team_invites")
      .select("code")
      .eq("team_id", teamId)
      .eq("revoked", false)
      .limit(1);
    let inviteCode = existingInv.data?.[0]?.code as string | undefined;
    if (!inviteCode) {
      inviteCode = `NER-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      await admin.from("team_invites").insert({
        team_id: teamId,
        code: inviteCode,
        role: "player",
        max_uses: 10,
        created_by: adminUserId,
      });
    }

    console.log(`\n=== Migration Complete ===`);
    console.log(`Admin: ${ADMIN_EMAIL} (${adminUserId}, is_platform_admin=true)`);
    console.log(`Team: ${TEAM_NAME} (${teamId})`);
    console.log(`Matches migrated: ${migrated}, skipped existing: ${skipped}`);
    console.log(`Active teammate invite code: ${inviteCode}`);
  } finally {
    sqlite.close();
    await closeCloudConnections();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
