import { useCallback, useEffect, useState } from "react";

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const DISMISS_KEY = "prism:install-banner-dismissed";

export function detectStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === "function") {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: minimal-ui)").matches
    );
  }
  return false;
}

export function detectIosDevice(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent || "";
  const isIosUa = /iPad|iPhone|iPod/i.test(ua);
  // iPadOS 13+ reports Macintosh with touch points
  const isIpadOs =
    /Macintosh/i.test(ua) &&
    typeof window.navigator.maxTouchPoints === "number" &&
    window.navigator.maxTouchPoints > 1;
  return isIosUa || isIpadOs;
}

export function isCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(pointer: coarse)").matches;
}

function readDismissed(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage?.getItem(DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(): void {
  try {
    window.localStorage?.setItem(DISMISS_KEY, "1");
  } catch {
    // Ignore storage errors in private mode
  }
}

export interface SwUpdateHandlers {
  onUpdateReady?: (applyUpdate: () => void) => void;
}

export function registerServiceWorker(handlers: SwUpdateHandlers = {}): () => void {
  if (
    typeof window === "undefined" ||
    !("serviceWorker" in navigator) ||
    !import.meta.env.PROD
  ) {
    return () => {};
  }

  let refreshing = false;
  const onControllerChange = () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);

  let cancelled = false;
  const onLoad = () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        const promptForWorker = (worker: ServiceWorker | null) => {
          if (!worker) return;
          handlers.onUpdateReady?.(() => {
            worker.postMessage({ type: "SKIP_WAITING" });
          });
        };

        if (reg.waiting && navigator.serviceWorker.controller) {
          promptForWorker(reg.waiting);
        }

        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              promptForWorker(installing);
            }
          });
        });
      })
      .catch(() => {
        // Non-fatal: app keeps working without offline shell
      });
  };

  if (document.readyState === "complete") {
    onLoad();
  } else {
    window.addEventListener("load", onLoad, { once: true });
  }

  return () => {
    cancelled = true;
    window.removeEventListener("load", onLoad);
    navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
  };
}

let cachedDeferredPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<(ev: BeforeInstallPromptEvent | null) => void>();

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    cachedDeferredPrompt = e as BeforeInstallPromptEvent;
    promptListeners.forEach((cb) => cb(cachedDeferredPrompt));
  });
  window.addEventListener("appinstalled", () => {
    cachedDeferredPrompt = null;
    promptListeners.forEach((cb) => cb(null));
  });
}

export function usePwaInstall() {
  const [isStandalone, setIsStandalone] = useState<boolean>(() => detectStandalone());
  const [isIos] = useState<boolean>(() => detectIosDevice());
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(
    () => cachedDeferredPrompt,
  );
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissed());

  useEffect(() => {
    const onPrompt = (ev: BeforeInstallPromptEvent | null) => setDeferredPrompt(ev);
    promptListeners.add(onPrompt);

    const onInstalled = () => setIsStandalone(true);
    window.addEventListener("appinstalled", onInstalled);

    const mq =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(display-mode: standalone)")
        : null;
    const onModeChange = () => setIsStandalone(detectStandalone());
    mq?.addEventListener?.("change", onModeChange);

    return () => {
      promptListeners.delete(onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      mq?.removeEventListener?.("change", onModeChange);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<"accepted" | "dismissed" | "manual"> => {
    if (!deferredPrompt) return "manual";
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === "accepted") {
      cachedDeferredPrompt = null;
      setDeferredPrompt(null);
      setIsStandalone(true);
    }
    return choice.outcome;
  }, [deferredPrompt]);

  const dismissBanner = useCallback(() => {
    writeDismissed();
    setDismissed(true);
  }, []);

  const canInstall = !isStandalone && (Boolean(deferredPrompt) || isIos);
  const showBanner = canInstall && !dismissed;

  return {
    isStandalone,
    isIos,
    canPromptNative: Boolean(deferredPrompt),
    canInstall,
    showBanner,
    promptInstall,
    dismissBanner,
  };
}
