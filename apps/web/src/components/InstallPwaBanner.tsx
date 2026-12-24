import React from "react";
import { Download, PlusSquare, Share, X } from "lucide-react";
import { MobileSheet } from "./MotionPrimitives";

export interface InstallInstructionsSheetProps {
  open: boolean;
  onClose: () => void;
  isIos: boolean;
}

export const InstallInstructionsSheet: React.FC<InstallInstructionsSheetProps> = ({
  open,
  onClose,
  isIos,
}) => (
  <MobileSheet
    open={open}
    onClose={onClose}
    title="Install PRISM"
    subtitle="Full-screen app without browser bars"
    hideAbove="never"
    testId="pwa-install-sheet"
  >
    <div className="space-y-4 text-sm text-ink-2 leading-relaxed">
      {isIos ? (
        <>
          <p className="text-bone">Add PRISM to your Home Screen from Safari:</p>
          <ol className="space-y-3">
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-md border border-white/12 bg-[#08090a] flex items-center justify-center shrink-0 text-prism">
                <Share className="w-4 h-4" />
              </span>
              <span>Tap the <strong className="text-bone font-medium">Share</strong> button in Safari's toolbar.</span>
            </li>
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-md border border-white/12 bg-[#08090a] flex items-center justify-center shrink-0 text-prism">
                <PlusSquare className="w-4 h-4" />
              </span>
              <span>Scroll down and choose <strong className="text-bone font-medium">Add to Home Screen</strong>.</span>
            </li>
            <li className="flex items-start gap-3">
              <span className="w-7 h-7 rounded-md border border-white/12 bg-[#08090a] flex items-center justify-center shrink-0 text-prism font-mono text-xs font-semibold">
                3
              </span>
              <span>Tap <strong className="text-bone font-medium">Add</strong>, then open PRISM from your Home Screen.</span>
            </li>
          </ol>
        </>
      ) : (
        <p>
          Open your browser menu and select <strong className="text-bone font-medium">Install app</strong> or{" "}
          <strong className="text-bone font-medium">Add to Home screen</strong> to launch PRISM full-screen without an address bar.
        </p>
      )}
      <button
        type="button"
        onClick={onClose}
        className="w-full h-11 rounded-[6px] bg-bone text-canvas text-sm font-semibold active:scale-[0.99] transition-transform"
      >
        Got it
      </button>
    </div>
  </MobileSheet>
);

export interface InstallPwaBannerProps {
  canPromptNative: boolean;
  isIos: boolean;
  onInstall: () => void;
  onDismiss: () => void;
}

export const InstallPwaBanner: React.FC<InstallPwaBannerProps> = ({
  canPromptNative,
  isIos,
  onInstall,
  onDismiss,
}) => (
  <div
    data-testid="pwa-install-banner"
    className="flex items-center justify-between gap-3 rounded-[8px] border border-white/[0.1] bg-[#101214] px-3 py-2.5 text-xs"
  >
    <div className="flex items-center gap-2.5 min-w-0">
      <div className="w-8 h-8 rounded-[6px] border border-prism/35 bg-prism/10 flex items-center justify-center text-prism shrink-0">
        <Download className="w-4 h-4" />
      </div>
      <div className="min-w-0">
        <div className="font-medium text-bone truncate">Install PRISM</div>
        <div className="text-[11px] text-ink-3 truncate">
          {isIos && !canPromptNative
            ? "Add to Home Screen for full-screen view"
            : "Launch full-screen with faster replay loading"}
        </div>
      </div>
    </div>
    <div className="flex items-center gap-1.5 shrink-0">
      <button
        type="button"
        onClick={onInstall}
        className="h-9 px-3 rounded-[6px] bg-prism text-canvas text-xs font-semibold hover:bg-prism-soft transition-colors"
      >
        Install
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss install banner"
        className="h-9 w-9 inline-flex items-center justify-center rounded-[6px] border border-white/[0.08] text-ink-3 hover:text-bone transition-colors"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  </div>
);
