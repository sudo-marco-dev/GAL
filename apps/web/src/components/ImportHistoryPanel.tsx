import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  History,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import {
  fetchReplayImportHistory,
  type ImportHistoryActor,
  type TeamAuditLogEntry,
} from "../lib/cloudApi";
import { PrismSelect } from "./PrismSelect";

export interface ImportHistoryPanelProps {
  isCloudRuntime: boolean;
}

const ACTION_CHIPS: Array<{ value: string; label: string }> = [
  { value: "", label: "All" },
  { value: "replay.import", label: "Added" },
  { value: "replay.merge_pov", label: "Merged POV" },
  { value: "replay.duplicate", label: "Duplicate" },
  { value: "replay.rejected", label: "Rejected" },
  { value: "replay.flag_override", label: "Flag Override" },
  { value: "replay.update", label: "Updated" },
  { value: "replay.delete", label: "Deleted" },
];

const ACTION_LABELS: Record<string, string> = {
  "replay.import": "Added",
  "replay.merge_pov": "Merged POV",
  "replay.duplicate": "Duplicate",
  "replay.rejected": "Rejected",
  "replay.flag_override": "Flag Override",
  "replay.update": "Updated",
  "replay.delete": "Deleted",
};

function actionTone(action: string): string {
  if (action === "replay.delete" || action === "replay.rejected") {
    return "border-rose-500/30 bg-rose-500/10 text-rose-200";
  }
  if (action === "replay.duplicate") {
    return "border-amber-500/30 bg-amber-500/10 text-amber-200";
  }
  if (action === "replay.flag_override") {
    return "border-prism/30 bg-prism/10 text-prism-soft";
  }
  if (action === "replay.import" || action === "replay.merge_pov") {
    return "border-prism/40 bg-prism/15 text-prism-hi";
  }
  return "border-white/10 bg-[#171a1f] text-[#a0a6b2]";
}

interface HistoryGroup {
  key: string;
  batchId: string | null;
  entries: TeamAuditLogEntry[];
  createdAt: string;
  actorName: string;
  actorRole: string;
  actorEmail: string | null;
}

function groupHistoryEntries(entries: TeamAuditLogEntry[]): HistoryGroup[] {
  const groups: HistoryGroup[] = [];
  for (const entry of entries) {
    const rawBatch = entry.metadata?.batchId;
    const batchId = typeof rawBatch === "string" && rawBatch.trim() ? rawBatch.trim() : null;
    const last = groups[groups.length - 1];
    if (batchId && last && last.batchId === batchId && last.actorName === entry.actorName) {
      last.entries.push(entry);
    } else {
      groups.push({
        key: batchId ? `batch:${batchId}:${entry.id}` : entry.id,
        batchId,
        entries: [entry],
        createdAt: entry.createdAt,
        actorName: entry.actorName,
        actorRole: entry.actorRole,
        actorEmail: entry.actorEmail,
      });
    }
  }
  return groups;
}

function summarizeBatchCounts(entries: TeamAuditLogEntry[]): string {
  const counts = new Map<string, number>();
  for (const e of entries) {
    const lbl = ACTION_LABELS[e.action] ?? e.action;
    counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([lbl, n]) => `${n} ${lbl.toLowerCase()}`)
    .join(" · ");
}

export const ImportHistoryPanel: React.FC<ImportHistoryPanelProps> = ({ isCloudRuntime }) => {
  const [logs, setLogs] = useState<TeamAuditLogEntry[]>([]);
  const [actors, setActors] = useState<ImportHistoryActor[]>([]);
  const [total, setTotal] = useState(0);
  const [actionFilter, setActionFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedBatchKeys, setExpandedBatchKeys] = useState<Set<string>>(new Set());
  const [expandedDetailIds, setExpandedDetailIds] = useState<Set<string>>(new Set());

  const loadHistory = useCallback(
    async (offset = 0, append = false) => {
      if (!isCloudRuntime) return;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await fetchReplayImportHistory({
          action: actionFilter || undefined,
          actorUserId: actorFilter || undefined,
          search: search.trim() || undefined,
          limit: 100,
          offset,
        });
        setLogs((prev) => (append ? [...prev, ...res.logs] : res.logs));
        setTotal(res.total);
        if (res.actors.length > 0 || !append) {
          setActors(res.actors);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load import history");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [isCloudRuntime, actionFilter, actorFilter, search],
  );

  useEffect(() => {
    void loadHistory(0, false);
  }, [loadHistory]);

  const groups = useMemo(() => groupHistoryEntries(logs), [logs]);

  const toggleBatch = (key: string) => {
    setExpandedBatchKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleDetail = (id: string) => {
    setExpandedDetailIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  if (!isCloudRuntime) {
    return (
      <div className="rounded-lg border border-white/10 bg-[#101214] p-6 text-center space-y-2">
        <History className="w-5 h-5 text-prism mx-auto" />
        <div className="text-sm font-medium text-[#f4f5f7]">Cloud Import History</div>
        <p className="text-xs text-[#a0a6b2] max-w-md mx-auto">
          Multi-user importer attribution and immutable import history (added, merged POV, duplicates, rejected, flag overrides, deletions) require Cloud / Supabase mode.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-white/10 bg-[#101214] overflow-hidden">
      <div className="border-b border-white/[0.08] p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-[#f4f5f7] flex items-center gap-2">
              <History className="w-4 h-4 text-prism" />
              Replay Import History ({total})
            </h2>
            <p className="text-xs text-[#a0a6b2] mt-0.5">
              Track every added match, POV merge, skipped duplicate, rejected file, flag override, and deletion.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadHistory(0, false)}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-white/10 bg-[#08090a] hover:bg-[#171a1f] text-xs text-[#f4f5f7]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {ACTION_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              onClick={() => setActionFilter(chip.value)}
              className={`px-2.5 py-1 rounded border text-xs transition-colors ${
                actionFilter === chip.value
                  ? "bg-white/10 border-white/25 text-white font-medium"
                  : "bg-[#08090a] border-white/10 text-slate-400 hover:text-slate-200"
              }`}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-[#6c7382] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search file, map, or member..."
              aria-label="Search import history"
              className="w-full h-8 rounded-md border border-white/10 bg-[#08090a] pl-8 pr-2.5 text-xs text-[#f4f5f7] placeholder:text-[#6c7382] focus:outline-none focus:border-prism/60"
            />
          </div>
          {actors.length > 0 && (
            <PrismSelect
              aria-label="Filter by uploader"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              className="h-8 rounded-md border border-white/10 bg-[#08090a] px-2.5 text-xs text-[#f4f5f7]"
            >
              <option value="">All Members</option>
              {actors.map((a) => (
                <option key={a.userId} value={a.userId}>
                  {a.name} ({a.role})
                </option>
              ))}
            </PrismSelect>
          )}
        </div>
      </div>

      {error && (
        <div className="m-3 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      <div className="divide-y divide-white/[0.06]">
        {loading && logs.length === 0 ? (
          <div className="p-8 flex items-center justify-center gap-2 text-xs text-[#a0a6b2]">
            <Loader2 className="w-4 h-4 animate-spin text-prism" />
            Loading import history...
          </div>
        ) : groups.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#6c7382]">
            No replay import events recorded for this filter.
          </div>
        ) : (
          groups.map((group) => {
            if (group.entries.length > 1) {
              const isExpanded = expandedBatchKeys.has(group.key);
              const batchCounts = summarizeBatchCounts(group.entries);
              return (
                <div key={group.key} className="bg-[#0c0e11]">
                  <button
                    type="button"
                    onClick={() => toggleBatch(group.key)}
                    className="w-full px-4 py-3 text-left text-xs hover:bg-white/[0.02] flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4 text-prism shrink-0 mt-0.5" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-[#a0a6b2] shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded border border-white/15 bg-white/[0.06] font-mono text-[10px] text-[#f4f5f7]">
                            BATCH · {group.entries.length} files
                          </span>
                          <span className="font-medium text-[#f4f5f7]">{batchCounts}</span>
                        </div>
                        <div className="text-[11px] text-[#6c7382] mt-0.5">
                          By <span className="text-[#a0a6b2]">{group.actorName}</span>
                          {group.actorEmail ? ` (${group.actorEmail})` : ""} · role:{" "}
                          <span className="capitalize">{group.actorRole}</span>
                        </div>
                      </div>
                    </div>
                    <span className="font-mono text-[11px] text-[#6c7382] tabular-nums shrink-0">
                      {new Date(group.createdAt).toLocaleString()}
                    </span>
                  </button>
                  {isExpanded && (
                    <div className="border-t border-white/[0.05] divide-y divide-white/[0.04] pl-6">
                      {group.entries.map((log) => {
                        const expanded = expandedDetailIds.has(log.id);
                        const hasMeta = log.metadata && Object.keys(log.metadata).length > 0;
                        return (
                          <div key={log.id} className="px-4 py-2.5 text-xs hover:bg-white/[0.02]">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${actionTone(log.action)}`}
                                >
                                  {ACTION_LABELS[log.action] ?? log.action}
                                </span>
                                <span className="text-[#f4f5f7] break-words">{log.summary}</span>
                              </div>
                              {hasMeta && (
                                <button
                                  type="button"
                                  onClick={() => toggleDetail(log.id)}
                                  className="text-[11px] text-prism hover:text-prism-soft shrink-0"
                                >
                                  {expanded ? "Hide" : "Details"}
                                </button>
                              )}
                            </div>
                            {expanded && hasMeta && (
                              <pre className="mt-2 rounded-md border border-white/[0.06] bg-[#08090a] p-2.5 text-[11px] font-mono text-[#a0a6b2] overflow-x-auto">
                                {JSON.stringify(log.metadata, null, 2)}
                              </pre>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            }

            const log = group.entries[0];
            const expanded = expandedDetailIds.has(log.id);
            const hasMeta = log.metadata && Object.keys(log.metadata).length > 0;
            return (
              <div key={log.id} className="px-4 py-3 text-xs hover:bg-white/[0.02]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 rounded border font-mono text-[10px] ${actionTone(log.action)}`}
                      >
                        {ACTION_LABELS[log.action] ?? log.action}
                      </span>
                      <span className="font-medium text-[#f4f5f7] break-words">{log.summary}</span>
                    </div>
                    <div className="text-[11px] text-[#6c7382]">
                      By <span className="text-[#a0a6b2]">{log.actorName}</span>
                      {log.actorEmail ? ` (${log.actorEmail})` : ""} · role:{" "}
                      <span className="capitalize">{log.actorRole}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-[11px] text-[#6c7382] tabular-nums">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                    {hasMeta && (
                      <button
                        type="button"
                        onClick={() => toggleDetail(log.id)}
                        className="text-[11px] text-prism hover:text-prism-soft"
                      >
                        {expanded ? "Hide" : "Details"}
                      </button>
                    )}
                  </div>
                </div>
                {expanded && hasMeta && (
                  <pre className="mt-2 rounded-md border border-white/[0.06] bg-[#08090a] p-2.5 text-[11px] font-mono text-[#a0a6b2] overflow-x-auto">
                    {JSON.stringify(log.metadata, null, 2)}
                  </pre>
                )}
              </div>
            );
          })
        )}
      </div>

      {logs.length < total && (
        <div className="border-t border-white/[0.06] p-3 text-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={() => void loadHistory(logs.length, true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/10 bg-[#08090a] hover:bg-[#171a1f] text-xs text-slate-200 disabled:opacity-50"
          >
            {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Load more ({total - logs.length} remaining)
          </button>
        </div>
      )}
    </div>
  );
};
