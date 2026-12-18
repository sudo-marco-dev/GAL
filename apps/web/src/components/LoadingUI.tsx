import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { AlertTriangle, Loader2, RefreshCw, X } from "lucide-react";

interface GlobalLoadingContextValue {
  activeCount: number;
  setBusy: (key: string, busy: boolean) => void;
}

const GlobalLoadingContext = createContext<GlobalLoadingContextValue>({
  activeCount: 0,
  setBusy: () => {},
});

export const GlobalLoadingProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [busyKeys, setBusyKeys] = useState<Set<string>>(() => new Set());

  const setBusy = useCallback((key: string, busy: boolean) => {
    setBusyKeys((prev) => {
      const has = prev.has(key);
      if (has === busy) return prev;
      const next = new Set(prev);
      if (busy) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const value = useMemo(
    () => ({ activeCount: busyKeys.size, setBusy }),
    [busyKeys.size, setBusy],
  );

  return (
    <GlobalLoadingContext.Provider value={value}>
      {children}
    </GlobalLoadingContext.Provider>
  );
};

export function useGlobalLoadingIndicator(key: string, busy: boolean): void {
  const { setBusy } = useContext(GlobalLoadingContext);
  useEffect(() => {
    setBusy(key, busy);
    return () => setBusy(key, false);
  }, [key, busy, setBusy]);
}

export function useGlobalLoadingActive(): boolean {
  return useContext(GlobalLoadingContext).activeCount > 0;
}

export function isAbortError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DOMException && err.name === "AbortError") return true;
  if (typeof err === "object" && "name" in err && (err as { name: unknown }).name === "AbortError") {
    return true;
  }
  return false;
}

export const TopProgressBar: React.FC<{ active: boolean }> = ({ active }) => {
  if (!active) return null;
  return (
    <div
      role="progressbar"
      aria-label="Loading content"
      aria-busy="true"
      className="fixed top-0 left-0 right-0 z-50 h-0.5 bg-teal-500/20 overflow-hidden pointer-events-none"
    >
      <div className="h-full w-1/3 bg-gradient-to-r from-teal-400/0 via-teal-400 to-teal-300 loading-bar-slide" />
    </div>
  );
};

export const SkeletonBlock: React.FC<{ className?: string }> = ({ className = "" }) => (
  <div
    aria-hidden="true"
    className={`rounded bg-white/[0.06] animate-pulse ${className}`}
  />
);

export const TableSkeletonRows: React.FC<{ rows?: number; cols?: number }> = ({
  rows = 6,
  cols = 6,
}) => (
  <>
    {Array.from({ length: rows }).map((_, rIdx) => (
      <tr key={rIdx} aria-hidden="true" className="border-b border-white/5">
        {Array.from({ length: cols }).map((__, cIdx) => (
          <td key={cIdx} className="px-4 py-3">
            <SkeletonBlock
              className={
                cIdx === 0
                  ? "h-4 w-40"
                  : cIdx === cols - 1
                    ? "h-4 w-20 ml-auto"
                    : "h-4 w-20"
              }
            />
          </td>
        ))}
      </tr>
    ))}
  </>
);

export const UpdatingBadge: React.FC<{ label?: string }> = ({ label = "Updating..." }) => (
  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded border border-teal-500/30 bg-teal-500/10 text-[11px] font-medium text-teal-300">
    <Loader2 className="w-3 h-3 animate-spin" />
    {label}
  </span>
);

export const InlineErrorBanner: React.FC<{
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}> = ({ message, onRetry, onDismiss }) => (
  <div
    role="alert"
    className="rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-3"
  >
    <div className="flex items-center gap-2 min-w-0">
      <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
      <span className="truncate">{message}</span>
    </div>
    <div className="flex items-center gap-2 shrink-0">
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-rose-400/40 bg-rose-500/20 text-rose-100 hover:bg-rose-500/30 font-medium"
        >
          <RefreshCw className="w-3 h-3" />
          Retry
        </button>
      )}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="text-slate-400 hover:text-white"
        >
          Dismiss
        </button>
      )}
    </div>
  </div>
);

export interface OperationProgressModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  progress?: { done: number; total: number } | null;
  cancellable?: boolean;
  onCancel?: () => void;
}

export const OperationProgressModal: React.FC<OperationProgressModalProps> = ({
  open,
  title,
  subtitle,
  progress,
  cancellable = true,
  onCancel,
}) => {
  if (!open) return null;

  const hasDeterminate = Boolean(progress && progress.total > 0);
  const pct =
    hasDeterminate && progress
      ? Math.min(100, Math.max(0, Math.round((progress.done / progress.total) * 100)))
      : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="operation-progress-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4"
    >
      <div className="w-full max-w-md rounded-xl border border-white/15 bg-[#12161d] p-5 shadow-2xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg border border-teal-500/30 bg-teal-500/15 flex items-center justify-center shrink-0">
              <Loader2 className="w-4 h-4 text-teal-400 animate-spin" />
            </div>
            <div className="min-w-0">
              <h2
                id="operation-progress-title"
                className="text-sm font-semibold text-slate-100 truncate"
              >
                {title}
              </h2>
              {subtitle && (
                <p className="text-xs text-slate-400 mt-0.5 truncate">{subtitle}</p>
              )}
            </div>
          </div>
          {cancellable && onCancel && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel operation"
              className="text-slate-400 hover:text-white p-1"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="h-2 w-full rounded-full bg-[#0b0d11] border border-white/10 overflow-hidden">
            {pct !== null ? (
              <div
                className="h-full bg-teal-500 transition-all duration-200"
                style={{ width: `${pct}%` }}
              />
            ) : (
              <div className="h-full w-2/5 bg-teal-400 rounded-full loading-bar-slide" />
            )}
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
            <span>
              {hasDeterminate && progress
                ? `${progress.done} of ${progress.total} processed`
                : "Processing request..."}
            </span>
            {pct !== null && <span className="text-teal-300">{pct}%</span>}
          </div>
        </div>

        {cancellable && onCancel && (
          <div className="flex justify-end pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="px-3 py-1.5 rounded-md border border-white/10 bg-[#0b0d11] text-xs font-medium text-slate-300 hover:text-white hover:border-rose-500/50"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
