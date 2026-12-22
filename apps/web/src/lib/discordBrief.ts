import type { DebriefSessionResponse, OverviewAnalyticsResponse } from "./api";

export function formatDebriefDiscordBrief(
  data: DebriefSessionResponse,
  opts?: { rosterName?: string | null },
): string {
  const d = data.debrief;
  const s = data.session;
  const header = s
    ? `**PRISM Debrief · ${s.label}**${opts?.rosterName ? ` (${opts.rosterName})` : ""}`
    : "**PRISM Session Debrief**";
  const record = `Record: **${d.wins}W–${d.losses}L${d.draws > 0 ? `–${d.draws}D` : ""}** across ${d.mapsCount} map${d.mapsCount === 1 ? "" : "s"}`;
  const dmgStr = d.kpis.dmgPerMap !== null ? ` · DMG/map: **${Math.round(d.kpis.dmgPerMap)}**` : "";
  const tradedStr = d.kpis.deathsTradedPct !== null ? ` · Traded: **${d.kpis.deathsTradedPct.toFixed(1)}%**` : "";
  const kpis = `Rating: **${d.kpis.rating.toFixed(2)}** · K/D: **${d.kpis.kd.toFixed(2)}**${dmgStr}${tradedStr}`;

  const lines: string[] = [header, record, kpis];

  const topPlayers = [...(d.playerCards ?? [])]
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 5);
  if (topPlayers.length > 0) {
    lines.push("", "**Top performers**");
    for (const p of topPlayers) {
      lines.push(
        `- ${p.ign}: **${p.rating.toFixed(2)}** RTG · ${p.kills}/${p.deaths} (${p.kd.toFixed(2)} K/D) · ${p.trades ?? 0}T`,
      );
    }
  }

  const worked = (d.whatWorked ?? []).slice(0, 3);
  if (worked.length > 0) {
    lines.push("", "**What worked**");
    for (const w of worked) lines.push(`- ${w.title}${w.metric ? ` (${w.metric})` : ""}`);
  }

  const fixes = (d.focusNext ?? []).slice(0, 3);
  if (fixes.length > 0) {
    lines.push("", "**Priorities to fix**");
    for (const m of fixes) lines.push(`- ${m.title}${m.metricText ? ` — ${m.metricText}` : ""}`);
  }

  return lines.join("\n");
}

export function formatOverviewDiscordBrief(
  overview: OverviewAnalyticsResponse,
  opts?: { filterLabel?: string; rosterOnly?: boolean; topPlayers?: OverviewAnalyticsResponse["players"] },
): string {
  const scope = opts?.filterLabel ? ` · ${opts.filterLabel}` : "";
  const lines: string[] = [
    `**PRISM Team Stats${scope}**`,
    `Record: **${overview.wins}W–${overview.losses}L${overview.draws > 0 ? `–${overview.draws}D` : ""}** (**${overview.winRate.toFixed(1)}% WR**) across ${overview.matchCount} maps`,
  ];

  if (overview.modeBreakdown.length > 0) {
    const modeParts = overview.modeBreakdown.map(
      (m) => `${m.mode.toUpperCase()} ${m.wins}/${m.matches} (${m.winRate.toFixed(1)}%)`,
    );
    lines.push(`Modes: ${modeParts.join(" · ")}`);
  }

  const source = (opts?.topPlayers ?? overview.players).slice(0, 5);
  if (source.length > 0) {
    lines.push("", opts?.rosterOnly ? "**Roster leaders**" : "**Top lobby performers**");
    for (const p of source) {
      lines.push(
        `- ${p.ign}: **${(p.avgRating ?? 0).toFixed(2)}** RTG · ${p.kd.toFixed(2)} K/D · ${Math.round(p.adr)} ADR · ${(p.headshotPct ?? 0).toFixed(1)}% HS`,
      );
    }
  }

  return lines.join("\n");
}
