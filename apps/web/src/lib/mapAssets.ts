/** Map asset helper: prefer sibling .webp for built-in map layers with automatic .png fallback. */

const WEBP_ELIGIBLE_MAP_RE = /^\/maps\/(?:ingame|tactical|v1)\/[^/?#]+\.png$/i;

export function toPreferredMapWebp(url: string): string {
  if (!url) return url;
  if (WEBP_ELIGIBLE_MAP_RE.test(url)) {
    return url.replace(/\.png$/i, ".webp");
  }
  return url;
}

export function loadMapImageWithFallback(
  url: string,
  callbacks: {
    onLoad: (img: HTMLImageElement) => void;
    onError: () => void;
    isCancelled: () => boolean;
  },
): void {
  const preferred = toPreferredMapWebp(url);
  const canFallback = preferred !== url;

  const img = new Image();
  img.onload = () => {
    if (callbacks.isCancelled()) return;
    callbacks.onLoad(img);
  };
  img.onerror = () => {
    if (callbacks.isCancelled()) return;
    if (canFallback) {
      const fallbackImg = new Image();
      fallbackImg.onload = () => {
        if (callbacks.isCancelled()) return;
        callbacks.onLoad(fallbackImg);
      };
      fallbackImg.onerror = () => {
        if (callbacks.isCancelled()) return;
        callbacks.onError();
      };
      fallbackImg.src = url;
    } else {
      callbacks.onError();
    }
  };
  img.src = preferred;
}
