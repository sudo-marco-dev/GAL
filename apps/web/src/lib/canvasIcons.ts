import { lookupWeapon, type UtilityProjectile } from "@codm/replay-parser";

export interface UtilityImpactBadge {
  objectId: number;
  impact: string;
  impactReason?: string;
  itemName?: string;
}

function drawEffectivenessBadge(
  ctx: CanvasRenderingContext2D,
  bx: number,
  by: number,
  impact: string | undefined,
): void {
  if (!impact) return;
  const good = impact === "Direct" || impact === "Pressure" || impact === "Intercepted";
  ctx.save();
  ctx.beginPath();
  ctx.arc(bx, by, 5.2, 0, Math.PI * 2);
  ctx.fillStyle = good ? "#16a34a" : "#dc2626";
  ctx.fill();
  ctx.strokeStyle = "#08090a";
  ctx.lineWidth = 1.2;
  ctx.stroke();

  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  if (good) {
    ctx.moveTo(bx - 2.3, by + 0.1);
    ctx.lineTo(bx - 0.5, by + 2.0);
    ctx.lineTo(bx + 2.5, by - 1.8);
  } else {
    ctx.moveTo(bx - 2.0, by - 2.0);
    ctx.lineTo(bx + 2.0, by + 2.0);
    ctx.moveTo(bx + 2.0, by - 2.0);
    ctx.lineTo(bx - 2.0, by + 2.0);
  }
  ctx.stroke();
  ctx.restore();
}

function drawTrophyGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.strokeStyle = "#ffffff";
  ctx.fillStyle = "#ffffff";
  ctx.lineWidth = 1.4;
  ctx.lineCap = "round";
  // Tripod legs
  ctx.beginPath();
  ctx.moveTo(cx, cy + 0.5);
  ctx.lineTo(cx - 3.6, cy + 4.4);
  ctx.moveTo(cx, cy + 0.5);
  ctx.lineTo(cx + 3.6, cy + 4.4);
  ctx.moveTo(cx, cy + 0.5);
  ctx.lineTo(cx, cy + 4.8);
  ctx.stroke();
  // Dish / sensor head
  ctx.beginPath();
  ctx.arc(cx, cy - 1.4, 3.8, Math.PI * 1.1, Math.PI * 1.9);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy - 1.2, 1.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawSmokePuffGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.fillStyle = "#f8fafc";
  ctx.beginPath();
  ctx.arc(cx - 2.4, cy + 1.2, 2.3, 0, Math.PI * 2);
  ctx.arc(cx + 2.3, cy + 1.2, 2.2, 0, Math.PI * 2);
  ctx.arc(cx, cy - 1.2, 2.9, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawGrenadeGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.2;
  // Canister body
  ctx.beginPath();
  ctx.ellipse(cx, cy + 1.2, 2.8, 3.6, 0, 0, Math.PI * 2);
  ctx.fill();
  // Spoon & pin neck
  ctx.beginPath();
  ctx.moveTo(cx - 1.4, cy - 3.2);
  ctx.lineTo(cx + 1.6, cy - 3.2);
  ctx.moveTo(cx + 2.0, cy - 3.2);
  ctx.lineTo(cx + 3.2, cy - 1.6);
  ctx.stroke();
  ctx.restore();
}

function drawFlameGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.fillStyle = "#fde047";
  ctx.beginPath();
  ctx.moveTo(cx, cy - 4.8);
  ctx.quadraticCurveTo(cx + 4.4, cy - 0.5, cx + 2.4, cy + 3.8);
  ctx.quadraticCurveTo(cx, cy + 4.8, cx - 2.4, cy + 3.8);
  ctx.quadraticCurveTo(cx - 4.4, cy - 0.5, cx, cy - 4.8);
  ctx.fill();
  ctx.restore();
}

function drawStarburstGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number): void {
  ctx.save();
  ctx.strokeStyle = "#f8fafc";
  ctx.lineWidth = 1.3;
  ctx.lineCap = "round";
  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * 1.2, cy + Math.sin(a) * 1.2);
    ctx.lineTo(cx + Math.cos(a) * 4.4, cy + Math.sin(a) * 4.4);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawUtilityEffect(
  ctx: CanvasRenderingContext2D,
  proj: UtilityProjectile,
  frameMs: number,
  toCanvas: (wx: number, wz: number) => { cx: number; cy: number },
  mapScalePx: number,
  teamColor: string,
  impactInfo?: UtilityImpactBadge,
): void {
  const name = (impactInfo?.itemName ?? lookupWeapon(proj.itemId).name ?? "").toLowerCase();
  const isFire = name.includes("thermite") || name.includes("molotov");

  const smokeDurMs = 12_000;
  const trophyDurMs = 32_000;
  const activeEndMs =
    proj.kind === "smoke"
      ? (proj.detonateMs ?? proj.landMs ?? proj.spawnMs + 1100) + smokeDurMs
      : proj.kind === "trophy"
        ? proj.spawnMs + trophyDurMs
        : (proj.detonateMs ?? proj.landMs ?? proj.spawnMs + 2800) + 2200;

  if (frameMs < proj.spawnMs || frameMs > activeEndMs) return;

  const sp = toCanvas(proj.spawnPos.x, proj.spawnPos.z);

  // Scorestreak / Hunter Killer 3D tracked path
  if (proj.path && proj.path.length > 1) {
    const ptsIn = proj.path.filter((p) => p.tMs <= frameMs);
    if (ptsIn.length > 0) {
      ctx.save();
      ctx.strokeStyle = "#c084fc";
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ptsIn.forEach((p, idx) => {
        const cp = toCanvas(p.x, p.z);
        if (idx === 0) ctx.moveTo(cp.cx, cp.cy);
        else ctx.lineTo(cp.cx, cp.cy);
      });
      ctx.stroke();
      const head = toCanvas(ptsIn[ptsIn.length - 1].x, ptsIn[ptsIn.length - 1].z);
      ctx.setLineDash([]);
      ctx.fillStyle = "#08090a";
      ctx.beginPath();
      ctx.arc(head.cx, head.cy, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#c084fc";
      ctx.lineWidth = 1.8;
      ctx.stroke();
      drawStarburstGlyph(ctx, head.cx, head.cy);
      drawEffectivenessBadge(ctx, head.cx + 7, head.cy - 7, impactInfo?.impact);
      ctx.restore();
    }
    return;
  }

  const endPos = proj.detonatePos ?? proj.landPos ?? proj.spawnPos;
  const ep = toCanvas(endPos.x, endPos.z);
  const landTime = proj.landMs ?? proj.detonateMs ?? proj.spawnMs + 900;
  const detTime = proj.detonateMs ?? landTime;
  const inFlight = frameMs < landTime;
  const uFlight =
    landTime > proj.spawnMs ? Math.min(1, Math.max(0, (frameMs - proj.spawnMs) / (landTime - proj.spawnMs))) : 1;

  // Curved flight trajectory (parabolic visual lift orthogonal to throw vector)
  const dx = ep.cx - sp.cx;
  const dy = ep.cy - sp.cy;
  const distPx = Math.hypot(dx, dy);
  const arcOffset = Math.min(24, distPx * 0.16);
  const midX = (sp.cx + ep.cx) / 2;
  const midY = (sp.cy + ep.cy) / 2 - arcOffset;

  const ringColor =
    proj.kind === "lethal"
      ? "#ff8a00"
      : proj.kind === "operator" || proj.kind === "scorestreak"
        ? "#c084fc"
        : proj.kind === "trophy" || proj.kind === "smoke"
          ? teamColor
          : "#e2e8f0";

  if (distPx > 6 && (inFlight || frameMs <= detTime + 2200)) {
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle =
      proj.kind === "lethal"
        ? "rgba(255, 138, 0, 0.78)"
        : proj.kind === "operator" || proj.kind === "scorestreak"
          ? "rgba(192, 132, 252, 0.78)"
          : "rgba(226, 232, 240, 0.65)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(sp.cx, sp.cy);
    ctx.quadraticCurveTo(midX, midY, ep.cx, ep.cy);
    ctx.stroke();
    ctx.restore();
  }

  // Animated in-flight projectile bead
  if (inFlight) {
    const t1 = 1 - uFlight;
    const fx = t1 * t1 * sp.cx + 2 * t1 * uFlight * midX + uFlight * uFlight * ep.cx;
    const fy = t1 * t1 * sp.cy + 2 * t1 * uFlight * midY + uFlight * uFlight * ep.cy;
    ctx.save();
    ctx.beginPath();
    ctx.arc(fx, fy, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = ringColor;
    ctx.fill();
    ctx.strokeStyle = "#08090a";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Smoke cloud + countdown timer
  if (proj.kind === "smoke") {
    const r = Math.max(16, 6.2 * Math.max(1, mapScalePx));
    const remSec = Math.max(0, Math.ceil((activeEndMs - frameMs) / 1000));
    const fadeAlpha = remSec <= 2 ? Math.max(0.2, (activeEndMs - frameMs) / 2000) : 1;

    ctx.save();
    ctx.globalAlpha = fadeAlpha;
    ctx.beginPath();
    ctx.arc(ep.cx, ep.cy, r, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(148, 163, 184, 0.28)";
    ctx.fill();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = "rgba(226, 232, 240, 0.55)";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);

    // Center smoke badge
    ctx.beginPath();
    ctx.arc(ep.cx, ep.cy, 9.2, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(11, 13, 17, 0.92)";
    ctx.fill();
    ctx.strokeStyle = teamColor;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    drawSmokePuffGlyph(ctx, ep.cx, ep.cy);
    drawEffectivenessBadge(ctx, ep.cx + 7.5, ep.cy - 7.5, impactInfo?.impact);

    // Countdown timer pill
    ctx.font = "700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(11, 13, 17, 0.88)";
    ctx.fillRect(ep.cx - 12, ep.cy + 10.5, 24, 12);
    ctx.fillStyle = "#f8fafc";
    ctx.fillText(`${remSec}s`, ep.cx, ep.cy + 19.5);
    ctx.restore();
    return;
  }

  // Trophy System icon + brief "Trophy" pill
  if (proj.kind === "trophy") {
    ctx.save();
    ctx.beginPath();
    ctx.arc(ep.cx, ep.cy, 9.5, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(11, 13, 17, 0.94)";
    ctx.fill();
    ctx.strokeStyle = teamColor;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    drawTrophyGlyph(ctx, ep.cx, ep.cy);
    drawEffectivenessBadge(ctx, ep.cx + 7.5, ep.cy - 7.5, impactInfo?.impact);

    if (frameMs - proj.spawnMs <= 3000) {
      ctx.font = "700 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "center";
      ctx.fillStyle = "rgba(11, 13, 17, 0.88)";
      ctx.fillRect(ep.cx - 18, ep.cy + 10.5, 36, 12);
      ctx.fillStyle = "#facc15";
      ctx.fillText("Trophy", ep.cx, ep.cy + 19.5);
    }
    ctx.restore();
    return;
  }

  // Lethal / Tactical / Molotov / Flash blast ring + badge
  const isPostDet = frameMs >= detTime;
  const blastAlpha = isPostDet ? Math.max(0.15, 1 - (frameMs - detTime) / 2200) : 0.85;
  ctx.save();
  ctx.globalAlpha = blastAlpha;

  if (isPostDet) {
    const reachM = proj.kind === "lethal" ? (isFire ? 4.5 : 6.0) : 9.0;
    const blastR = Math.max(12, Math.min(48, reachM * Math.max(1, mapScalePx)));
    ctx.beginPath();
    ctx.arc(ep.cx, ep.cy, blastR, 0, Math.PI * 2);
    ctx.fillStyle =
      proj.kind === "lethal"
        ? "rgba(255, 138, 0, 0.18)"
        : "rgba(226, 232, 240, 0.14)";
    ctx.fill();
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(ep.cx, ep.cy, 8.8, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(11, 13, 17, 0.94)";
  ctx.fill();
  ctx.strokeStyle = ringColor;
  ctx.lineWidth = 1.8;
  ctx.stroke();

  if (proj.kind === "lethal") {
    if (isFire) drawFlameGlyph(ctx, ep.cx, ep.cy);
    else drawGrenadeGlyph(ctx, ep.cx, ep.cy);
  } else {
    drawStarburstGlyph(ctx, ep.cx, ep.cy);
  }
  drawEffectivenessBadge(ctx, ep.cx + 7.2, ep.cy - 7.2, impactInfo?.impact);
  ctx.restore();
}

export function drawKnifeBadge(ctx: CanvasRenderingContext2D, px: number, py: number): void {
  // Diagonal white/silver knife silhouette at bottom-left of player dot
  const kx = px - 9.5;
  const ky = py + 5.5;
  ctx.save();
  ctx.translate(kx, ky);
  ctx.rotate(-Math.PI / 4);
  ctx.strokeStyle = "#08090a";
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(-4, 0);
  ctx.lineTo(4.5, 0);
  ctx.stroke();
  // Blade
  ctx.fillStyle = "#f8fafc";
  ctx.beginPath();
  ctx.moveTo(-0.5, -1.4);
  ctx.lineTo(5.2, 0);
  ctx.lineTo(-0.5, 1.4);
  ctx.closePath();
  ctx.fill();
  // Handle
  ctx.strokeStyle = "#facc15";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(-4.2, 0);
  ctx.lineTo(-0.8, 0);
  ctx.stroke();
  ctx.restore();

  // Yellow "knife" label below
  ctx.save();
  ctx.font = "700 9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.fillStyle = "rgba(11, 13, 17, 0.9)";
  ctx.fillRect(px - 16, py + 8.5, 32, 12);
  ctx.fillStyle = "#facc15";
  ctx.fillText("knife", px, py + 17.5);
  ctx.restore();
}

export function drawElevationTriangle(
  ctx: CanvasRenderingContext2D,
  px: number,
  py: number,
  elevation: "upper" | "level" | "lower",
): void {
  if (elevation === "level") return;
  const tx = px + 8.5;
  const ty = py - 6.5;
  ctx.save();
  ctx.beginPath();
  if (elevation === "upper") {
    ctx.moveTo(tx, ty - 4.2);
    ctx.lineTo(tx + 3.8, ty + 2.6);
    ctx.lineTo(tx - 3.8, ty + 2.6);
  } else {
    ctx.moveTo(tx, ty + 4.2);
    ctx.lineTo(tx + 3.8, ty - 2.6);
    ctx.lineTo(tx - 3.8, ty - 2.6);
  }
  ctx.closePath();
  ctx.strokeStyle = "#08090a";
  ctx.lineWidth = 2.4;
  ctx.stroke();
  ctx.fillStyle = elevation === "upper" ? "#f8fafc" : "#38bdf8";
  ctx.fill();
  ctx.restore();
}

export function drawSpawnMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  kind: "rotation_diamond" | "respawn_ring",
): void {
  ctx.save();
  if (kind === "rotation_diamond") {
    ctx.fillStyle = color;
    ctx.strokeStyle = "#08090a";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y - 5.2);
    ctx.lineTo(x + 5.2, y);
    ctx.lineTo(x, y + 5.2);
    ctx.lineTo(x - 5.2, y);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  } else {
    ctx.strokeStyle = color;
    ctx.fillStyle = "rgba(11, 13, 17, 0.55)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}
