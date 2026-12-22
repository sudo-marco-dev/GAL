import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeCloudConnections,
  getAdminSupabaseClient,
  getCloudConfig,
} from "../src/services/supabase.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvLocal = path.resolve(__dirname, "../../..", ".env.local");
if (typeof process.loadEnvFile === "function" && fs.existsSync(rootEnvLocal)) {
  process.loadEnvFile(rootEnvLocal);
}

const HAS_CLOUD_ENV = Boolean(
  process.env.SUPABASE_URL &&
    process.env.SUPABASE_ANON_KEY &&
    process.env.SUPABASE_SERVICE_ROLE_KEY,
);

describe.skipIf(!HAS_CLOUD_ENV)("PRISM Multi-Team RLS & Privilege Isolation (live Supabase)", () => {
  const tag = crypto.randomBytes(4).toString("hex");
  const userAEmail = `prism-rls-a-${tag}@example.test`;
  const userBEmail = `prism-rls-b-${tag}@example.test`;
  const tempPassword = `Pr!sm-${crypto.randomBytes(12).toString("hex")}`;

  let userAId = "";
  let userBId = "";
  let teamAId = "";
  let teamBId = "";
  let matchAId = "";
  let crepPathA = "";
  let inviteCodeB = "";

  beforeAll(async () => {
    const admin = getAdminSupabaseClient();

    const [ua, ub, ta, tb] = await Promise.all([
      admin.auth.admin.createUser({
        email: userAEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: { full_name: "RLS Player A" },
      }),
      admin.auth.admin.createUser({
        email: userBEmail,
        password: tempPassword,
        email_confirm: true,
        user_metadata: { full_name: "RLS Player B" },
      }),
      admin
        .from("teams")
        .insert({ name: `RLS Team Alpha ${tag}`, slug: `rls-a-${tag}`, clan_tag: "ALPH" })
        .select("id")
        .single(),
      admin
        .from("teams")
        .insert({ name: `RLS Team Bravo ${tag}`, slug: `rls-b-${tag}`, clan_tag: "BRVO" })
        .select("id")
        .single(),
    ]);

    if (ua.error || !ua.data.user) throw new Error(`Create user A failed: ${ua.error?.message}`);
    if (ub.error || !ub.data.user) throw new Error(`Create user B failed: ${ub.error?.message}`);
    if (ta.error || !ta.data) throw new Error(`Create team A failed: ${ta.error?.message}`);
    if (tb.error || !tb.data) throw new Error(`Create team B failed: ${tb.error?.message}`);

    userAId = ua.data.user.id;
    userBId = ub.data.user.id;
    teamAId = ta.data.id;
    teamBId = tb.data.id;
    inviteCodeB = `BRVO-${tag.toUpperCase()}`;

    await Promise.all([
      admin.from("team_members").insert({ team_id: teamAId, user_id: userAId, role: "player" }),
      admin.from("team_invites").insert({
        team_id: teamBId,
        code: inviteCodeB,
        role: "player",
        max_uses: 1,
      }),
    ]);

    matchAId = crypto.randomUUID();
    crepPathA = `${teamAId}/${matchAId}.crep`;
    await admin.storage
      .from("replays-crep")
      .upload(crepPathA, new Uint8Array([0x43, 0x52, 0x45, 0x50]), {
        contentType: "application/octet-stream",
        upsert: true,
      });

    const { error: mErr } = await admin.from("matches").insert({
      id: matchAId,
      team_id: teamAId,
      match_session_id: `rls-sess-${tag}`,
      primary_sha256: crypto.randomBytes(32).toString("hex"),
      filename: "secret_scrim.bin",
      crep_storage_path: crepPathA,
      region: "garena",
      recorded_at: Date.now(),
      map_id: 269549592,
      map_name: "Summit",
      mode: "hardpoint",
      room_type: "custom",
      duration_ms: 10000,
      score_team0: 250,
      score_team1: 120,
      summary_json: { id: matchAId },
    });
    if (mErr) throw new Error(`Insert match A failed: ${mErr.message}`);

    await admin.from("match_players").insert({
      match_id: matchAId,
      team_id: teamAId,
      player_uid: "secret_uid_1",
      ign: "AlphaStar",
      team_slot: 0,
      kills: 25,
      deaths: 10,
      shots_hit: 100,
      headshots: 30,
      headshot_pct: 30,
    });
  }, 30_000);

  afterAll(async () => {
    const admin = getAdminSupabaseClient();
    if (crepPathA) {
      await admin.storage.from("replays-crep").remove([crepPathA]).catch(() => {});
    }
    if (teamAId) await admin.from("teams").delete().eq("id", teamAId);
    if (teamBId) await admin.from("teams").delete().eq("id", teamBId);
    if (userAId) await admin.auth.admin.deleteUser(userAId).catch(() => {});
    if (userBId) await admin.auth.admin.deleteUser(userBId).catch(() => {});
    await closeCloudConnections();
  }, 30_000);

  it(
    "enforces strict team isolation, storage RLS, invite RPC, and privilege escalation blocks",
    async () => {
      const cfg = getCloudConfig()!;
      const clientA = createClient(cfg.supabaseUrl, cfg.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const clientB = createClient(cfg.supabaseUrl, cfg.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const anonClient = createClient(cfg.supabaseUrl, cfg.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const [sigA, sigB] = await Promise.all([
        clientA.auth.signInWithPassword({ email: userAEmail, password: tempPassword }),
        clientB.auth.signInWithPassword({ email: userBEmail, password: tempPassword }),
      ]);
      expect(sigA.error).toBeNull();
      expect(sigB.error).toBeNull();

      // 1. User B redeems invite code to join Team Bravo via RPC
      const redeem = await clientB.rpc("redeem_team_invite", { invite_code: inviteCodeB });
      expect(redeem.error).toBeNull();
      expect(redeem.data?.[0]?.team_id).toBe(teamBId);

      // 2. User A sees Team Alpha match & player stats
      const aMatches = await clientA.from("matches").select("id").eq("id", matchAId);
      expect(aMatches.data?.length).toBe(1);
      const aPlayers = await clientA.from("match_players").select("ign, headshot_pct").eq("match_id", matchAId);
      expect(aPlayers.data?.length).toBe(1);

      // 3. User B (Team Bravo) gets ZERO rows from Team Alpha
      const bMatches = await clientB.from("matches").select("id").eq("id", matchAId);
      expect(bMatches.data ?? []).toHaveLength(0);
      const bPlayers = await clientB.from("match_players").select("ign").eq("match_id", matchAId);
      expect(bPlayers.data ?? []).toHaveLength(0);
      const bTeams = await clientB.from("teams").select("id").eq("id", teamAId);
      expect(bTeams.data ?? []).toHaveLength(0);

      // 4. Storage RLS: User A can download Team Alpha .crep, User B cannot
      const aCrep = await clientA.storage.from("replays-crep").download(crepPathA);
      expect(aCrep.error).toBeNull();
      const bCrep = await clientB.storage.from("replays-crep").download(crepPathA);
      expect(bCrep.error).not.toBeNull();

      // 5. Player role cannot DELETE matches or mutate global_map_calibrations
      await clientA.from("matches").delete().eq("id", matchAId);
      const stillThere = await clientA.from("matches").select("id").eq("id", matchAId);
      expect(stillThere.data?.length).toBe(1);

      const calMut = await clientA.from("global_map_calibrations").insert({
        map_id: `unauthorized-${tag}`,
        world_to_pixel: {},
      });
      expect(calMut.error).not.toBeNull();

      // 6. Trigger blocks self-promotion to is_platform_admin
      const escAttempt = await clientA
        .from("profiles")
        .update({ is_platform_admin: true })
        .eq("id", userAId);
      expect(escAttempt.error).not.toBeNull();

      // 7. Unauthenticated anon client is blocked completely
      const anonMatches = await anonClient.from("matches").select("id");
      expect(anonMatches.error).not.toBeNull();
    },
    45_000,
  );
});
