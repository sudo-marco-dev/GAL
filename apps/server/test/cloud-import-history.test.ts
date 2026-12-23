import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const insertedAuditLogs: Array<Record<string, unknown>> = [];
let mockUser = {
  userId: "11111111-1111-4111-8111-111111111111",
  email: "player@team.gg",
  jwt: "tok",
  isPlatformAdmin: false,
};
let mockRole = "player";

const TEAM_ID = "22222222-2222-4222-8222-222222222222";
const MATCH_ID = "33333333-3333-4333-8333-333333333333";
const BATCH_ID = "44444444-4444-4444-8444-444444444444";

const SAMPLE_LOG = {
  id: "55555555-5555-4555-8555-555555555555",
  team_id: TEAM_ID,
  actor_user_id: mockUser.userId,
  actor_name: "V0ID",
  actor_email: "secret-member@team.gg",
  actor_role: "captain",
  action: "replay.import",
  entity_type: "replay",
  entity_id: MATCH_ID,
  summary: "Imported Combine (HARDPOINT) from combine.bin",
  metadata_json: { batchId: BATCH_ID, filename: "combine.bin" },
  created_at: "2026-12-23T14:00:00.000Z",
};

function makeBuilder(table: string) {
  const filters: Record<string, unknown> = {};
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return builder;
    },
    in: () => builder,
    like: () => builder,
    or: () => builder,
    contains: () => builder,
    order: () => builder,
    range: () => builder,
    limit: () => builder,
    insert: async (row: Record<string, unknown>) => {
      if (table === "team_audit_logs") insertedAuditLogs.push(row);
      return { error: null };
    },
    maybeSingle: async () => {
      if (table === "team_members") {
        return { data: mockUser.isPlatformAdmin ? null : { role: mockRole }, error: null };
      }
      if (table === "profiles") {
        return { data: { display_name: "V0ID", email: mockUser.email }, error: null };
      }
      return { data: null, error: null };
    },
    then: (resolve: (val: unknown) => void) => {
      if (table === "team_audit_logs") {
        resolve({ data: [SAMPLE_LOG], count: 1, error: null });
        return;
      }
      if (table === "match_povs") {
        resolve({
          data: [{ sha256: "a".repeat(64), match_id: MATCH_ID }],
          error: null,
        });
        return;
      }
      resolve({ data: [], count: 0, error: null });
    },
  };
  return builder;
}

const mockAdmin = {
  from: (table: string) => makeBuilder(table),
  storage: {
    from: () => ({
      createSignedUploadUrl: async () => ({
        data: { signedUrl: "https://example.com/upload", token: "tok" },
        error: null,
      }),
    }),
  },
};

vi.mock("../src/services/supabase.js", () => ({
  isCloudSupabaseEnabled: () => true,
  verifySupabaseRequestUser: async () => mockUser,
  getAdminSupabaseClient: () => mockAdmin,
  getPgPool: () => {
    throw new Error("unused");
  },
  normalizeMatchSessionId: (s: string, h: string) => s || `sha256:${h}`,
}));

import { cloudCompatRoutes } from "../src/routes/cloud-compat.js";
import { cloudReplaysRoutes } from "../src/routes/cloud-replays.js";
import { teamsRoutes } from "../src/routes/teams.js";

describe("cloud import history, duplicate logging, and admin-only email redaction", () => {
  beforeEach(() => {
    insertedAuditLogs.length = 0;
    mockUser = {
      userId: "11111111-1111-4111-8111-111111111111",
      email: "player@team.gg",
      jwt: "tok",
      isPlatformAdmin: false,
    };
    mockRole = "player";
  });

  it("allows players to read replay import-history with emails redacted, and shows emails only to Platform Admins", async () => {
    const app = Fastify();
    await app.register(cloudCompatRoutes);
    await app.register(teamsRoutes);
    await app.ready();

    // 1. Player sees import-history, NO email
    const playerRes = await app.inject({
      method: "GET",
      url: "/api/replays/import-history",
      headers: { authorization: "Bearer tok", "x-team-id": TEAM_ID },
    });
    expect(playerRes.statusCode).toBe(200);
    expect(playerRes.json().logs[0].actorEmail).toBeNull();
    expect(playerRes.json().logs[0].actorName).toBe("V0ID");

    // 2. Captain sees import-history AND full audit-logs, still NO email
    mockRole = "captain";
    const capHistory = await app.inject({
      method: "GET",
      url: "/api/replays/import-history",
      headers: { authorization: "Bearer tok", "x-team-id": TEAM_ID },
    });
    expect(capHistory.statusCode).toBe(200);
    expect(capHistory.json().logs[0].actorEmail).toBeNull();

    const capAudit = await app.inject({
      method: "GET",
      url: `/api/teams/${TEAM_ID}/audit-logs`,
      headers: { authorization: "Bearer tok" },
    });
    expect(capAudit.statusCode).toBe(200);
    expect(capAudit.json().logs[0].actorEmail).toBeNull();

    // 3. Platform Admin sees emails in both endpoints
    mockUser = { ...mockUser, isPlatformAdmin: true };
    const admHistory = await app.inject({
      method: "GET",
      url: "/api/replays/import-history",
      headers: { authorization: "Bearer tok", "x-team-id": TEAM_ID },
    });
    expect(admHistory.statusCode).toBe(200);
    expect(admHistory.json().logs[0].actorEmail).toBe("secret-member@team.gg");

    const admAudit = await app.inject({
      method: "GET",
      url: `/api/teams/${TEAM_ID}/audit-logs`,
      headers: { authorization: "Bearer tok" },
    });
    expect(admAudit.statusCode).toBe(200);
    expect(admAudit.json().logs[0].actorEmail).toBe("secret-member@team.gg");

    await app.close();
  });

  it("logs replay.duplicate with batchId and stage=precheck during upload-urls deduplication", async () => {
    const app = Fastify();
    await app.register(cloudReplaysRoutes);
    await app.ready();

    const res = await app.inject({
      method: "POST",
      url: "/api/cloud/replays/upload-urls",
      headers: { authorization: "Bearer tok", "x-team-id": TEAM_ID },
      payload: {
        batchId: BATCH_ID,
        files: [{ filename: "dup_match.bin", sha256: "a".repeat(64), sizeBytes: 1024 }],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().batchId).toBe(BATCH_ID);
    expect(res.json().uploads[0].duplicate).toBe(true);

    expect(insertedAuditLogs).toHaveLength(1);
    expect(insertedAuditLogs[0].action).toBe("replay.duplicate");
    expect(insertedAuditLogs[0].entity_type).toBe("replay");
    expect(insertedAuditLogs[0].metadata_json).toMatchObject({
      batchId: BATCH_ID,
      filename: "dup_match.bin",
      stage: "precheck",
    });

    await app.close();
  });
});
