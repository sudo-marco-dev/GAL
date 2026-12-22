import type { AffineMatrix, PixelPoint2D, SmoothWarpAnchor } from "@codm/analytics";
import type { PointGeometryShape, PointPinRecord } from "./api";

export interface StudioExportShape {
  id: string;
  label: string;
  kind: PointGeometryShape["kind"];
  shape: PointGeometryShape["shape"];
  polygon: Array<{ x: number; z: number }>;
  pixelPolygon?: PixelPoint2D[];
  center?: { x: number; z: number };
  pixelCenter?: PixelPoint2D;
}

export interface StudioExportParams {
  slug: string;
  displayName: string;
  bgStyle: "tactical" | "v1";
  shapes: StudioExportShape[];
  pins: PointPinRecord[];
  fittedMatrix: AffineMatrix;
  smoothWarpAnchors: SmoothWarpAnchor[];
  useLocalWarp: boolean;
  colorByLabel: ReadonlyMap<string, string>;
  viewRotateSteps?: number;
  mapMirrorX?: boolean;
  mapMirrorY?: boolean;
  mapOpacity?: number;
  bgImageDataUrl?: string | null;
  binGuidePolygons?: Array<{ label: string; kind: string; pixelPolygon: PixelPoint2D[] }>;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function centroidPx(poly: readonly PixelPoint2D[]): PixelPoint2D {
  if (poly.length === 0) return { x: 1000, y: 1000 };
  const sx = poly.reduce((acc, p) => acc + p.x, 0) / poly.length;
  const sy = poly.reduce((acc, p) => acc + p.y, 0) / poly.length;
  return { x: Math.round(sx * 100) / 100, y: Math.round(sy * 100) / 100 };
}

function buildMapTransformAttr(
  viewRotateSteps = 0,
  mapMirrorX = false,
  mapMirrorY = false,
): string {
  const parts: string[] = [];
  const steps = ((viewRotateSteps % 4) + 4) % 4;
  if (steps !== 0) {
    parts.push(`rotate(${steps * 90} 1000 1000)`);
  }
  if (mapMirrorX || mapMirrorY) {
    parts.push(
      `translate(1000 1000) scale(${mapMirrorX ? -1 : 1} ${mapMirrorY ? -1 : 1}) translate(-1000 -1000)`,
    );
  }
  return parts.join(" ");
}

/**
 * Generates a self-contained 2000x2000 SVG containing the map background, drawn hill/site
 * polygons, vertex markers, spawn pins, optional .bin guide contours, and a JSON <metadata> block.
 */
export function buildPointStudioSvg(params: StudioExportParams): string {
  const {
    slug,
    displayName,
    bgStyle,
    shapes,
    pins,
    fittedMatrix,
    smoothWarpAnchors,
    useLocalWarp,
    colorByLabel,
    viewRotateSteps = 0,
    mapMirrorX = false,
    mapMirrorY = false,
    mapOpacity = 0.94,
    bgImageDataUrl = null,
    binGuidePolygons = [],
  } = params;

  const mapTransform = buildMapTransformAttr(viewRotateSteps, mapMirrorX, mapMirrorY);
  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2000 2000" width="2000" height="2000" data-slug="${escapeXml(slug)}" data-style="${escapeXml(bgStyle)}">`,
    `  <rect x="0" y="0" width="2000" height="2000" fill="#08090a" />`,
  ];

  const metaPayload = {
    slug,
    displayName,
    bgStyle,
    exportedAt: new Date().toISOString(),
    fittedMatrix,
    useLocalWarp,
    smoothWarpAnchors,
    pins,
    shapes: shapes.map((s) => ({
      id: s.id,
      label: s.label,
      kind: s.kind,
      shape: s.shape,
      center: s.center,
      pixelCenter: s.pixelCenter,
      polygon: s.polygon,
      pixelPolygon: s.pixelPolygon,
    })),
  };
  lines.push(`  <metadata id="codm-point-geometry">${escapeXml(JSON.stringify(metaPayload, null, 2))}</metadata>`);

  if (bgImageDataUrl) {
    lines.push(
      `  <image href="${escapeXml(bgImageDataUrl)}" x="0" y="0" width="2000" height="2000" opacity="${mapOpacity.toFixed(2)}"${
        mapTransform ? ` transform="${mapTransform}"` : ""
      } />`,
    );
  }

  if (binGuidePolygons.length > 0) {
    lines.push(`  <g id="bin-guide" fill="none" stroke-dasharray="10 8" stroke-width="3">`);
    for (const g of binGuidePolygons) {
      if (g.pixelPolygon.length < 3) continue;
      const ptsStr = g.pixelPolygon.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
      const col = g.kind === "bomb_site" ? "#fb7185" : "#d4ff3b";
      lines.push(
        `    <polygon points="${ptsStr}" stroke="${col}" fill="${col}" fill-opacity="0.08" data-bin-label="${escapeXml(g.label)}" />`,
      );
    }
    lines.push(`  </g>`);
  }

  lines.push(`  <g id="user-shapes">`);
  for (const s of shapes) {
    const pxPoly = s.pixelPolygon;
    if (!pxPoly || pxPoly.length < 3) continue;
    const col = colorByLabel.get(s.label) ?? "#38bdf8";
    const ptsStr = pxPoly.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
    const ctr = s.pixelCenter ?? centroidPx(pxPoly);
    const pillW = Math.max(46, s.label.length * 16 + 24);
    lines.push(
      `    <polygon points="${ptsStr}" fill="${col}" fill-opacity="0.22" stroke="${col}" stroke-width="4" stroke-linejoin="round" data-label="${escapeXml(s.label)}" data-kind="${escapeXml(s.kind)}" data-pixel-polygon="${escapeXml(JSON.stringify(pxPoly))}" data-world-polygon="${escapeXml(JSON.stringify(s.polygon))}" />`,
    );
    for (const pt of pxPoly) {
      lines.push(
        `    <circle cx="${pt.x.toFixed(2)}" cy="${pt.y.toFixed(2)}" r="7" fill="${col}" stroke="#08090a" stroke-width="2" />`,
      );
    }
    lines.push(
      `    <rect x="${(ctr.x - pillW / 2).toFixed(2)}" y="${(ctr.y - 18).toFixed(2)}" width="${pillW}" height="36" rx="6" fill="#08090a" fill-opacity="0.92" stroke="${col}" stroke-width="2.5" />`,
      `    <text x="${ctr.x.toFixed(2)}" y="${(ctr.y + 7).toFixed(2)}" fill="${col}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="22" font-weight="700" text-anchor="middle">${escapeXml(s.label)}</text>`,
    );
  }
  lines.push(`  </g>`);

  lines.push(`  <g id="user-pins">`);
  for (const pin of pins) {
    const col = colorByLabel.get(pin.label) ?? "#facc15";
    const pillW = Math.max(64, pin.label.length * 13 + 22);
    lines.push(
      `    <circle cx="${pin.pixel.x.toFixed(2)}" cy="${pin.pixel.y.toFixed(2)}" r="16" fill="#08090a" fill-opacity="0.9" stroke="${col}" stroke-width="4" data-pin-label="${escapeXml(pin.label)}" data-kind="${escapeXml(pin.kind)}" data-pixel="${escapeXml(JSON.stringify(pin.pixel))}" />`,
      `    <circle cx="${pin.pixel.x.toFixed(2)}" cy="${pin.pixel.y.toFixed(2)}" r="6" fill="#ffffff" />`,
      `    <rect x="${(pin.pixel.x - pillW / 2).toFixed(2)}" y="${(pin.pixel.y - 48).toFixed(2)}" width="${pillW}" height="26" rx="4" fill="${col}" />`,
      `    <text x="${pin.pixel.x.toFixed(2)}" y="${(pin.pixel.y - 30).toFixed(2)}" fill="#08090a" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="18" font-weight="700" text-anchor="middle">${escapeXml(pin.label)}</text>`,
    );
  }
  lines.push(`  </g>`);

  lines.push(
    `  <g id="studio-badge">`,
    `    <rect x="24" y="24" width="540" height="44" rx="8" fill="#101214" fill-opacity="0.9" stroke="#334155" stroke-width="2" />`,
    `    <text x="42" y="53" fill="#e2e8f0" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="22" font-weight="700">${escapeXml(displayName.toUpperCase())} (${escapeXml(bgStyle)}) · ${shapes.length} shapes · ${pins.length} pins</text>`,
    `  </g>`,
    `</svg>`,
  );
  return lines.join("\n");
}

export interface StudioPngExportParams extends StudioExportParams {
  bgImg: HTMLImageElement | null;
  mapContrast?: number;
  binPointsPx?: PixelPoint2D[];
}

/**
 * Renders a crisp 2000x2000 PNG composite of the background map, optional .bin overlay,
 * user-drawn polygons, vertex handles, labels, and spawn pins.
 */
export async function renderPointStudioPngBlob(params: StudioPngExportParams): Promise<Blob | null> {
  if (typeof document === "undefined") return null;
  const {
    displayName,
    bgStyle,
    bgImg,
    shapes,
    pins,
    colorByLabel,
    viewRotateSteps = 0,
    mapMirrorX = false,
    mapMirrorY = false,
    mapOpacity = 0.94,
    mapContrast = 1.08,
    binPointsPx = [],
    binGuidePolygons = [],
  } = params;

  const canvas = document.createElement("canvas");
  canvas.width = 2000;
  canvas.height = 2000;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#08090a";
  ctx.fillRect(0, 0, 2000, 2000);

  if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
    ctx.save();
    ctx.globalAlpha = mapOpacity;
    ctx.filter = `contrast(${mapContrast})`;
    ctx.translate(1000, 1000);
    ctx.rotate((((viewRotateSteps % 4) + 4) % 4) * (Math.PI / 2));
    ctx.scale(mapMirrorX ? -1 : 1, mapMirrorY ? -1 : 1);
    ctx.drawImage(bgImg, -1000, -1000, 2000, 2000);
    ctx.restore();
  }

  if (binPointsPx.length > 0) {
    ctx.save();
    ctx.fillStyle = "rgba(212, 255, 59, 0.30)";
    for (const pt of binPointsPx) {
      ctx.fillRect(pt.x - 2, pt.y - 2, 4, 4);
    }
    ctx.restore();
  }

  if (binGuidePolygons.length > 0) {
    ctx.save();
    ctx.setLineDash([10, 8]);
    ctx.lineWidth = 3;
    for (const g of binGuidePolygons) {
      if (g.pixelPolygon.length < 3) continue;
      const col = g.kind === "bomb_site" ? "rgba(251, 113, 133, 0.9)" : "rgba(212, 255, 59, 0.85)";
      ctx.strokeStyle = col;
      ctx.fillStyle = g.kind === "bomb_site" ? "rgba(251, 113, 133, 0.1)" : "rgba(212, 255, 59, 0.08)";
      ctx.beginPath();
      g.pixelPolygon.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  for (const s of shapes) {
    const pxPoly = s.pixelPolygon;
    if (!pxPoly || pxPoly.length < 3) continue;
    const col = colorByLabel.get(s.label) ?? "#38bdf8";
    ctx.save();
    ctx.beginPath();
    pxPoly.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.closePath();
    ctx.fillStyle = `${col}38`;
    ctx.fill();
    ctx.strokeStyle = col;
    ctx.lineWidth = 4;
    ctx.lineJoin = "round";
    ctx.stroke();

    for (const pt of pxPoly) {
      ctx.fillStyle = col;
      ctx.strokeStyle = "#08090a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    const ctr = s.pixelCenter ?? centroidPx(pxPoly);
    ctx.font = "700 22px ui-monospace, SFMono-Regular, Menlo, monospace";
    const tw = ctx.measureText(s.label).width;
    const pw = Math.max(46, tw + 24);
    ctx.fillStyle = "rgba(11, 13, 17, 0.92)";
    ctx.fillRect(ctr.x - pw / 2, ctr.y - 18, pw, 36);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(ctr.x - pw / 2, ctr.y - 18, pw, 36);
    ctx.fillStyle = col;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(s.label, ctr.x, ctr.y + 1);
    ctx.restore();
  }

  for (const pin of pins) {
    const col = colorByLabel.get(pin.label) ?? "#facc15";
    ctx.save();
    ctx.beginPath();
    ctx.arc(pin.pixel.x, pin.pixel.y, 16, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(11, 13, 17, 0.9)";
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = col;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(pin.pixel.x, pin.pixel.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();

    ctx.font = "700 18px ui-monospace, SFMono-Regular, Menlo, monospace";
    const tw = ctx.measureText(pin.label).width;
    const pw = Math.max(64, tw + 20);
    ctx.fillStyle = col;
    ctx.fillRect(pin.pixel.x - pw / 2, pin.pixel.y - 48, pw, 26);
    ctx.fillStyle = "#08090a";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(pin.label, pin.pixel.x, pin.pixel.y - 35);
    ctx.restore();
  }

  ctx.save();
  ctx.font = "700 22px ui-monospace, SFMono-Regular, Menlo, monospace";
  const badgeText = `${displayName.toUpperCase()} (${bgStyle}) · ${shapes.length} shapes · ${pins.length} pins`;
  const bw = ctx.measureText(badgeText).width + 36;
  ctx.fillStyle = "rgba(18, 22, 29, 0.9)";
  ctx.fillRect(24, 24, bw, 44);
  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, bw, 44);
  ctx.fillStyle = "#e2e8f0";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, 42, 46);
  ctx.restore();

  return await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

/** Encodes a loaded HTMLImageElement into an inline PNG data URL so exported SVGs are self-contained. */
export function encodeImageToDataUrl(img: HTMLImageElement | null): string | null {
  if (!img || !img.complete || img.naturalWidth <= 0 || typeof document === "undefined") {
    return null;
  }
  try {
    const cvs = document.createElement("canvas");
    cvs.width = img.naturalWidth || 2000;
    cvs.height = img.naturalHeight || 2000;
    const ctx = cvs.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, cvs.width, cvs.height);
    return cvs.toDataURL("image/png");
  } catch {
    return null;
  }
}
