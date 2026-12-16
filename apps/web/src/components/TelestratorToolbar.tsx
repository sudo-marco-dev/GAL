import React from "react";
import { Circle, Eraser, MoveUpRight, Pencil, Redo2, Save, Trash2, Undo2 } from "lucide-react";

export type DrawToolMode = "select" | "stroke" | "arrow" | "circle" | "eraser";

export const TELESTRATOR_COLORS = [
  "#facc15", // Tactical yellow
  "#f8fafc", // Chalk white
  "#14b8a6", // Teal
  "#ef4444", // Coral red
  "#38bdf8", // Sky blue
] as const;

export interface TelestratorToolbarProps {
  open: boolean;
  tool: DrawToolMode;
  color: string;
  canUndo: boolean;
  canRedo: boolean;
  strokeCount: number;
  timeLabel: string;
  noteText: string;
  saving?: boolean;
  onSelectTool: (tool: DrawToolMode) => void;
  onSelectColor: (color: string) => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onNoteTextChange: (next: string) => void;
  onSaveAsNote: () => void;
  onClose: () => void;
}

export const TelestratorToolbar: React.FC<TelestratorToolbarProps> = ({
  open,
  tool,
  color,
  canUndo,
  canRedo,
  strokeCount,
  timeLabel,
  noteText,
  saving = false,
  onSelectTool,
  onSelectColor,
  onUndo,
  onRedo,
  onClear,
  onNoteTextChange,
  onSaveAsNote,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      data-testid="telestrator-popover"
      className="absolute top-3 left-3 z-30 w-72 rounded-lg border border-white/10 bg-[#12161d]/95 p-3 shadow-2xl backdrop-blur-md space-y-2.5 text-xs"
    >
      <div className="flex items-center justify-between">
        <span className="font-medium text-slate-200">Telestrator</span>
        <div className="flex items-center gap-1.5">
          {TELESTRATOR_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => onSelectColor(c)}
              aria-label={`Telestrator color ${c}`}
              className={`w-4 h-4 rounded-full border transition-transform ${
                color === c ? "border-white scale-110" : "border-white/20 opacity-75 hover:opacity-100"
              }`}
              style={{ backgroundColor: c }}
            />
          ))}
        </div>
      </div>

      {/* Tool Row */}
      <div className="grid grid-cols-4 gap-1 rounded-md border border-white/10 bg-[#0b0d11] p-1">
        <button
          type="button"
          onClick={() => onSelectTool("stroke")}
          aria-label="Pen draw tool"
          className={`flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium transition-colors ${
            tool === "stroke"
              ? "bg-teal-500/20 text-teal-300"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          <Pencil className="w-3.5 h-3.5" />
          Pen
        </button>
        <button
          type="button"
          onClick={() => onSelectTool("arrow")}
          aria-label="Arrow draw tool"
          className={`flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium transition-colors ${
            tool === "arrow"
              ? "bg-teal-500/20 text-teal-300"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          <MoveUpRight className="w-3.5 h-3.5" />
          Arrow
        </button>
        <button
          type="button"
          onClick={() => onSelectTool("circle")}
          aria-label="Zone draw tool"
          className={`flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium transition-colors ${
            tool === "circle"
              ? "bg-teal-500/20 text-teal-300"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          <Circle className="w-3.5 h-3.5" />
          Zone
        </button>
        <button
          type="button"
          onClick={() => onSelectTool("eraser")}
          aria-label="Eraser tool"
          className={`flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium transition-colors ${
            tool === "eraser"
              ? "bg-rose-500/20 text-rose-300"
              : "text-slate-400 hover:text-slate-100"
          }`}
        >
          <Eraser className="w-3.5 h-3.5" />
          Erase
        </button>
      </div>

      {/* Undo / Redo / Clear Row */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            aria-label="Undo stroke"
            title="Undo (Ctrl+Z)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#0b0d11] text-slate-200 hover:border-white/25 disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            aria-label="Redo stroke"
            title="Redo (Ctrl+Y)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#0b0d11] text-slate-200 hover:border-white/25 disabled:opacity-35 disabled:cursor-not-allowed"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          disabled={strokeCount === 0}
          onClick={onClear}
          aria-label="Clear drawings"
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#0b0d11] text-slate-300 hover:text-rose-300 disabled:opacity-35 disabled:cursor-not-allowed"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Clear
        </button>
      </div>

      <textarea
        rows={2}
        value={noteText}
        onChange={(e) => onNoteTextChange(e.target.value)}
        placeholder="Note for the team (optional)..."
        className="w-full rounded border border-white/10 bg-[#0b0d11] px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-teal-500/60"
      />

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={saving || (strokeCount === 0 && !noteText.trim())}
          onClick={onSaveAsNote}
          className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded bg-rose-500 text-white font-medium hover:bg-rose-400 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <Save className="w-3.5 h-3.5" />
          {saving ? "Saving..." : `Save note at ${timeLabel}`}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-2.5 py-1.5 rounded border border-white/10 bg-[#0b0d11] text-slate-300 hover:text-white"
        >
          Done
        </button>
      </div>
    </div>
  );
};
