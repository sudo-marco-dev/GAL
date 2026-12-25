import React, { useState } from "react";
import { Check, Copy, Download, Image as ImageIcon, X } from "lucide-react";
import { base64PngToBlob, triggerBlobDownload, type DebriefPngChunk } from "../lib/api";

export interface PngChunksModalProps {
  chunks: DebriefPngChunk[] | null;
  onClose: () => void;
}

export const PngChunksModal: React.FC<PngChunksModalProps> = ({ chunks, onClose }) => {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);

  if (!chunks || chunks.length === 0) return null;

  const canClipboard =
    typeof navigator !== "undefined" &&
    Boolean(navigator.clipboard?.write) &&
    typeof ClipboardItem !== "undefined";

  const handleCopyChunk = async (chunk: DebriefPngChunk) => {
    try {
      const blob = base64PngToBlob(chunk.base64);
      if (canClipboard) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        setCopiedIdx(chunk.index);
        setTimeout(() => setCopiedIdx((cur) => (cur === chunk.index ? null : cur)), 2500);
        return;
      }
      triggerBlobDownload(blob, chunk.filename);
    } catch {
      triggerBlobDownload(base64PngToBlob(chunk.base64), chunk.filename);
    }
  };

  const handleDownloadAll = async () => {
    setDownloadingAll(true);
    try {
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        triggerBlobDownload(base64PngToBlob(ch.base64), ch.filename);
        if (i < chunks.length - 1) {
          await new Promise((r) => setTimeout(r, 180));
        }
      }
    } finally {
      setDownloadingAll(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/75 p-0 md:p-4 no-print"
      role="dialog"
      aria-modal="true"
      aria-label="Messenger PNG Chunks Export"
    >
      <div className="w-full max-w-4xl max-h-[90dvh] flex flex-col rounded-t-[14px] md:rounded-xl border-t border-x md:border border-white/15 bg-[#101214] shadow-2xl overflow-hidden prism-safe-bottom md:pb-0">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-[#08090a] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <ImageIcon className="w-4 h-4 text-sky-400" />
              Messenger HD PNG Chunks ({chunks.length} parts)
            </h2>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Each part stays under 2048px so Messenger keeps text sharp. Copy and paste into chat, or save all files.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={downloadingAll}
              onClick={() => void handleDownloadAll()}
              className="inline-flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              {downloadingAll ? "Saving…" : `Download All (${chunks.length} PNGs)`}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close PNG chunks"
              className="rounded border border-white/10 bg-[#171a1f] p-1.5 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
          {chunks.map((ch) => (
            <div
              key={ch.index}
              className="rounded-lg border border-white/10 bg-[#08090a] overflow-hidden flex flex-col"
            >
              <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-[#171a1f] px-3 py-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100 truncate">{ch.title}</div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {ch.width}×{ch.height} px · {ch.index}/{ch.total}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyChunk(ch)}
                    className="inline-flex items-center gap-1 rounded border border-prism/40 bg-prism/15 px-2 py-1 text-[11px] font-medium text-prism-hi hover:bg-prism/25"
                    title="Copy PNG to clipboard to paste (Ctrl+V) in Messenger"
                  >
                    {copiedIdx === ch.index ? (
                      <>
                        <Check className="w-3 h-3 text-prism-soft" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        Copy
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => triggerBlobDownload(base64PngToBlob(ch.base64), ch.filename)}
                    className="inline-flex items-center gap-1 rounded border border-white/15 bg-[#101214] px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-sky-500/50"
                  >
                    <Download className="w-3 h-3 text-sky-300" />
                    Save
                  </button>
                </div>
              </div>
              <div className="p-2 bg-[#08090a] flex items-center justify-center">
                <img
                  src={`data:image/png;base64,${ch.base64}`}
                  alt={ch.title}
                  className="w-full h-auto rounded border border-white/[0.06]"
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
