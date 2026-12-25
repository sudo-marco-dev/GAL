import React, { useState } from "react";
import { Circle, Eraser, MoveUpRight, Pencil, Redo2, Save, StickyNote, Trash2, Undo2, X } from "lucide-react";
import { MobileSheet } from "./MotionPrimitives";

export type DrawToolMode = "select" | "stroke" | "arrow" | "circle" | "eraser";

export const TELESTRATOR_COLORS = [
  "#facc15", // Tactical yellow
  "#f8fafc", // Chalk white
  "#d4ff3b", // Teal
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
  const [noteSheetOpen, setNoteSheetOpen] = useState(false);

  if (!open) return null;

  const toolItems: Array<{ id: DrawToolMode; label: string; aria: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: "stroke", label: "Pen", aria: "Pen draw tool", Icon: Pencil },
    { id: "arrow", label: "Arrow", aria: "Arrow draw tool", Icon: MoveUpRight },
    { id: "circle", label: "Zone", aria: "Zone draw tool", Icon: Circle },
    { id: "eraser", label: "Erase", aria: "Eraser tool", Icon: Eraser },
  ];

  const cycleColor = () => {
    const idx = TELESTRATOR_COLORS.indexOf(color as (typeof TELESTRATOR_COLORS)[number]);
    const next = TELESTRATOR_COLORS[(idx + 1) % TELESTRATOR_COLORS.length];
    onSelectColor(next);
  };

  return (
    <>
      {/* Mobile (<md) compact bottom-docked tool pill so the map stays visible while drawing */}
      <div
        data-testid="telestrator-mobile-pill"
        className="md:hidden fixed inset-x-2 bottom-[calc(6rem+env(safe-area-inset-bottom))] z-[62] flex items-center justify-between gap-1 rounded-xl border border-white/15 bg-[#101214]/95 p-1.5 shadow-2xl backdrop-blur-md"
      >
        <div className="flex items-center gap-0.5 min-w-0">
          {toolItems.map(({ id, aria, Icon }) => {
            const active = tool === id;
            const activeCls =
              id === "eraser"
                ? "bg-rose-500/20 text-rose-300"
                : "bg-prism/20 text-prism-soft";
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTool(id)}
                aria-label={`${aria} (mobile)`}
                className={`min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-lg transition-colors ${
                  active ? activeCls : "text-slate-300"
                }`}
              >
                <Icon className="w-4 h-4" />
              </button>
            );
          })}
          <button
            type="button"
            onClick={cycleColor}
            aria-label="Cycle telestrator color"
            className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-lg"
          >
            <span
              className="w-5 h-5 rounded-full border-2 border-white/80"
              style={{ backgroundColor: color }}
            />
          </button>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            aria-label="Undo stroke (mobile)"
            className="min-w-[36px] min-h-[38px] inline-flex items-center justify-center rounded-lg text-slate-200 disabled:opacity-35"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setNoteSheetOpen(true)}
            aria-label="Open note and save options"
            data-testid="telestrator-mobile-note-btn"
            className="min-h-[38px] px-2.5 inline-flex items-center gap-1 rounded-lg bg-rose-500 text-white text-xs font-medium"
          >
            <StickyNote className="w-3.5 h-3.5" />
            <span>Save</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close telestrator"
            className="min-w-[34px] min-h-[38px] inline-flex items-center justify-center rounded-lg text-slate-400"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <MobileSheet
        open={noteSheetOpen}
        onClose={() => setNoteSheetOpen(false)}
        title="Telestrator Note"
        subtitle={`${strokeCount} stroke${strokeCount === 1 ? "" : "s"} · ${timeLabel}`}
        hideAbove="md"
        testId="telestrator-note-sheet"
      >
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-ink-2 font-medium">Ink color</span>
            <div className="flex items-center gap-2">
              {TELESTRATOR_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => onSelectColor(c)}
                  aria-label={`Telestrator sheet color ${c}`}
                  className={`w-8 h-8 rounded-full border-2 transition-transform ${
                    color === c ? "border-white scale-110" : "border-white/20 opacity-80"
                  }`}
                  style={{ backgroundColor: c }}
                />
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canUndo}
              onClick={onUndo}
              className="flex-1 h-11 inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#08090a] text-bone disabled:opacity-35"
            >
              <Undo2 className="w-4 h-4" />
              Undo
            </button>
            <button
              type="button"
              disabled={!canRedo}
              onClick={onRedo}
              className="flex-1 h-11 inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-[#08090a] text-bone disabled:opacity-35"
            >
              <Redo2 className="w-4 h-4" />
              Redo
            </button>
            <button
              type="button"
              disabled={strokeCount === 0}
              onClick={onClear}
              className="flex-1 h-11 inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-200 disabled:opacity-35"
            >
              <Trash2 className="w-4 h-4" />
              Clear
            </button>
          </div>

          <textarea
            rows={3}
            value={noteText}
            onChange={(e) => onNoteTextChange(e.target.value)}
            placeholder="Note for the team (optional)..."
            className="w-full rounded-lg border border-white/12 bg-[#08090a] px-3 py-2 text-sm text-bone placeholder:text-slate-500 focus:outline-none focus:border-prism/60"
          />

          <button
            type="button"
            disabled={saving || (strokeCount === 0 && !noteText.trim())}
            onClick={() => {
              onSaveAsNote();
              setNoteSheetOpen(false);
            }}
            className="w-full h-11 inline-flex items-center justify-center gap-2 rounded-lg bg-rose-500 text-white text-sm font-semibold disabled:opacity-40"
          >
            <Save className="w-4 h-4" />
            {saving ? "Saving..." : `Save note at ${timeLabel}`}
          </button>
        </div>
      </MobileSheet>

      {/* Tablet / Desktop (md+) floating popover */}
      <div
        data-testid="telestrator-popover"
        className="hidden md:block absolute top-3 left-3 z-30 w-72 rounded-lg border border-white/10 bg-[#101214]/95 p-3 shadow-2xl backdrop-blur-md space-y-2.5 text-xs"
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
                className={`w-5 h-5 rounded-full border transition-transform ${
                  color === c ? "border-white scale-110" : "border-white/20 opacity-75 hover:opacity-100"
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        {/* Tool Row */}
        <div className="grid grid-cols-4 gap-1 rounded-md border border-white/10 bg-[#08090a] p-1">
          {toolItems.map(({ id, label, aria, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTool(id)}
              aria-label={aria}
              className={`flex items-center justify-center gap-1 py-1.5 rounded text-[11px] font-medium transition-colors ${
                tool === id
                  ? id === "eraser"
                    ? "bg-rose-500/20 text-rose-300"
                    : "bg-prism/20 text-prism-soft"
                  : "text-slate-400 hover:text-slate-100"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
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
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25 disabled:opacity-35 disabled:cursor-not-allowed"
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
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-200 hover:border-white/25 disabled:opacity-35 disabled:cursor-not-allowed"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            disabled={strokeCount === 0}
            onClick={onClear}
            aria-label="Clear drawings"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-rose-300 disabled:opacity-35 disabled:cursor-not-allowed"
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
          className="w-full rounded border border-white/10 bg-[#08090a] px-2.5 py-1.5 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-prism/60"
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
            className="px-2.5 py-1.5 rounded border border-white/10 bg-[#08090a] text-slate-300 hover:text-white"
          >
            Done
          </button>
        </div>
      </div>
    </>
  );
};
