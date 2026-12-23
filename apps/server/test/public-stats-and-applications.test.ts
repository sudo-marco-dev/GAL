import { beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const TEAM_ID = "22222222-2222-4222-8222-222222222222";
const APP_ID = "77777777-7777-4777-8777-777777777777";
const CAPTAIN_ID = "88888888-8888-4888-8888-888888888888";
const APPLICANT_ID = "99999999-9999-4999-8999-999999999999";

let mockUser = {
  userId: APPLICANT_ID,
  email: "applicant-secret@team.gg",
  jwt: "tok",
  isPlatformAdmin: false,
};
let mockRole: "captain" | "coach" | "player" | null = null;
let mockPendingAppExists = false;
let mockAppStatus: "pending" | "approved" | "rejected" | "cancelled" = "pending";
const insertedAuditLogs: Array<Record<string, unknown>> = [];
const upsertedMembers: Array<Record<string, unknown>> = [];

function makeBuilder(table: string) {
  const eqFilters: Record<string, unknown> = {};
  let isUpdate = false;
  let updatePayload: Record<string, unknown> = {};

  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      eqFilters[col] = val;
      return builder;
    },
    in: () => builder,
    or: () => builder,
    order: () => builder,
    limit: () => builder,
    insert: (row: Record<string, unknown>) => {
      if (table === "team_audit_logs") {
        insertedAuditLogs.push(row);
        return Promise.resolve({ error: null });
      }
      if (table === "team_applications") {
        return {
          select: () => ({
            single: async () => ({
              data: {
                id: APP_ID,
                team_id: row.team_id,
                user_id: row.user_id,
                ign: row.ign,
                requested_role: row.requested_role,
                note: row.note,
                status: "pending",
                granted_role: null,
                decision_note: null,
                reviewed_by: null,
                reviewed_at: null,
                created_at: "2026-12-23T17:55:00.000Z",
                updated_at: "2026-12-23T17:55:00.000Z",
              },
              error: null,
            }),
          }),
        };
      }
      return Promise.resolve({ error: null });
    },
    upsert: async (row: Record<string, unknown>) => {
      if (table === "team_members") {
        upsertedMembers.push(row);
      }
      return { error: null };
    },
    update: (payload: Record<string, unknown>) => {
      isUpdate = true;
      updatePayload = payload;
      return builder;
    },
    maybeSingle: async () => {
      if (table === "teams") {
        return {
          data: { id: TEAM_ID, name: "Nerius Main 5", slug: "nerius-main-5", clan_tag: "NER" },
          error: null,
        };
      }
      if (table === "team_members") {
        if (mockUser.isPlatformAdmin || !mockRole) return { data: null, error: null };
        return { data: { role: mockRole }, error: null };
      }
      if (table === "profiles") {
        return { data: { display_name: "void", email: mockUser.email, default_team_id: TEAM_ID }, error: null };
      }
      if (table === "team_applications") {
        if (isUpdate) {
          if (eqFilters.status === "pending" && mockAppStatus !== "pending") {
            return { data: null, error: null };
          }
          mockAppStatus = (updatePayload.status as typeof mockAppStatus) ?? mockAppStatus;
          return {
            data: {
              id: APP_ID,
              team_id: TEAM_ID,
              user_id: APPLICANT_ID,
              ign: "NewFrag",
              requested_role: "player",
              note: "Main SMG",
              status: mockAppStatus,
              granted_role: (updatePayload.granted_role as string | null) ?? null,
              decision_note: (updatePayload.decision_note as string | null) ?? null,
              reviewed_by: (updatePayload.reviewed_by as string | null) ?? null,
              reviewed_at: (updatePayload.reviewed_at as string | null) ?? null,
              created_at: "2026-12-23T17:55:00.000Z",
              updated_at: "2026-12-23T17:56:00.000Z",
            },
            error: null,
          };
        }
        if (eqFilters.status === "pending") {
          return { data: mockPendingAppExists ? { id: APP_ID } : null, error: null };
        }
        return {
          data: {
            id: APP_ID,
            team_id: TEAM_ID,
            user_id: APPLICANT_ID,
            ign: "NewFrag",
            requested_role: "player",
            note: "Main SMG",
            status: mockAppStatus,
            granted_role: null,
            decision_note: null,
            reviewed_by: null,
            reviewed_at: null,
            created_at: "2026-12-23T17:55:00.000Z",
            updated_at: "2026-12-23T17:55:00.000Z",
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
    then: (resolve: (val: unknown) => void) => {
      if (table === "teams") {
        resolve({
          data: [{ id: TEAM_ID, name: "Nerius Main 5", slug: "nerius-main-5", clan_tag: "NER" }],
          error: null,
        });
        return;
      }
      if (table === "team_members") {
        resolve({
          data: [{ team_id: TEAM_ID, user_id: CAPTAIN_ID, role: "captain" }],
          error: null,
        });
        return;
      }
      if (table === "profiles") {
        resolve({
          data: [
            { id: CAPTAIN_ID, display_name: "void (prism dev)", email: "cap-secret@team.gg" },
            { id: APPLICANT_ID, display_name: "NewFrag", email: "applicant-secret@team.gg" },
          ],
          error: null,
        });
        return;
      }
      if (table === "team_applications") {
        resolve({
          data: [
            {
              id: APP_ID,
              team_id: TEAM_ID,
              user_id: APPLICANT_ID,
              ign: "NewFrag",
              requested_role: "player",
              note: "Main SMG",
              status: mockAppStatus,
              granted_role: null,
              decision_note: null,
              reviewed_by: null,
              reviewed_at: null,
              created_at: "2026-12-23T17:55:00.000Z",
              updated_at: "2026-12-23T17:55:00.000Z",
            },
          ],
          count: mockAppStatus === "pending" ? 1 : 0,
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
  rpc: async (fn: string) => {
    if (fn === "get_prism_public_stats") {
      return {
        data: {
          replaysImported: 42,
          teamsCount: 3,
          playersTracked: 128,
          teams: [
            { name: "Nerius Main 5", clanTag: "NER" },
            { name: "Lumi Squad", clanTag: "LUMI" },
          ],
        },
        error: null,
      };
    }
    return { data: null, error: null };
  },
  from: (table: string) => makeBuilder(table),
};

vi.mock("../src/services/supabase.js", () => ({
  isCloudSupabaseEnabled: () => true,
  verifySupabaseRequestUser: async () => mockUser,
  getAdminSupabaseClient: () => mockAdmin,
}));

import { publicStatsRoutes } from "../src/routes/public-stats.js";
import { teamApplicationsRoutes } from "../src/routes/team-applications.js";

describe("public stats and team applications routes", () => {
  beforeEach(() => {
    insertedAuditLogs.length = 0;
    upsertedMembers.length = 0;
    mockUser = {
      userId: APPLICANT_ID,
      email: "applicant-secret@team.gg",
      jwt: "tok",
      isPlatformAdmin: false,
    };
    mockRole = null;
    mockPendingAppExists = false;
    mockAppStatus = "pending";
  });

  it("serves cached public aggregate stats with team names and zero emails/UIDs", async () => {
    const app = Fastify();
    await app.register(publicStatsRoutes);
    await app.ready();

    const res = await app.inject({ method: "GET", url: "/api/public/stats" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toContain("s-maxage=60");
    const json = res.json();
    expect(json.replaysImported).toBe(42);
    expect(json.teamsCount).toBe(3);
    expect(json.playersTracked).toBe(128);
    expect(json.teams).toEqual([
      { name: "Nerius Main 5", clanTag: "NER" },
      { name: "Lumi Squad", clanTag: "LUMI" },
    ]);
    expect(JSON.stringify(json)).not.toContain("@");
  });

  it("lists team directory with captain display names and allows applying once per pending slot", async () => {
    const app = Fastify();
    await app.register(teamApplicationsRoutes);
    await app.ready();

    const dirRes = await app.inject({
      method: "GET",
      url: "/api/teams/directory?q=NER",
      headers: { authorization: "Bearer tok" },
    });
    expect(dirRes.statusCode).toBe(200);
    expect(dirRes.json().teams[0]).toMatchObject({
      teamId: TEAM_ID,
      name: "Nerius Main 5",
      clanTag: "NER",
      memberCount: 1,
      captainNames: ["void (prism dev)"],
    });
    expect(JSON.stringify(dirRes.json())).not.toContain("cap-secret@team.gg");

    const applyRes = await app.inject({
      method: "POST",
      url: `/api/teams/${TEAM_ID}/applications`,
      headers: { authorization: "Bearer tok" },
      payload: { ign: "NewFrag", requestedRole: "player", note: "Main SMG" },
    });
    expect(applyRes.statusCode).toBe(201);
    expect(insertedAuditLogs[0]?.action).toBe("application.submit");

    mockPendingAppExists = true;
    const dupRes = await app.inject({
      method: "POST",
      url: `/api/teams/${TEAM_ID}/applications`,
      headers: { authorization: "Bearer tok" },
      payload: { ign: "NewFrag", requestedRole: "player" },
    });
    expect(dupRes.statusCode).toBe(409);
  });

  it("redacts applicant emails from Captains/Coaches, guards captain grants, and prevents double review", async () => {
    const app = Fastify();
    await app.register(teamApplicationsRoutes);
    await app.ready();

    // Coach cannot see applicantEmail and cannot grant captain role
    mockUser = { ...mockUser, userId: CAPTAIN_ID, isPlatformAdmin: false };
    mockRole = "coach";

    const coachList = await app.inject({
      method: "GET",
      url: `/api/teams/${TEAM_ID}/applications`,
      headers: { authorization: "Bearer tok" },
    });
    expect(coachList.statusCode).toBe(200);
    expect(coachList.json().applications[0].applicantEmail).toBeNull();

    const coachCapAttempt = await app.inject({
      method: "POST",
      url: `/api/teams/${TEAM_ID}/applications/${APP_ID}/review`,
      headers: { authorization: "Bearer tok" },
      payload: { decision: "approve", grantedRole: "captain" },
    });
    expect(coachCapAttempt.statusCode).toBe(403);

    // Captain still does not see email, approves as player -> upserts member + audit log
    mockRole = "captain";
    const capList = await app.inject({
      method: "GET",
      url: `/api/teams/${TEAM_ID}/applications`,
      headers: { authorization: "Bearer tok" },
    });
    expect(capList.json().applications[0].applicantEmail).toBeNull();

    const approveRes = await app.inject({
      method: "POST",
      url: `/api/teams/${TEAM_ID}/applications/${APP_ID}/review`,
      headers: { authorization: "Bearer tok" },
      payload: { decision: "approve", grantedRole: "player" },
    });
    expect(approveRes.statusCode).toBe(200);
    expect(upsertedMembers[0]).toEqual({
      team_id: TEAM_ID,
      user_id: APPLICANT_ID,
      role: "player",
    });
    expect(insertedAuditLogs[0]?.action).toBe("application.approve");

    // Second review attempt hits 409 conflict
    const secondReview = await app.inject({
      method: "POST",
      url: `/api/teams/${TEAM_ID}/applications/${APP_ID}/review`,
      headers: { authorization: "Bearer tok" },
      payload: { decision: "reject" },
    });
    expect(secondReview.statusCode).toBe(409);

    // Platform Admin sees applicantEmail
    mockUser = { ...mockUser, isPlatformAdmin: true };
    const adminList = await app.inject({
      method: "GET",
      url: `/api/teams/${TEAM_ID}/applications?status=all`,
      headers: { authorization: "Bearer tok" },
    });
    expect(adminList.statusCode).toBe(200);
    expect(adminList.json().applications[0].applicantEmail).toBe("applicant-secret@team.gg");
  });
});
