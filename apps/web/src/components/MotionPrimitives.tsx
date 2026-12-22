import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { AnimatePresence, motion, useScroll, useSpring } from "motion/react";
import { X } from "lucide-react";

/** Obsidian Zero (O3 Classic) Tactical Snap easing — crisp, zero overshoot */
export const TACTICAL_EASE = [0.2, 0, 0, 1] as const;

export const SNAP_TRANSITION = {
  fast: { duration: 0.14, ease: TACTICAL_EASE },
  base: { duration: 0.22, ease: TACTICAL_EASE },
  slow: { duration: 0.28, ease: TACTICAL_EASE },
};

/** 2px fixed top acid-lime scroll-progress hairline driven by real scroll position */
export const PrismScrollRail: React.FC = () => {
  const { scrollYProgress } = useScroll();
  const scaleX = useSpring(scrollYProgress, {
    stiffness: 420,
    damping: 44,
    restDelta: 0.001,
  });

  return (
    <motion.div
      aria-hidden="true"
      className="no-print fixed top-0 left-0 right-0 h-[2px] z-[60] origin-left bg-prism pointer-events-none"
      style={{ scaleX }}
    />
  );
};

/** Crisp page transition wrapper for route switches */
export const PageTransition: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className }) => (
  <motion.div
    initial={{ opacity: 0, y: 8 }}
    animate={{ opacity: 1, y: 0 }}
    exit={{ opacity: 0, y: -4 }}
    transition={SNAP_TRANSITION.base}
    className={className}
  >
    {children}
  </motion.div>
);

/** Scroll-triggered detent reveal (once-only, GPU-composited transform/opacity) */
export const RevealBlock: React.FC<{
  children: React.ReactNode;
  delay?: number;
  className?: string;
}> = ({ children, delay = 0, className }) => (
  <motion.div
    initial={{ opacity: 0, y: 10 }}
    whileInView={{ opacity: 1, y: 0 }}
    viewport={{ once: true, amount: "some" }}
    transition={{ duration: 0.26, delay, ease: TACTICAL_EASE }}
    className={className}
  >
    {children}
  </motion.div>
);

/** Animated modal backdrop + crisp Obsidian detent panel */
export const ModalDetent: React.FC<{
  open: boolean;
  onBackdropClick?: () => void;
  ariaLabelledBy?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
}> = ({ open, onBackdropClick, ariaLabelledBy, children, maxWidthClass = "max-w-sm" }) => (
  <AnimatePresence>
    {open && (
      <motion.div
        key="prism-modal-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby={ariaLabelledBy}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={SNAP_TRANSITION.fast}
        className="no-print fixed inset-0 z-50 bg-black/72 backdrop-blur-sm flex items-center justify-center p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && onBackdropClick) onBackdropClick();
        }}
      >
        <motion.div
          key="prism-modal-card"
          initial={{ opacity: 0, y: 10, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 6, scale: 0.98 }}
          transition={SNAP_TRANSITION.base}
          className={`prism-ticks w-full ${maxWidthClass} rounded-[10px] border border-white/15 bg-surface p-6 shadow-2xl`}
        >
          {children}
        </motion.div>
      </motion.div>
    )}
  </AnimatePresence>
);

/** Slide-up Obsidian Zero mobile bottom sheet with scroll containment & Esc dismiss */
export const MobileSheet: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxHeightClass?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}> = ({
  open,
  onClose,
  title,
  subtitle,
  maxHeightClass = "max-h-[82dvh]",
  headerRight,
  children,
  testId,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="prism-sheet-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          data-testid={testId}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={SNAP_TRANSITION.fast}
          onClick={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
          className="no-print fixed inset-0 z-[65] bg-black/70 backdrop-blur-[2px] flex items-end justify-center lg:hidden"
        >
          <motion.div
            key="prism-sheet-panel"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ duration: 0.24, ease: TACTICAL_EASE }}
            onClick={(e) => e.stopPropagation()}
            className={`w-full ${maxHeightClass} flex flex-col rounded-t-[14px] border-t border-x border-white/15 bg-surface shadow-2xl overflow-hidden prism-safe-bottom`}
          >
            <div className="shrink-0 pt-2 pb-1 flex justify-center" aria-hidden="true">
              <div className="w-9 h-1 rounded-full bg-white/20" />
            </div>
            <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2 border-b border-white/[0.08]">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-bone truncate leading-tight">{title}</h2>
                {subtitle && (
                  <p className="text-[11px] font-mono text-ink-3 truncate mt-0.5">{subtitle}</p>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {headerRight}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={`Close ${title}`}
                  className="p-1.5 rounded-[6px] border border-white/[0.08] bg-raised text-ink-2 hover:text-bone"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3">
              {children}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/** Subtle optical reticle SVG backdrop for Auth / Onboarding gates */
export const TacticalReticleBg: React.FC = () => (
  <svg
    aria-hidden="true"
    viewBox="0 0 1280 760"
    preserveAspectRatio="xMidYMid slice"
    className="pointer-events-none fixed inset-0 w-full h-full opacity-90"
  >
    <circle
      cx="920"
      cy="360"
      r="210"
      fill="none"
      stroke="rgba(212,255,59,0.14)"
      strokeWidth="1"
      strokeDasharray="4 8"
    />
    <circle
      cx="920"
      cy="360"
      r="315"
      fill="none"
      stroke="rgba(244,245,247,0.05)"
      strokeWidth="1"
    />
    <line x1="0" y1="360" x2="1280" y2="360" stroke="rgba(244,245,247,0.045)" strokeWidth="1" />
    <line x1="920" y1="0" x2="920" y2="760" stroke="rgba(212,255,59,0.09)" strokeWidth="1" />
    <circle cx="920" cy="360" r="3" fill="rgba(212,255,59,0.55)" />
  </svg>
);

interface ToastItem {
  id: number;
  message: string;
}

interface ToastContextValue {
  pushToast: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({ pushToast: () => {} });

export const PrismToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const pushToast = useCallback((message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2600);
  }, []);

  return (
    <ToastContext.Provider value={{ pushToast }}>
      {children}
      <div
        aria-live="polite"
        className="no-print fixed bottom-5 right-5 z-[70] flex flex-col gap-2 pointer-events-none"
      >
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, y: 6 }}
              transition={SNAP_TRANSITION.base}
              className="pointer-events-auto flex items-center gap-2.5 px-3.5 py-2.5 min-w-[230px] rounded-[6px] border border-white/15 border-l-2 border-l-prism bg-raised text-xs text-bone shadow-2xl"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-prism shrink-0" />
              <span>{t.message}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
};

export function usePrismToast(): (message: string) => void {
  return useContext(ToastContext).pushToast;
}
