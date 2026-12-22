import {
  type EntitySample,
  type MatchReplayV1,
  type PlayerInfo,
  type ReplayEvent,
  ReplayDecodeError,
  type TickSample,
} from "./types.js";

const MAX_ANCHOR_DRIFT_MS = 2000;
const MAX_STALE_FILL_MS = 500;

function findTimeOffsetMs(primary: MatchReplayV1, secondary: MatchReplayV1): number | null {
  const sameSession =
    Boolean(primary.meta.matchSessionId) &&
    primary.meta.matchSessionId !== "0" &&
    primary.meta.matchSessionId === secondary.meta.matchSessionId;

  const pKills = primary.events.filter((e) => e.type === "kill");
  const sKills = secondary.events.filter((e) => e.type === "kill");

  // Try matching identical kill anchor (actorId + targetId + weaponId)
  for (const pk of pKills) {
    const match = sKills.find(
      (sk) =>
        sk.actorId === pk.actorId &&
        sk.targetId === pk.targetId &&
        sk.weaponId === pk.weaponId &&
        Math.abs(pk.tMs - sk.tMs) <= (sameSession ? 60_000 : MAX_ANCHOR_DRIFT_MS),
    );
    if (match) {
      const offset = pk.tMs - match.tMs;
      if (!sameSession && Math.abs(offset) > MAX_ANCHOR_DRIFT_MS) {
        continue;
      }
      return offset;
    }
  }

  // Fallback: earliest common kill timestamp within +-2000ms
  if (pKills.length > 0 && sKills.length > 0) {
    const dt = pKills[0].tMs - sKills[0].tMs;
    if (Math.abs(dt) <= MAX_ANCHOR_DRIFT_MS) {
      return dt;
    }
  }

  // Fallback: earliest round_start anchor within +-2000ms
  const pRound = primary.events.find((e) => e.type === "round_start");
  const sRound = secondary.events.find((e) => e.type === "round_start");
  if (pRound && sRound) {
    const dt = pRound.tMs - sRound.tMs;
    if (Math.abs(dt) <= MAX_ANCHOR_DRIFT_MS) {
      return dt;
    }
  }

  return sameSession ? 0 : null;
}

function findClosestTick(ticks: TickSample[], targetMs: number, maxDeltaMs: number): TickSample | null {
  if (ticks.length === 0) return null;
  let lo = 0;
  let hi = ticks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ticks[mid].tMs < targetMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  let best: TickSample | null = null;
  let bestDist = Infinity;
  for (const idx of [lo - 1, lo, lo + 1]) {
    if (idx >= 0 && idx < ticks.length) {
      const dist = Math.abs(ticks[idx].tMs - targetMs);
      if (dist <= maxDeltaMs && dist < bestDist) {
        bestDist = dist;
        best = ticks[idx];
      }
    }
  }
  return best;
}

function areEventsDuplicate(a: ReplayEvent, b: ReplayEvent): boolean {
  if (a.type !== b.type) return false;
  if (a.actorId !== b.actorId || a.targetId !== b.targetId) return false;
  if (a.weaponId !== b.weaponId || a.team !== b.team) return false;
  return Math.abs(a.tMs - b.tMs) <= 500;
}

/**
 * Merges multiple POV replays of the same match into a unified MatchReplayV1,
 * aligning timelines, combining povPlayerIds, filling occluded entity positions,
 * and deduplicating events.
 */
export function mergePovReplays(replays: MatchReplayV1[]): MatchReplayV1 {
  if (replays.length === 0) {
    throw new ReplayDecodeError("mergePovReplays requires at least one replay", "EMPTY_MERGE_INPUT");
  }

  const primary = replays[0];
  if (replays.length === 1) {
    return structuredClone(primary);
  }

  const merged: MatchReplayV1 = structuredClone(primary);
  const povSet = new Set<string>(merged.meta.povPlayerIds);
  const playerMap = new Map<string, PlayerInfo>(merged.players.map((p) => [p.id, p]));

  for (let i = 1; i < replays.length; i++) {
    const sec = replays[i];
    const sameSession =
      Boolean(merged.meta.matchSessionId) &&
      merged.meta.matchSessionId !== "0" &&
      merged.meta.matchSessionId === sec.meta.matchSessionId;
    const sameMapAndMode =
      merged.meta.mapId === sec.meta.mapId && merged.meta.mode === sec.meta.mode;

    if (!sameSession && !sameMapAndMode) {
      throw new ReplayDecodeError(
        `Cannot merge replay ${sec.meta.replayHash}: mismatched matchSessionId (${sec.meta.matchSessionId} != ${merged.meta.matchSessionId}) and map/mode`,
        "MERGE_MISMATCH",
      );
    }

    const offsetMs = findTimeOffsetMs(merged, sec);
    if (offsetMs === null) {
      throw new ReplayDecodeError(
        `Cannot align replay ${sec.meta.replayHash}: no common kill or round anchor within ±${MAX_ANCHOR_DRIFT_MS}ms`,
        "MERGE_ALIGNMENT_FAILED",
      );
    }

    for (const povId of sec.meta.povPlayerIds) {
      povSet.add(povId);
    }

    // Merge players & stats
    for (const sp of sec.players) {
      const existing = playerMap.get(sp.id);
      if (!existing) {
        const clone = structuredClone(sp);
        if (povSet.has(clone.id)) clone.isPov = true;
        playerMap.set(clone.id, clone);
        merged.players.push(clone);
      } else {
        if (povSet.has(existing.id) || sp.isPov) {
          existing.isPov = true;
        }
        for (const wid of sp.weaponLoadouts) {
          if (!existing.weaponLoadouts.includes(wid)) {
            existing.weaponLoadouts.push(wid);
          }
        }
        if (existing.equippedOperatorSkillId === undefined && sp.equippedOperatorSkillId !== undefined) {
          existing.equippedOperatorSkillId = sp.equippedOperatorSkillId;
        }
        if ((!existing.equippedScorestreaks || existing.equippedScorestreaks.length === 0) && sp.equippedScorestreaks?.length) {
          existing.equippedScorestreaks = [...sp.equippedScorestreaks];
        }
        if (existing.stats.kills === 0 && sp.stats.kills > 0) existing.stats.kills = sp.stats.kills;
        if (existing.stats.deaths === 0 && sp.stats.deaths > 0) existing.stats.deaths = sp.stats.deaths;
        if (existing.stats.assists === 0 && sp.stats.assists > 0) existing.stats.assists = sp.stats.assists;
        if (existing.stats.score === 0 && sp.stats.score > 0) existing.stats.score = sp.stats.score;
        if (existing.stats.damage === 0 && sp.stats.damage > 0) existing.stats.damage = sp.stats.damage;
        if (existing.stats.objectiveTicks === 0 && sp.stats.objectiveTicks > 0) {
          existing.stats.objectiveTicks = sp.stats.objectiveTicks;
        }
        if (!existing.profile && sp.profile) {
          existing.profile = structuredClone(sp.profile);
        } else if (existing.profile && sp.profile) {
          if (!existing.profile.ispCarrier && sp.profile.ispCarrier) {
            existing.profile.ispCarrier = sp.profile.ispCarrier;
          }
          if (!existing.profile.networkType && sp.profile.networkType) {
            existing.profile.networkType = sp.profile.networkType;
          }
          if (!existing.profile.deviceModel && sp.profile.deviceModel) {
            existing.profile.deviceModel = sp.profile.deviceModel;
          }
          if (!existing.profile.osVersion && sp.profile.osVersion) {
            existing.profile.osVersion = sp.profile.osVersion;
          }
          if (!existing.profile.gpu && sp.profile.gpu) {
            existing.profile.gpu = sp.profile.gpu;
          }
          if (existing.profile.avgPingMs === undefined && sp.profile.avgPingMs !== undefined) {
            existing.profile.avgPingMs = sp.profile.avgPingMs;
          }
          if (existing.profile.maxPingMs === undefined && sp.profile.maxPingMs !== undefined) {
            existing.profile.maxPingMs = sp.profile.maxPingMs;
          }
        }
      }
    }

    // Shift secondary ticks and fill occluded entity positions
    const shiftedSecTicks: TickSample[] = sec.ticks.map((t) => ({
      tMs: Math.max(0, t.tMs + offsetMs),
      entities: t.entities,
    }));

    const secPovIds = new Set(sec.meta.povPlayerIds);
    for (const tick of merged.ticks) {
      const closestSec = findClosestTick(shiftedSecTicks, tick.tMs, MAX_STALE_FILL_MS);
      if (!closestSec) continue;
      const present = new Map<string, EntitySample>(tick.entities.map((e) => [e.playerId, e]));
      for (const se of closestSec.entities) {
        if (!present.has(se.playerId)) {
          tick.entities.push({ ...se });
          present.set(se.playerId, se);
        } else if (secPovIds.has(se.playerId) && !merged.meta.povPlayerIds.includes(se.playerId)) {
          // Prefer secondary POV's higher-fidelity self position for its own POV player
          const idx = tick.entities.findIndex((e) => e.playerId === se.playerId);
          if (idx >= 0) {
            tick.entities[idx] = { ...se };
          }
        }
      }
    }

    // Also incorporate ticks that fall outside primary's covered timestamps
    if (shiftedSecTicks.length > 0) {
      const baseTicks = [...merged.ticks].sort((a, b) => a.tMs - b.tMs);
      const mergedTickSet = new Set(baseTicks.map((t) => t.tMs));
      const sortedSecTicks = [...shiftedSecTicks].sort((a, b) => a.tMs - b.tMs);
      let lastInsertedT = -Infinity;
      for (const st of sortedSecTicks) {
        if (
          !mergedTickSet.has(st.tMs) &&
          !findClosestTick(baseTicks, st.tMs, 99) &&
          Math.abs(st.tMs - lastInsertedT) > 99
        ) {
          mergedTickSet.add(st.tMs);
          lastInsertedT = st.tMs;
          merged.ticks.push({
            tMs: st.tMs,
            entities: st.entities.map((e) => ({ ...e })),
          });
        }
      }
      merged.ticks.sort((a, b) => a.tMs - b.tMs);
    }

    // Merge & deduplicate sparse raw posTracks and viewTracks
    if (sec.posTracks) {
      const mergedPos: Record<string, Array<[number, number, number, number]>> = {
        ...(merged.posTracks ?? {}),
      };
      for (const [pid, pts] of Object.entries(sec.posTracks)) {
        const shifted = pts.map(
          ([t, x, z, y]) => [Math.max(0, t + offsetMs), x, z, y] as [number, number, number, number],
        );
        const existing = mergedPos[pid];
        if (!existing || existing.length === 0) {
          mergedPos[pid] = shifted;
        } else {
          // Preserve primary track verbatim and insert secondary samples outside any <20ms window
          const combined = [...existing];
          let lastInsertedT = -Infinity;
          for (const sample of shifted) {
            if (sample[0] - lastInsertedT < 20) continue;
            const nearExisting = existing.some((e) => Math.abs(e[0] - sample[0]) < 20);
            if (nearExisting) continue;
            combined.push(sample);
            lastInsertedT = sample[0];
          }
          combined.sort((a, b) => a[0] - b[0]);
          mergedPos[pid] = combined;
        }
      }
      merged.posTracks = mergedPos;
    }

    if (sec.viewTracks) {
      const mergedView: Record<string, Array<[number, number]>> = {
        ...(merged.viewTracks ?? {}),
      };
      for (const [pid, pts] of Object.entries(sec.viewTracks)) {
        const shifted = pts.map(
          ([t, yaw]) => [Math.max(0, t + offsetMs), yaw] as [number, number],
        );
        const existing = mergedView[pid];
        if (!existing || existing.length === 0) {
          mergedView[pid] = shifted;
        } else {
          const combined = [...existing];
          let lastInsertedT = -Infinity;
          for (const sample of shifted) {
            if (sample[0] - lastInsertedT < 20) continue;
            const nearExisting = existing.some((e) => Math.abs(e[0] - sample[0]) < 20);
            if (nearExisting) continue;
            combined.push(sample);
            lastInsertedT = sample[0];
          }
          combined.sort((a, b) => a[0] - b[0]);
          mergedView[pid] = combined;
        }
      }
      merged.viewTracks = mergedView;
    }

    if (sec.operatorChargeTracks) {
      const mergedOp: Record<string, Array<[number, number]>> = {
        ...(merged.operatorChargeTracks ?? {}),
      };
      for (const [pid, pts] of Object.entries(sec.operatorChargeTracks)) {
        const shifted = pts.map(([t, pct]) => [Math.max(0, t + offsetMs), pct] as [number, number]);
        const existing = mergedOp[pid];
        if (!existing || secPovIds.has(pid) || shifted.length > existing.length) {
          mergedOp[pid] = shifted;
        }
      }
      if (Object.keys(mergedOp).length > 0) {
        merged.operatorChargeTracks = mergedOp;
      }
    }

    if (sec.streakScoreTracks) {
      const mergedStreak: Record<string, Array<[number, number]>> = {
        ...(merged.streakScoreTracks ?? {}),
      };
      for (const [pid, pts] of Object.entries(sec.streakScoreTracks)) {
        const shifted = pts.map(([t, val]) => [Math.max(0, t + offsetMs), val] as [number, number]);
        const existing = mergedStreak[pid];
        if (!existing || shifted.length > existing.length) {
          mergedStreak[pid] = shifted;
        }
      }
      if (Object.keys(mergedStreak).length > 0) {
        merged.streakScoreTracks = mergedStreak;
      }
    }

    // Merge & deduplicate events
    for (const ev of sec.events) {
      const shifted: ReplayEvent = {
        ...ev,
        tMs: Math.max(0, ev.tMs + offsetMs),
      };
      const dup = merged.events.some((existing) => areEventsDuplicate(existing, shifted));
      if (!dup) {
        merged.events.push(shifted);
      }
    }
    merged.events.sort((a, b) => a.tMs - b.tMs);

    // Merge utility projectiles by objectId or spawn signature
    if (sec.utilityProjectiles && sec.utilityProjectiles.length > 0) {
      const baseUtil = merged.utilityProjectiles ? [...merged.utilityProjectiles] : [];
      for (const su of sec.utilityProjectiles) {
        const shiftedSpawn = Math.max(0, su.spawnMs + offsetMs);
        const dup = baseUtil.some(
          (eu) =>
            eu.objectId === su.objectId ||
            (eu.itemId === su.itemId &&
              eu.ownerId === su.ownerId &&
              Math.abs(eu.spawnMs - shiftedSpawn) <= 500),
        );
        if (!dup) {
          baseUtil.push({
            ...structuredClone(su),
            spawnMs: shiftedSpawn,
            ...(su.landMs !== undefined ? { landMs: Math.max(0, su.landMs + offsetMs) } : {}),
            ...(su.detonateMs !== undefined ? { detonateMs: Math.max(0, su.detonateMs + offsetMs) } : {}),
            ...(su.path
              ? {
                  path: su.path.map((pt) => ({ ...pt, tMs: Math.max(0, pt.tMs + offsetMs) })),
                }
              : {}),
          });
        }
      }
      baseUtil.sort((a, b) => a.spawnMs - b.spawnMs);
      merged.utilityProjectiles = baseUtil;
    }

    // Merge loadout presets by (playerId, slot)
    if (sec.loadoutPresets && sec.loadoutPresets.length > 0) {
      const baseLoadouts = merged.loadoutPresets ? [...merged.loadoutPresets] : [];
      for (const sl of sec.loadoutPresets) {
        if (!baseLoadouts.some((el) => el.playerId === sl.playerId && el.slot === sl.slot)) {
          baseLoadouts.push(structuredClone(sl));
        }
      }
      merged.loadoutPresets = baseLoadouts;
    }

    // Union bounds & duration
    merged.meta.bounds = {
      minX: Math.min(merged.meta.bounds.minX, sec.meta.bounds.minX),
      maxX: Math.max(merged.meta.bounds.maxX, sec.meta.bounds.maxX),
      minZ: Math.min(merged.meta.bounds.minZ, sec.meta.bounds.minZ),
      maxZ: Math.max(merged.meta.bounds.maxZ, sec.meta.bounds.maxZ),
      ...(merged.meta.bounds.minY !== undefined && sec.meta.bounds.minY !== undefined
        ? {
            minY: Math.min(merged.meta.bounds.minY, sec.meta.bounds.minY),
            maxY: Math.max(merged.meta.bounds.maxY ?? -Infinity, sec.meta.bounds.maxY ?? -Infinity),
          }
        : {}),
    };
    merged.meta.durationMs = Math.max(merged.meta.durationMs, sec.meta.durationMs + offsetMs);
  }

  merged.meta.povPlayerIds = Array.from(povSet);
  return merged;
}
