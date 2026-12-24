import React, { useEffect, useState } from "react";
import { Check, Loader2, RotateCcw, Tag, X } from "lucide-react";
import { resetPlayerAlias, setPlayerAlias } from "../lib/cloudApi";

export interface PlayerAliasModalProps {
  open: boolean;
  playerUid: string;
  currentIgn: string;
  latestIgn?: string;
  allIgns: string[];
  aliasOverride?: boolean;
  onClose: () => void;
  onSaved: (nextIgn: string | null) => void;
}

export const PlayerAliasModal: React.FC<PlayerAliasModalProps> = ({
  open,
  playerUid,
  currentIgn,
  latestIgn,
  allIgns,
  aliasOverride,
  onClose,
  onSaved,
}) => {
  const [nameInput, setNameInput] = useState(currentIgn);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNameInput(currentIgn);
    setErr(null);
  }, [open, currentIgn, playerUid]);

  if (!open) return null;

  const uniqueSeen = Array.from(new Set(allIgns.filter(Boolean)));

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setErr("Enter a display IGN.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await setPlayerAlias(playerUid, { canonicalName: trimmed, alias: uniqueSeen[0] ?? trimmed });
      onSaved(trimmed);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Failed to save player IGN");
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    setBusy(true);
    setErr(null);
    try {
      await resetPlayerAlias(playerUid);
      onSaved(null);
      onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Failed to reset player IGN");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="prism-alias-modal-title"
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/10 bg-[#101214] p-5 md:p-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:pb-6 space-y-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg border border-prism/30 bg-prism/10 flex items-center justify-center text-prism shrink-0">
              <Tag className="w-4 h-4" />
            </div>
            <div>
              <h2 id="prism-alias-modal-title" className="text-sm font-semibold text-[#f4f5f7] leading-none">
                Set Player Current IGN
              </h2>
              <p className="text-[11px] font-mono text-[#6c7382] mt-1 leading-none">
                UID {playerUid}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close IGN editor"
            className="text-[#6c7382] hover:text-[#f4f5f7] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {uniqueSeen.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs text-[#a0a6b2]">Seen names for this UID (click to select)</div>
            <div className="flex flex-wrap gap-1.5">
              {uniqueSeen.map((ign) => {
                const selected = nameInput.trim() === ign;
                return (
                  <button
                    key={ign}
                    type="button"
                    onClick={() => setNameInput(ign)}
                    className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      selected
                        ? "border-prism/60 bg-prism/15 text-prism-hi"
                        : "border-white/10 bg-[#08090a] text-[#a0a6b2] hover:text-[#f4f5f7] hover:border-white/20"
                    }`}
                  >
                    {selected && <Check className="w-3 h-3 text-prism-soft" />}
                    <span>{ign}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="space-y-1">
            <label htmlFor="prism-canonical-ign" className="text-xs text-[#a0a6b2]">
              Current display IGN (applies team-wide)
            </label>
            <input
              id="prism-canonical-ign"
              type="text"
              maxLength={64}
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Enter current IGN"
              className="w-full h-9 rounded-md border border-white/10 bg-[#08090a] px-3 text-xs text-[#f4f5f7] placeholder:text-[#6c7382] focus:outline-none focus:border-prism/60"
            />
            <p className="text-[11px] text-[#6c7382]">
              Historical match stats remain merged under UID {playerUid}.
            </p>
          </div>

          {err && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {err}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {aliasOverride ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReset()}
                className="h-8 px-2.5 rounded-md border border-white/10 bg-[#08090a] text-xs text-[#a0a6b2] hover:text-[#f4f5f7] inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                title={latestIgn ? `Revert to latest seen IGN (${latestIgn})` : "Revert to latest seen IGN"}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="h-8 px-3 rounded-md border border-white/10 bg-[#171a1f] hover:bg-[#252b38] text-xs text-[#f4f5f7] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="h-8 px-3.5 rounded-md bg-[#f4f5f7] hover:bg-white text-[#08090a] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Save IGN
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
