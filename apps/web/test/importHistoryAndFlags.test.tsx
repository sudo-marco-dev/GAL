import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ImportHistoryPanel } from "../src/components/ImportHistoryPanel";
import type { TeamAuditLogEntry } from "../src/lib/cloudApi";

const mockFetchImportHistory = vi.fn();

vi.mock("../src/lib/cloudApi", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/cloudApi")>("../src/lib/cloudApi");
  return {
    ...actual,
    fetchReplayImportHistory: (...args: unknown[]) => mockFetchImportHistory(...args),
  };
});

describe("ImportHistoryPanel", () => {
  beforeEach(() => {
    mockFetchImportHistory.mockReset();
  });

  it("shows a Cloud mode hint when running in local SQLite mode", () => {
    render(<ImportHistoryPanel isCloudRuntime={false} />);
    expect(screen.getByText(/Cloud Import History/i)).toBeInTheDocument();
    expect(screen.getByText(/require Cloud \/ Supabase mode/i)).toBeInTheDocument();
  });

  it("groups multi-file batch uploads, expands per-file rows, and hides emails when null", async () => {
    const batchLogs: TeamAuditLogEntry[] = [
      {
        id: "log-1",
        teamId: "team-1",
        actorUserId: "user-1",
        actorName: "V0ID",
        actorEmail: null,
        actorRole: "captain",
        action: "replay.import",
        entityType: "replay",
        entityId: "m-1",
        summary: "Imported Combine (HARDPOINT) from combine.bin",
        metadata: { batchId: "batch-123", filename: "combine.bin" },
        createdAt: "2026-12-23T14:00:00.000Z",
      },
      {
        id: "log-2",
        teamId: "team-1",
        actorUserId: "user-1",
        actorName: "V0ID",
        actorEmail: null,
        actorRole: "captain",
        action: "replay.duplicate",
        entityType: "replay",
        entityId: "m-1",
        summary: "Skipped duplicate combine_copy.bin (already imported)",
        metadata: { batchId: "batch-123", filename: "combine_copy.bin", stage: "precheck" },
        createdAt: "2026-12-23T13:59:59.000Z",
      },
      {
        id: "log-3",
        teamId: "team-1",
        actorUserId: "user-1",
        actorName: "V0ID",
        actorEmail: null,
        actorRole: "captain",
        action: "replay.rejected",
        entityType: "replay",
        entityId: null,
        summary: "Rejected 1v1.bin · Replay rejected: duration 33s (<2m).",
        metadata: { batchId: "batch-123", filename: "1v1.bin", reasons: ["too_short"] },
        createdAt: "2026-12-23T13:59:58.000Z",
      },
    ];

    mockFetchImportHistory.mockResolvedValue({
      logs: batchLogs,
      total: 3,
      actors: [{ userId: "user-1", name: "V0ID", role: "captain" }],
    });

    render(<ImportHistoryPanel isCloudRuntime={true} />);

    await waitFor(() => {
      expect(screen.getByText(/BATCH · 3 files/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/1 added · 1 duplicate · 1 rejected/i)).toBeInTheDocument();
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();

    // Expand batch to reveal individual file events
    fireEvent.click(screen.getByText(/BATCH · 3 files/i));
    expect(screen.getByText(/Imported Combine \(HARDPOINT\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Skipped duplicate combine_copy.bin/i)).toBeInTheDocument();
    expect(screen.getByText(/Rejected 1v1.bin/i)).toBeInTheDocument();

    // Filter chip triggers server query with action filter
    fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
    await waitFor(() => {
      expect(mockFetchImportHistory).toHaveBeenCalledWith(
        expect.objectContaining({ action: "replay.duplicate" }),
      );
    });
  });

  it("displays actor email when returned by backend (Platform Admin view)", async () => {
    mockFetchImportHistory.mockResolvedValue({
      logs: [
        {
          id: "log-adm",
          teamId: "team-1",
          actorUserId: "user-2",
          actorName: "Marco",
          actorEmail: "marco@team.gg",
          actorRole: "admin",
          action: "replay.delete",
          entityType: "replay",
          entityId: "m-2",
          summary: "Deleted replay Map #268763146 (HARDPOINT)",
          metadata: { bulkDelete: true },
          createdAt: "2026-12-23T14:05:00.000Z",
        },
      ],
      total: 1,
      actors: [{ userId: "user-2", name: "Marco", role: "admin" }],
    });

    render(<ImportHistoryPanel isCloudRuntime={true} />);
    await waitFor(() => {
      expect(screen.getByText(/Deleted replay Map #268763146/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/\(marco@team\.gg\)/i)).toBeInTheDocument();
  });
});
