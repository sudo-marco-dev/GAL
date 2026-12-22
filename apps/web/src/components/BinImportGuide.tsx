import React, { useState } from "react";
import { Check, Copy, HelpCircle, Info, Smartphone, TabletSmartphone } from "lucide-react";

const PATHS = [
  {
    id: "garena",
    label: "Garena",
    path: "Android/data/com.garena.game.codm/files/RecordFiles/HistoryFiles/",
  },
  {
    id: "global",
    label: "Global",
    path: "Android/data/com.activision.callofduty.shooter/files/RecordFiles/HistoryFiles/",
  },
] as const;

type GuideTab = "android13" | "android10" | "ios";

export const BinImportGuide: React.FC = () => {
  const [tab, setTab] = useState<GuideTab>("android13");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const handleCopy = async (id: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="rounded-lg border border-white/[0.08] bg-[#0b0d11] p-4 flex flex-col justify-between gap-3">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-[#eef0f5] flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-teal-400 shrink-0" />
            How to find &amp; import .bin replays
          </h2>
          <div className="inline-flex rounded border border-white/10 bg-[#13171f] p-0.5 text-[11px]">
            {(
              [
                ["android13", "Android 13+"],
                ["android10", "Android 10–12"],
                ["ios", "iOS / iPad"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`px-2 py-0.5 rounded font-medium transition-colors whitespace-nowrap ${
                  tab === id ? "bg-white/10 text-[#eef0f5]" : "text-[#7a8296] hover:text-[#eef0f5]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab !== "ios" && (
          <div className="space-y-1.5">
            {PATHS.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 rounded border border-white/[0.08] bg-[#13171f] px-2.5 py-1.5"
              >
                <div className="min-w-0">
                  <span className="text-[10px] font-medium text-teal-300 mr-1.5">{p.label}:</span>
                  <code className="font-mono text-[10px] sm:text-[11px] text-[#eef0f5] break-all">
                    {p.path}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy(p.id, p.path)}
                  aria-label={`Copy ${p.label} replay path`}
                  className="shrink-0 inline-flex items-center gap-1 px-1.5 py-1 rounded border border-white/10 bg-[#0b0d11] text-[10px] text-[#a3a9b8] hover:text-[#eef0f5]"
                >
                  {copiedId === p.id ? (
                    <>
                      <Check className="w-3 h-3 text-teal-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            ))}
          </div>
        )}

        {tab === "android13" && (
          <ol className="space-y-1.5 text-[11px] text-[#a3a9b8] list-decimal list-inside leading-relaxed">
            <li>
              <span className="text-[#eef0f5] font-medium">Option A — USB to PC (easiest):</span>{" "}
              Plug your phone into a laptop/PC, pick <span className="text-[#eef0f5]">File Transfer</span>, open the folder path above, copy the newest <code className="font-mono text-[#eef0f5]">.bin</code> files, then upload them here.
            </li>
            <li>
              <span className="text-[#eef0f5] font-medium">Option B — On phone (no PC):</span>{" "}
              Android 13/14 blocks direct browsing of <code className="font-mono text-[#eef0f5]">Android/data</code>. Install <span className="text-[#eef0f5]">ZArchiver</span> + <span className="text-[#eef0f5]">Shizuku</span> (enable Wireless Debugging once), allow ZArchiver in Shizuku, then copy the <code className="font-mono text-[#eef0f5]">.bin</code> files into your <span className="text-[#eef0f5]">Download</span> folder.
            </li>
            <li>
              Tap <span className="text-teal-300 font-medium">Select .bin File(s)</span> on the left and pick the files from <span className="text-[#eef0f5]">Download</span>.
            </li>
          </ol>
        )}

        {tab === "android10" && (
          <ol className="space-y-1.5 text-[11px] text-[#a3a9b8] list-decimal list-inside leading-relaxed">
            <li>
              Open <span className="text-[#eef0f5] font-medium">ZArchiver</span> (or a file manager with <code className="font-mono text-[#eef0f5]">Android/data</code> access) and browse to the Garena or Global path above.
            </li>
            <li>
              Sort by <span className="text-[#eef0f5]">Date</span> (newest first) to spot your scrim maps—each replay is a <code className="font-mono text-[#eef0f5]">.bin</code> file.
            </li>
            <li>
              Copy the <code className="font-mono text-[#eef0f5]">.bin</code> files into <span className="text-[#eef0f5]">Download</span>, then tap <span className="text-teal-300 font-medium">Select .bin File(s)</span> on the left.
            </li>
          </ol>
        )}

        {tab === "ios" && (
          <div className="rounded border border-amber-500/25 bg-amber-500/10 p-3 space-y-2 text-[11px] text-amber-100/90 leading-relaxed">
            <div className="flex items-center gap-1.5 font-medium text-amber-200">
              <TabletSmartphone className="w-3.5 h-3.5 shrink-0" />
              iPhone &amp; iPad limitation
            </div>
            <p>
              Apple sandboxes Call of Duty: Mobile app data, so raw <code className="font-mono">.bin</code> files cannot be grabbed directly inside the iOS Files app.
            </p>
            <p className="text-[#eef0f5]">
              <strong>Best workaround:</strong> Ask any teammate on <strong>Android</strong> who played the same custom scrim to upload the match once—PRISM automatically shares the replay and full stats with the entire team.
            </p>
          </div>
        )}
      </div>

      <div className="rounded border border-teal-500/20 bg-teal-500/[0.06] px-2.5 py-2 flex items-start gap-2 text-[11px] text-[#a3a9b8]">
        <Info className="w-3.5 h-3.5 text-teal-400 shrink-0 mt-0.5" />
        <div className="space-y-0.5">
          <p>
            <span className="text-[#eef0f5] font-medium">Custom rooms only · Multi-POV safe:</span>{" "}
            All 5 players can upload the same scrim—duplicates merge automatically with zero double-counted stats.
          </p>
          <p className="text-[#7a8296] flex items-center gap-1">
            <Smartphone className="w-3 h-3 shrink-0" />
            Max 50 MB per file. Make sure you watched/saved the in-game replay so the <code className="font-mono">.bin</code> is written.
          </p>
        </div>
      </div>
    </div>
  );
};
