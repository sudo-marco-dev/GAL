import React, { useEffect, useState } from "react";
import { animate, useReducedMotion } from "motion/react";

interface CountUpStatProps {
  label: string;
  value: number | null;
  loading: boolean;
  helper?: string;
}

/**
 * Reactive rolling counter with tabular monospace digits.
 * Shows a subtle pulse skeleton while loading, animates 0 -> value once loaded,
 * and falls back gracefully to "—" when unavailable.
 */
export const CountUpStat: React.FC<CountUpStatProps> = ({ label, value, loading, helper }) => {
  const prefersReducedMotion = useReducedMotion();
  const [displayValue, setDisplayValue] = useState(0);

  useEffect(() => {
    if (value === null || !Number.isFinite(value)) {
      setDisplayValue(0);
      return;
    }
    const target = Math.max(0, Math.round(value));
    if (prefersReducedMotion || target === 0) {
      setDisplayValue(target);
      return;
    }

    const controls = animate(0, target, {
      duration: 1.05,
      ease: [0.16, 1, 0.3, 1],
      onUpdate(latest) {
        setDisplayValue(Math.round(latest));
      },
    });

    return () => {
      controls.stop();
    };
  }, [value, prefersReducedMotion]);

  return (
    <div className="rounded-lg border border-white/[0.09] bg-surface/90 px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col gap-1 min-w-0">
      <div className="font-mono text-[10px] sm:text-[11px] uppercase tracking-[0.09em] text-ink-3 truncate">
        {label}
      </div>
      {loading ? (
        <div
          aria-label={`Loading ${label}`}
          className="h-8 sm:h-9 w-20 rounded bg-white/[0.06] animate-pulse mt-0.5"
        />
      ) : value === null ? (
        <div className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-ink-3 leading-tight">
          —
        </div>
      ) : (
        <div
          aria-label={`${label}: ${value.toLocaleString()}`}
          className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-bone leading-tight tracking-tight"
        >
          {displayValue.toLocaleString()}
        </div>
      )}
      {helper && (
        <div className="text-[11px] text-ink-3 truncate">{helper}</div>
      )}
    </div>
  );
};
