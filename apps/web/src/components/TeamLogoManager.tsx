import React, { useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { removeTeamLogo, uploadTeamLogo } from "../lib/cloudApi";
import { prepareTeamLogoPayload } from "../lib/teamLogo";
import { usePrismDialog } from "./PrismDialog";
import { TeamLogoBadge } from "./TeamLogoBadge";

export interface TeamLogoManagerProps {
  teamId: string;
  teamName: string;
  clanTag?: string | null;
  logoUrl?: string | null;
  compact?: boolean;
  onChanged: (nextLogoUrl: string | null) => void | Promise<void>;
}

export const TeamLogoManager: React.FC<TeamLogoManagerProps> = ({
  teamId,
  teamName,
  clanTag,
  logoUrl,
  compact = false,
  onChanged,
}) => {
  const { confirm } = usePrismDialog();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    setBusy("upload");
    try {
      const prepared = await prepareTeamLogoPayload(file);
      const res = await uploadTeamLogo(teamId, {
        mimeType: prepared.mimeType,
        dataBase64: prepared.dataBase64,
      });
      await onChanged(res.logoUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to upload team logo");
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async () => {
    if (!logoUrl) return;
    const ok = await confirm({
      title: "Remove team logo",
      message: `Remove the current logo for ${teamName}?`,
      confirmLabel: "Remove",
      tone: "danger",
    });
    if (!ok) return;
    setError(null);
    setBusy("remove");
    try {
      await removeTeamLogo(teamId);
      await onChanged(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove team logo");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={compact ? "space-y-2" : "rounded-lg border border-white/[0.08] bg-[#08090a] p-3.5 space-y-2.5"}>
      <div className="flex items-center gap-3 flex-wrap">
        <TeamLogoBadge
          name={teamName}
          clanTag={clanTag}
          logoUrl={logoUrl}
          size={compact ? "md" : "lg"}
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="text-xs font-medium text-bone">Team logo</div>
          <p className="text-[11px] text-ink-3 leading-snug">
            PNG, JPEG, or WebP. Auto-cropped to a 512&times;512 square.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={`Upload logo for ${teamName}`}
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => inputRef.current?.click()}
              className="h-8 px-2.5 rounded-[6px] border border-white/12 bg-[#171a1f] hover:border-prism/50 text-xs font-medium text-bone inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {busy === "upload" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5 text-prism" />
              )}
              {logoUrl ? "Replace logo" : "Upload logo"}
            </button>
            {logoUrl && (
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleRemove}
                className="h-8 px-2.5 rounded-[6px] border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-xs font-medium text-rose-200 inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                {busy === "remove" ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                Remove
              </button>
            )}
          </div>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-[11px] text-rose-300">
          {error}
        </p>
      )}
    </div>
  );
};
