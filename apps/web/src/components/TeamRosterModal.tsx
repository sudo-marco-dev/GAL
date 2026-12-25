import React, { useEffect, useMemo, useState } from "react";
import { Check, Loader2, Plus, Trash2, Users, X } from "lucide-react";
import {
  createRoster,
  deleteRoster,
  fetchKnownPlayers,
  setPerspective,
  updateRoster,
  type KnownPlayerRecord,
  type PerspectiveSettings,
  type TeamRosterRecord,
} from "../lib/api";
import { PrismSelect } from "./PrismSelect";

export interface TeamRosterModalProps {
  open: boolean;
  rosters: TeamRosterRecord[];
  perspective: PerspectiveSettings;
  onClose: () => void;
  onSaved: (next: { rosterId?: string | null; playerId?: string | null }) => void;
}

export const TeamRosterModal: React.FC<TeamRosterModalProps> = ({
  open,
  rosters,
  perspective,
  onClose,
  onSaved,
}) => {
  const [players, setPlayers] = useState<KnownPlayerRecord[]>([]);
  const [loadingPlayers, setLoadingPlayers] = useState(false);
  const [search, setSearch] = useState("");
  const [myPlayerId, setMyPlayerId] = useState<string>(perspective.playerId ?? "");
  const [editingRosterId, setEditingRosterId] = useState<string>("");
  const [rosterName, setRosterName] = useState<string>("");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMyPlayerId(perspective.playerId ?? "");
    const active = rosters.find((r) => r.id === perspective.rosterId) ?? rosters[0];
    if (active) {
      setEditingRosterId(active.id);
      setRosterName(active.name);
      setSelectedMemberIds(active.memberIds);
      if (!perspective.playerId && active.anchorPlayerId) {
        setMyPlayerId(active.anchorPlayerId);
      }
    } else {
      setEditingRosterId("");
      setRosterName("");
      setSelectedMemberIds(perspective.playerId ? [perspective.playerId] : []);
    }
    setLoadingPlayers(true);
    setErr(null);
    fetchKnownPlayers()
      .then((res) => setPlayers(res.players ?? []))
      .catch((e) => setErr(e instanceof Error ? e.message : "Failed to load players"))
      .finally(() => setLoadingPlayers(false));
  }, [open, perspective.playerId, perspective.rosterId, rosters]);

  const filteredPlayers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return players;
    return players.filter(
      (p) =>
        p.ign.toLowerCase().includes(q) ||
        p.allIgns.some((a) => a.toLowerCase().includes(q)) ||
        p.id.includes(q),
    );
  }, [players, search]);

  if (!open) return null;

  const toggleMember = (id: string) => {
    setSelectedMemberIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const handleSavePerspectiveOnly = async () => {
    setBusy(true);
    setErr(null);
    try {
      await setPerspective({ playerId: myPlayerId || null });
      onSaved({ playerId: myPlayerId || null, rosterId: perspective.rosterId });
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to save IGN");
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRoster = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = rosterName.trim();
    if (!cleanName) return;
    setBusy(true);
    setErr(null);
    try {
      const members = Array.from(
        new Set([...(myPlayerId ? [myPlayerId] : []), ...selectedMemberIds]),
      );
      const saved = editingRosterId
        ? await updateRoster(editingRosterId, {
            name: cleanName,
            anchorPlayerId: myPlayerId || null,
            memberIds: members,
            isDefault: true,
          })
        : await createRoster({
            name: cleanName,
            anchorPlayerId: myPlayerId || null,
            memberIds: members,
            isDefault: true,
          });
      await setPerspective({
        playerId: myPlayerId || null,
        rosterId: saved.roster.id,
      });
      onSaved({ playerId: myPlayerId || null, rosterId: saved.roster.id });
      onClose();
    } catch (errVal) {
      setErr(errVal instanceof Error ? errVal.message : "Failed to save team roster");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/75 p-0 md:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Configure My IGN and Team Roster"
    >
      <div className="w-full max-w-2xl rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/15 bg-[#101214] shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] prism-safe-bottom md:pb-0">
        <div className="flex items-center justify-between border-b border-white/10 px-4 md:px-5 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Users className="w-4 h-4 text-prism" />
            My IGN &amp; Combined Team Rosters
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close roster modal"
            className="min-w-[36px] min-h-[36px] inline-flex items-center justify-center rounded-md text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto text-xs">
          {err && (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
              {err}
            </div>
          )}

          {/* Step 1: Primary IGN (fixes Us vs Opponent orientation when opponent .bin is imported) */}
          <div className="rounded-lg border border-white/10 bg-[#08090a] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-100">1. My IGN (Perspective Anchor)</div>
                <div className="text-[11px] text-slate-400">
                  Orients Wins/Losses, Us vs Opponent, Map Control, and 2D Replay around your team—even on opponent-recorded .bin files.
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleSavePerspectiveOnly}
                className="px-2.5 py-1 rounded border border-prism/40 bg-prism/15 text-prism-hi hover:bg-prism/25 font-medium"
              >
                Apply My IGN
              </button>
            </div>
            <PrismSelect
              aria-label="My primary player"
              value={myPlayerId}
              onChange={(e) => {
                const nextId = e.target.value;
                setMyPlayerId(nextId);
                if (nextId && !selectedMemberIds.includes(nextId)) {
                  setSelectedMemberIds((prev) => [nextId, ...prev]);
                }
              }}
              className="w-full rounded border border-white/10 bg-[#101214] px-2.5 py-1.5 text-slate-100"
            >
              <option value="">Auto (.bin POV recorder)</option>
              {players.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.ign} · {p.customCount} custom · {p.matchesCount} total
                </option>
              ))}
            </PrismSelect>
          </div>

          {/* Step 2: Combined Teammates + Subs Roster */}
          <form onSubmit={handleSaveRoster} className="rounded-lg border border-white/10 bg-[#08090a] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-100">
                  2. Combined Team Roster (You + Teammates + Subs)
                </div>
                <div className="text-[11px] text-slate-400">
                  Matches by Player UID—include sub-players with different clans or no clan.
                </div>
              </div>
              {rosters.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingRosterId("");
                    setRosterName("");
                    setSelectedMemberIds(myPlayerId ? [myPlayerId] : []);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#101214] text-slate-300 hover:text-white"
                >
                  <Plus className="w-3 h-3 text-prism" />
                  New Roster
                </button>
              )}
            </div>

            {rosters.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {rosters.map((r) => (
                  <div
                    key={r.id}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border ${
                      editingRosterId === r.id
                        ? "border-prism/50 bg-prism/15 text-prism-hi"
                        : "border-white/10 bg-[#101214] text-slate-300"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRosterId(r.id);
                        setRosterName(r.name);
                        setSelectedMemberIds(r.memberIds);
                        if (r.anchorPlayerId) setMyPlayerId(r.anchorPlayerId);
                      }}
                    >
                      {r.name} ({r.memberIds.length})
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete roster ${r.name}`}
                      onClick={() => {
                        setBusy(true);
                        deleteRoster(r.id)
                          .then(() => {
                            if (editingRosterId === r.id) {
                              setEditingRosterId("");
                              setRosterName("");
                            }
                            onSaved({ playerId: myPlayerId || null, rosterId: null });
                          })
                          .finally(() => setBusy(false));
                      }}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="Team / Roster name (e.g. AE Main + Subs)"
                value={rosterName}
                onChange={(e) => setRosterName(e.target.value)}
                className="rounded border border-white/10 bg-[#101214] px-2.5 py-1.5 text-slate-100"
              />
              <input
                type="text"
                placeholder="Search player IGN or UID..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="rounded border border-white/10 bg-[#101214] px-2.5 py-1.5 text-slate-100"
              />
            </div>

            <div className="max-h-52 overflow-y-auto divide-y divide-white/5 rounded border border-white/10 bg-[#101214]">
              {loadingPlayers ? (
                <div className="p-4 flex items-center justify-center gap-2 text-slate-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-prism" />
                  Loading players...
                </div>
              ) : filteredPlayers.length === 0 ? (
                <div className="p-4 text-center text-slate-500">No players found</div>
              ) : (
                filteredPlayers.map((p) => {
                  const checked = selectedMemberIds.includes(p.id);
                  const isAnchor = myPlayerId === p.id;
                  return (
                    <label
                      key={p.id}
                      className="flex items-center justify-between gap-2 px-3 py-1.5 cursor-pointer hover:bg-white/[0.03]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleMember(p.id)}
                          className="accent-prism"
                        />
                        <span className="font-medium text-slate-200 truncate">{p.ign}</span>
                        {isAnchor && (
                          <span className="px-1.5 py-0.5 rounded bg-prism/20 text-prism-soft font-mono text-[10px]">
                            YOU
                          </span>
                        )}
                        {p.allIgns.length > 1 && (
                          <span className="text-[10px] text-slate-500 truncate">
                            aka {p.allIgns.filter((n) => n !== p.ign).join(", ")}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] font-mono text-[#6c7382] shrink-0" title={`UID ${p.id}`}>
                        …{p.id.slice(-6)} · {p.customCount}C/{p.matchesCount}M
                      </span>
                    </label>
                  );
                })
              )}
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-slate-400">
                Selected: <span className="text-slate-200 font-semibold">{selectedMemberIds.length}</span> players
              </span>
              <button
                type="submit"
                disabled={busy || !rosterName.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-prism text-slate-950 font-semibold hover:bg-prism disabled:opacity-40"
              >
                <Check className="w-3.5 h-3.5" />
                {editingRosterId ? "Save & Use Roster" : "Create & Use Roster"}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
