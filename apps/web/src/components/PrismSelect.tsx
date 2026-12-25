import React, {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import { TACTICAL_EASE } from "./MotionPrimitives";

export interface PrismSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface PrismSelectChangeEvent {
  target: {
    value: string;
    name?: string;
  };
}

export interface PrismSelectProps {
  id?: string;
  name?: string;
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (e: PrismSelectChangeEvent) => void;
  disabled?: boolean;
  required?: boolean;
  title?: string;
  placeholder?: string;
  sheetTitle?: string;
  className?: string;
  options?: PrismSelectOption[];
  children?: React.ReactNode;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "data-testid"?: string;
}

function extractText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

function parseOptionsFromChildren(
  children: React.ReactNode,
  group?: string,
): PrismSelectOption[] {
  const out: PrismSelectOption[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === Fragment) {
      const props = child.props as { children?: React.ReactNode };
      out.push(...parseOptionsFromChildren(props.children, group));
      return;
    }
    if (child.type === "optgroup") {
      const props = child.props as { label?: string; children?: React.ReactNode };
      out.push(...parseOptionsFromChildren(props.children, props.label ?? group));
      return;
    }
    if (child.type === "option") {
      const props = child.props as {
        value?: string | number;
        disabled?: boolean;
        children?: React.ReactNode;
      };
      const label = extractText(props.children).replace(/\s+/g, " ").trim();
      const rawVal = props.value !== undefined ? String(props.value) : label;
      out.push({
        value: rawVal,
        label: label || rawVal,
        disabled: Boolean(props.disabled),
        group,
      });
    }
  });
  return out;
}

export const PrismSelect: React.FC<PrismSelectProps> = ({
  id,
  name,
  value,
  defaultValue,
  onChange,
  disabled = false,
  title,
  placeholder,
  sheetTitle,
  className = "",
  options: optionsProp,
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "data-testid": dataTestId,
}) => {
  const parsedOptions = useMemo(
    () => optionsProp ?? parseOptionsFromChildren(children),
    [optionsProp, children],
  );

  const [internalValue, setInternalValue] = useState<string>(() =>
    defaultValue !== undefined
      ? String(defaultValue)
      : parsedOptions[0]?.value ?? "",
  );
  const currentValue = value !== undefined ? String(value) : internalValue;

  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const [popoverPos, setPopoverPos] = useState<{
    top?: number;
    bottom?: number;
    left: number;
    minWidth: number;
    maxWidth: number;
    maxHeight: number;
  }>({ top: 0, left: 0, minWidth: 160, maxWidth: 320, maxHeight: 280 });
  const [dragOffsetY, setDragOffsetY] = useState(0);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dragStartRef = useRef<{ y: number; t: number } | null>(null);
  const listboxId = useMemo(
    () => `prism-listbox-${id ?? Math.random().toString(36).slice(2, 9)}`,
    [id],
  );

  const selectedOption = useMemo(
    () => parsedOptions.find((o) => o.value === currentValue),
    [parsedOptions, currentValue],
  );

  const showSearch = isMobile ? parsedOptions.length >= 8 : parsedOptions.length >= 10;

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return parsedOptions;
    return parsedOptions.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.group && o.group.toLowerCase().includes(q)),
    );
  }, [parsedOptions, search]);

  const groupedOptions = useMemo(() => {
    const groups: Array<{ label: string | null; items: Array<{ opt: PrismSelectOption; idx: number }> }> = [];
    filteredOptions.forEach((opt, idx) => {
      const key = opt.group ?? null;
      const last = groups[groups.length - 1];
      if (!last || last.label !== key) {
        groups.push({ label: key, items: [{ opt, idx }] });
      } else {
        last.items.push({ opt, idx });
      }
    });
    return groups;
  }, [filteredOptions]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const mobile = vw < 768;
    setIsMobile(mobile);
    if (mobile) return;

    const spaceBelow = vh - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUp = spaceBelow < 220 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(300, openUp ? spaceAbove : spaceBelow));
    const minWidth = Math.max(168, rect.width);
    const maxWidth = Math.min(360, vw - 24);
    let left = rect.left;
    if (left + minWidth > vw - 12) {
      left = Math.max(12, vw - 12 - minWidth);
    }

    setPopoverPos(
      openUp
        ? { bottom: vh - rect.top + 6, left, minWidth, maxWidth, maxHeight }
        : { top: rect.bottom + 6, left, minWidth, maxWidth, maxHeight },
    );
  }, []);

  const closeMenu = useCallback((returnFocus = false) => {
    setOpen(false);
    setSearch("");
    setDragOffsetY(0);
    dragStartRef.current = null;
    if (returnFocus) {
      triggerRef.current?.focus();
    }
  }, []);

  const selectValue = useCallback(
    (nextVal: string) => {
      if (value === undefined) {
        setInternalValue(nextVal);
      }
      onChange?.({ target: { value: nextVal, name } });
      closeMenu(true);
    },
    [value, onChange, name, closeMenu],
  );

  const openMenu = useCallback(() => {
    if (disabled) return;
    updatePosition();
    const curIdx = parsedOptions.findIndex((o) => o.value === currentValue && !o.disabled);
    setActiveIndex(curIdx >= 0 ? curIdx : parsedOptions.findIndex((o) => !o.disabled));
    setOpen(true);
  }, [disabled, updatePosition, parsedOptions, currentValue]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onResize = () => updatePosition();
    const onScroll = (e: Event) => {
      if (panelRef.current?.contains(e.target as Node)) return;
      if (!isMobile) updatePosition();
    };
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        !triggerRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      ) {
        closeMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeMenu(true);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((prev) => {
          for (let step = 1; step <= filteredOptions.length; step += 1) {
            const next = (prev + step + filteredOptions.length) % filteredOptions.length;
            if (!filteredOptions[next]?.disabled) return next;
          }
          return prev;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((prev) => {
          for (let step = 1; step <= filteredOptions.length; step += 1) {
            const next = (prev - step + filteredOptions.length) % filteredOptions.length;
            if (!filteredOptions[next]?.disabled) return next;
          }
          return prev;
        });
      } else if (e.key === "Enter" && activeIndex >= 0) {
        const opt = filteredOptions[activeIndex];
        if (opt && !opt.disabled) {
          e.preventDefault();
          selectValue(opt.value);
        }
      }
    };

    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, true);
    document.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("keydown", onKey, true);
    if (showSearch && !isMobile) {
      window.setTimeout(() => searchInputRef.current?.focus(), 10);
    }
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll, true);
      document.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, isMobile, showSearch, filteredOptions, activeIndex, updatePosition, closeMenu, selectValue]);

  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest?.("button, input")) return;
    dragStartRef.current = { y: e.clientY, t: Date.now() };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    setDragOffsetY(Math.max(0, e.clientY - dragStartRef.current.y));
  };

  const onDragEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const dy = Math.max(0, e.clientY - dragStartRef.current.y);
    const dt = Math.max(1, Date.now() - dragStartRef.current.t);
    dragStartRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    }
    if (dy > 75 || (dy > 28 && dy / dt > 0.45)) {
      closeMenu(true);
    } else {
      setDragOffsetY(0);
    }
  };

  const headerLabel = sheetTitle ?? ariaLabel ?? title ?? "Select option";
  const displayLabel = selectedOption?.label ?? placeholder ?? parsedOptions[0]?.label ?? "";

  const menuContent = (
    <div className="flex flex-col min-h-0 flex-1">
      {showSearch && (
        <div className="shrink-0 p-2 border-b border-white/[0.08]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-ink-3 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              ref={searchInputRef}
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActiveIndex(0);
              }}
              placeholder="Filter options..."
              aria-label="Filter options"
              className="w-full h-9 md:h-8 rounded-md border border-white/10 bg-[#08090a] pl-8 pr-2.5 text-base md:text-xs text-bone placeholder:text-ink-3 focus:outline-none focus:border-prism/60"
            />
          </div>
        </div>
      )}
      <div
        id={listboxId}
        role="listbox"
        aria-label={headerLabel}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-1.5 space-y-0.5"
      >
        {filteredOptions.length === 0 ? (
          <div className="px-3 py-4 text-center text-xs text-ink-3">No matching options</div>
        ) : (
          groupedOptions.map((grp, gIdx) => (
            <div key={grp.label ?? `g-${gIdx}`} className={gIdx > 0 ? "pt-1.5 mt-1 border-t border-white/[0.06]" : ""}>
              {grp.label && (
                <div className="px-2.5 py-1 text-[11px] font-medium text-ink-3">
                  {grp.label}
                </div>
              )}
              {grp.items.map(({ opt, idx }) => {
                const selected = opt.value === currentValue;
                const focused = idx === activeIndex;
                return (
                  <button
                    key={`${opt.value}-${idx}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={opt.disabled}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectValue(opt.value)}
                    className={`w-full flex items-center justify-between gap-3 rounded-[8px] md:rounded-[6px] px-3 min-h-[48px] md:min-h-[34px] py-2 md:py-1.5 text-left text-sm md:text-xs transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                      selected
                        ? "bg-prism/12 text-bone font-medium"
                        : focused
                          ? "bg-white/[0.06] text-bone"
                          : "text-ink-2 hover:bg-white/[0.05] hover:text-bone"
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isMobile ? (
                      <span
                        aria-hidden="true"
                        className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                          selected
                            ? "border-prism bg-prism/20"
                            : "border-white/25 bg-transparent"
                        }`}
                      >
                        {selected && <span className="w-2.5 h-2.5 rounded-full bg-prism" />}
                      </span>
                    ) : (
                      selected && <Check className="w-3.5 h-3.5 text-prism shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        data-testid={dataTestId}
        title={title}
        disabled={disabled}
        onClick={() => (open ? closeMenu(false) : openMenu())}
        className={`inline-flex items-center justify-between gap-1.5 text-left cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:border-prism/70 focus-visible:ring-1 focus-visible:ring-prism/35 ${
          open ? "!border-prism/60" : ""
        } ${className}`}
      >
        <span className={`truncate min-w-0 ${!selectedOption && placeholder ? "text-ink-3" : ""}`}>
          {displayLabel}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 shrink-0 text-ink-3 transition-transform duration-150 ${
            open ? "rotate-180 text-prism" : ""
          }`}
        />
      </button>

      {typeof document !== "undefined" &&
        createPortal(
          <AnimatePresence>
            {open &&
              (isMobile ? (
                <motion.div
                  key="prism-select-sheet-backdrop"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14, ease: TACTICAL_EASE }}
                  onClick={() => closeMenu(true)}
                  className="no-print fixed inset-0 z-[90] bg-black/72 backdrop-blur-[2px] flex items-end justify-center"
                >
                  <motion.div
                    ref={panelRef}
                    key="prism-select-sheet"
                    initial={{ y: "100%" }}
                    animate={{ y: dragOffsetY }}
                    exit={{ y: "100%" }}
                    transition={
                      dragStartRef.current
                        ? { duration: 0 }
                        : { duration: 0.22, ease: TACTICAL_EASE }
                    }
                    onClick={(e) => e.stopPropagation()}
                    className="w-full max-h-[75dvh] flex flex-col rounded-t-[14px] border-t border-x border-white/15 bg-[#101214] shadow-2xl overflow-hidden prism-safe-bottom"
                  >
                    <div
                      className="shrink-0 touch-none cursor-grab active:cursor-grabbing"
                      onPointerDown={onDragStart}
                      onPointerMove={onDragMove}
                      onPointerUp={onDragEnd}
                      onPointerCancel={onDragEnd}
                    >
                      <div className="pt-2.5 pb-1 flex justify-center" aria-hidden="true">
                        <div className="w-9 h-1 rounded-full bg-white/20" />
                      </div>
                      <div className="flex items-center justify-between gap-2 px-4 py-2 border-b border-white/[0.08]">
                        <span className="text-sm font-semibold text-bone truncate">{headerLabel}</span>
                        <button
                          type="button"
                          onClick={() => closeMenu(true)}
                          aria-label={`Close ${headerLabel}`}
                          className="min-w-[38px] min-h-[38px] inline-flex items-center justify-center rounded-[6px] border border-white/[0.08] bg-[#171a1f] text-ink-2"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                    {menuContent}
                  </motion.div>
                </motion.div>
              ) : (
                <motion.div
                  ref={panelRef}
                  key="prism-select-popover"
                  initial={{ opacity: 0, y: -4, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -3, scale: 0.98 }}
                  transition={{ duration: 0.14, ease: TACTICAL_EASE }}
                  style={{
                    position: "fixed",
                    top: popoverPos.top,
                    bottom: popoverPos.bottom,
                    left: popoverPos.left,
                    minWidth: popoverPos.minWidth,
                    maxWidth: popoverPos.maxWidth,
                    maxHeight: popoverPos.maxHeight,
                  }}
                  className="no-print z-[90] flex flex-col rounded-[8px] border border-white/15 bg-[#101214]/98 backdrop-blur-md shadow-2xl overflow-hidden"
                >
                  {menuContent}
                </motion.div>
              ))}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
};
