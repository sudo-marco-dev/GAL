import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";
import { TACTICAL_EASE } from "./MotionPrimitives";

export interface PrismDateChangeEvent {
  target: {
    value: string;
    name?: string;
  };
}

export interface PrismDatePickerProps {
  id?: string;
  name?: string;
  value?: string;
  onChange?: (e: PrismDateChangeEvent) => void;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  sheetTitle?: string;
  allowClear?: boolean;
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toIsoDate(year: number, monthIdx: number, day: number): string {
  return `${year}-${pad2(monthIdx + 1)}-${pad2(day)}`;
}

function parseIsoDate(raw?: string): { year: number; month: number; day: number } | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [y, m, d] = raw.split("-").map(Number);
  if (!y || !m || !d) return null;
  return { year: y, month: m - 1, day: d };
}

function formatReadable(raw?: string): string {
  const parsed = parseIsoDate(raw);
  if (!parsed) return "";
  return `${MONTHS[parsed.month].slice(0, 3)} ${parsed.day}, ${parsed.year}`;
}

export const PrismDatePicker: React.FC<PrismDatePickerProps> = ({
  id,
  name,
  value = "",
  onChange,
  disabled = false,
  placeholder = "Select date",
  sheetTitle,
  allowClear = true,
  className = "",
  "aria-label": ariaLabel,
  "data-testid": dataTestId,
}) => {
  const parsedVal = parseIsoDate(value);
  const today = useMemo(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth(), day: d.getDate(), iso: toIsoDate(d.getFullYear(), d.getMonth(), d.getDate()) };
  }, []);

  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [viewYear, setViewYear] = useState(parsedVal?.year ?? today.year);
  const [viewMonth, setViewMonth] = useState(parsedVal?.month ?? today.month);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number }>({ top: 0, left: 0 });

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mobile = vw < 768;
    setIsMobile(mobile);
    if (mobile) return;
    const rect = trigger.getBoundingClientRect();
    const width = 280;
    const height = 340;
    const openUp = vh - rect.bottom < height && rect.top > height;
    const left = Math.max(12, Math.min(rect.left, vw - width - 12));
    setPos(openUp ? { bottom: vh - rect.top + 6, left } : { top: rect.bottom + 6, left });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!triggerRef.current?.contains(target) && !panelRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => updatePosition();
    document.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, updatePosition]);

  const handleOpen = () => {
    if (disabled) return;
    const p = parseIsoDate(value);
    setViewYear(p?.year ?? today.year);
    setViewMonth(p?.month ?? today.month);
    updatePosition();
    setOpen((prev) => !prev);
  };

  const commitDate = (iso: string) => {
    onChange?.({ target: { value: iso, name } });
    setOpen(false);
    triggerRef.current?.focus();
  };

  const stepMonth = (delta: number) => {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  };

  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const cells: Array<number | null> = [
    ...Array.from({ length: firstWeekday }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];

  const titleLabel = sheetTitle ?? ariaLabel ?? "Select date";

  const calendarBody = (
    <div className="p-3 space-y-3 select-none">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => stepMonth(-1)}
          aria-label="Previous month"
          className="w-9 h-9 md:w-8 md:h-8 inline-flex items-center justify-center rounded-[6px] border border-white/10 bg-[#08090a] text-ink-2 hover:text-bone"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="text-sm md:text-xs font-semibold text-bone">
          {MONTHS[viewMonth]} {viewYear}
        </div>
        <button
          type="button"
          onClick={() => stepMonth(1)}
          aria-label="Next month"
          className="w-9 h-9 md:w-8 md:h-8 inline-flex items-center justify-center rounded-[6px] border border-white/10 bg-[#08090a] text-ink-2 hover:text-bone"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-mono text-ink-3">
        {WEEKDAYS.map((wd) => (
          <div key={wd} className="py-1">
            {wd}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {cells.map((day, idx) => {
          if (day === null) return <div key={`empty-${idx}`} />;
          const iso = toIsoDate(viewYear, viewMonth, day);
          const isSelected = iso === value;
          const isToday = iso === today.iso;
          return (
            <button
              key={iso}
              type="button"
              aria-label={formatReadable(iso)}
              aria-pressed={isSelected}
              onClick={() => commitDate(iso)}
              className={`h-10 md:h-8 rounded-[6px] font-mono tabular-nums text-xs transition-colors ${
                isSelected
                  ? "bg-prism text-canvas font-semibold"
                  : isToday
                    ? "border border-prism/50 bg-prism/10 text-prism-hi font-medium"
                    : "text-ink-2 hover:bg-white/[0.06] hover:text-bone"
              }`}
            >
              {day}
            </button>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2 pt-2 border-t border-white/[0.08]">
        {allowClear ? (
          <button
            type="button"
            onClick={() => commitDate("")}
            className="h-9 md:h-7 px-3 rounded-[6px] border border-white/10 bg-[#08090a] text-xs text-ink-2 hover:text-bone"
          >
            Clear
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={() => commitDate(today.iso)}
          className="h-9 md:h-7 px-3 rounded-[6px] border border-prism/35 bg-prism/10 text-xs font-medium text-prism-hi hover:bg-prism/20"
        >
          Today
        </button>
      </div>
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={dataTestId}
        onClick={handleOpen}
        className={`inline-flex items-center justify-between gap-1.5 text-left cursor-pointer disabled:opacity-50 focus:outline-none focus-visible:border-prism/70 focus-visible:ring-1 focus-visible:ring-prism/35 ${
          open ? "!border-prism/60" : ""
        } ${className}`}
      >
        <span className={`truncate min-w-0 font-mono tabular-nums ${value ? "text-bone" : "text-ink-3"}`}>
          {value ? formatReadable(value) : placeholder}
        </span>
        <Calendar className="w-3.5 h-3.5 shrink-0 text-ink-3" />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open &&
              (isMobile ? (
                <motion.div
                  key="prism-date-sheet-backdrop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14, ease: TACTICAL_EASE }}
                  onClick={() => setOpen(false)}
                  className="no-print fixed inset-0 z-[90] bg-black/72 backdrop-blur-[2px] flex items-end justify-center"
                >
                  <motion.div
                    ref={panelRef}
                    key="prism-date-sheet"
                    role="dialog"
                    aria-modal="true"
                    aria-label={titleLabel}
                    initial={{ y: "100%" }}
                    animate={{ y: 0 }}
                    exit={{ y: "100%" }}
                    transition={{ duration: 0.22, ease: TACTICAL_EASE }}
                    onClick={(e) => e.stopPropagation()}
                    className="w-full rounded-t-[14px] border-t border-x border-white/15 bg-[#101214] shadow-2xl overflow-hidden prism-safe-bottom"
                  >
                    <div className="pt-2.5 pb-1 flex justify-center" aria-hidden="true">
                      <div className="w-9 h-1 rounded-full bg-white/20" />
                    </div>
                    <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-white/[0.08]">
                      <span className="text-sm font-semibold text-bone truncate">{titleLabel}</span>
                      <button
                        type="button"
                        onClick={() => setOpen(false)}
                        aria-label={`Close ${titleLabel}`}
                        className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-[6px] border border-white/[0.08] bg-[#171a1f] text-ink-2"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    {calendarBody}
                  </motion.div>
                </motion.div>
              ) : (
                <motion.div
                  ref={panelRef}
                  key="prism-date-popover"
                  role="dialog"
                  aria-label={titleLabel}
                  initial={{ opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -3, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: TACTICAL_EASE }}
                  style={{ position: "fixed", top: pos.top, bottom: pos.bottom, left: pos.left, width: 280 }}
                  className="no-print z-[90] rounded-[8px] border border-white/15 bg-[#101214]/98 backdrop-blur-md shadow-2xl overflow-hidden"
                >
                  {calendarBody}
                </motion.div>
              ))}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
};
