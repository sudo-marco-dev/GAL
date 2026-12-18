import { lookupWeapon, type MatchReplayV1, type ReplayEvent } from "@codm/replay-parser";

export interface ReplayAudioCategories {
  combat: boolean;
  utility: boolean;
  objectives: boolean;
}

export interface ReplayAudioSettings {
  volume: number;
  muted: boolean;
  categories: ReplayAudioCategories;
}

const STORAGE_KEY = "codm_replay_audio_v1";

export const DEFAULT_AUDIO_SETTINGS: ReplayAudioSettings = {
  volume: 0.55,
  muted: false,
  categories: {
    combat: true,
    utility: true,
    objectives: true,
  },
};

export function loadReplayAudioSettings(): ReplayAudioSettings {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return { ...DEFAULT_AUDIO_SETTINGS, categories: { ...DEFAULT_AUDIO_SETTINGS.categories } };
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_AUDIO_SETTINGS, categories: { ...DEFAULT_AUDIO_SETTINGS.categories } };
    }
    const parsed = JSON.parse(raw) as Partial<ReplayAudioSettings>;
    return {
      volume:
        typeof parsed.volume === "number" && Number.isFinite(parsed.volume)
          ? Math.min(1, Math.max(0, parsed.volume))
          : DEFAULT_AUDIO_SETTINGS.volume,
      muted: Boolean(parsed.muted),
      categories: {
        combat: parsed.categories?.combat ?? true,
        utility: parsed.categories?.utility ?? true,
        objectives: parsed.categories?.objectives ?? true,
      },
    };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS, categories: { ...DEFAULT_AUDIO_SETTINGS.categories } };
  }
}

export function saveReplayAudioSettings(settings: ReplayAudioSettings): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    }
  } catch {
    // Ignore storage quota errors
  }
}

type WeaponSoundClass = "ar" | "smg" | "sniper" | "shotgun" | "melee";

function classifyWeaponSound(weaponId?: number): WeaponSoundClass {
  if (!weaponId || weaponId <= 0) return "ar";
  const info = lookupWeapon(weaponId);
  const cat = (info?.category ?? "").toLowerCase();
  if (cat.includes("sniper") || cat.includes("marksman")) return "sniper";
  if (cat.includes("smg")) return "smg";
  if (cat.includes("shotgun")) return "shotgun";
  if (cat.includes("melee")) return "melee";
  return "ar";
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

export class ReplayAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private settings: ReplayAudioSettings;
  private activeVoices = 0;
  private readonly maxVoices = 10;
  private lastEventVoiceAt = new Map<string, number>();
  private lastSlidePlayerAt = new Map<string, number>();
  private lastSyncedReplayId: string | null = null;
  private lastEventCursor = 0;

  constructor(initialSettings?: ReplayAudioSettings) {
    this.settings = initialSettings ?? loadReplayAudioSettings();
  }

  public getSettings(): ReplayAudioSettings {
    return {
      volume: this.settings.volume,
      muted: this.settings.muted,
      categories: { ...this.settings.categories },
    };
  }

  public updateSettings(patch: Partial<ReplayAudioSettings>): ReplayAudioSettings {
    this.settings = {
      volume:
        patch.volume !== undefined
          ? Math.min(1, Math.max(0, patch.volume))
          : this.settings.volume,
      muted: patch.muted !== undefined ? patch.muted : this.settings.muted,
      categories: patch.categories
        ? { ...this.settings.categories, ...patch.categories }
        : this.settings.categories,
    };
    saveReplayAudioSettings(this.settings);
    this.syncMasterGain();
    return this.getSettings();
  }

  public ensureContext(): AudioContext | null {
    const Ctor = getAudioContextConstructor();
    if (!Ctor) return null;
    if (!this.ctx) {
      try {
        this.ctx = new Ctor();
        this.masterGain = this.ctx.createGain();
        this.masterGain.connect(this.ctx.destination);
        this.syncMasterGain();
      } catch {
        this.ctx = null;
        return null;
      }
    }
    if (this.ctx.state === "suspended") {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  public reset(): void {
    this.lastEventCursor = 0;
    this.lastEventVoiceAt.clear();
    this.lastSlidePlayerAt.clear();
  }

  private syncMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.settings.muted ? 0 : Math.min(1, Math.max(0, this.settings.volume));
    this.masterGain.gain.setValueAtTime(target, this.ctx.currentTime);
  }

  private canSpawnVoice(key: string, minIntervalMs: number): boolean {
    if (this.settings.muted || this.settings.volume <= 0.005) return false;
    if (this.activeVoices >= this.maxVoices) return false;
    const now = performance.now();
    const prev = this.lastEventVoiceAt.get(key) ?? 0;
    if (now - prev < minIntervalMs) return false;
    this.lastEventVoiceAt.set(key, now);
    return true;
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.noiseBuffer) return this.noiseBuffer;
    try {
      const length = Math.floor(ctx.sampleRate * 0.45);
      const buf = ctx.createBuffer(1, length, ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < length; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
      return buf;
    } catch {
      return null;
    }
  }

  private trackVoice(durationSec: number): void {
    this.activeVoices += 1;
    setTimeout(() => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    }, Math.max(20, Math.round(durationSec * 1000) + 15));
  }

  public playGunshot(weaponId?: number, gainScale = 1): void {
    if (!this.settings.categories.combat) return;
    if (!this.canSpawnVoice("shot", 42)) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const cls = classifyWeaponSound(weaponId);
    const now = ctx.currentTime;
    const g = Math.min(1, Math.max(0.05, gainScale));

    if (cls === "melee") {
      // Short air swipe + steel transient
      this.playFilteredNoise(ctx, 1400, "bandpass", 0.08, 0.24 * g, 2.5);
      return;
    }

    const dur = cls === "sniper" ? 0.22 : cls === "shotgun" ? 0.16 : cls === "smg" ? 0.065 : 0.095;
    const freq = cls === "sniper" ? 180 : cls === "shotgun" ? 260 : cls === "smg" ? 720 : 460;
    const q = cls === "sniper" ? 0.9 : 1.4;
    this.playFilteredNoise(ctx, freq, "lowpass", dur, (cls === "sniper" ? 0.42 : 0.26) * g, q);

    // Subtle sub punch
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(cls === "sniper" ? 140 : 195, now);
    osc.frequency.exponentialRampToValueAtTime(48, now + Math.min(0.09, dur));
    env.gain.setValueAtTime(0.22 * g, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + Math.min(0.11, dur));
    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur);
    this.trackVoice(dur);
  }

  public playHeadshotDink(gainScale = 1): void {
    if (!this.settings.categories.combat) return;
    if (!this.canSpawnVoice("hs", 55)) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(2150, now);
    osc.frequency.exponentialRampToValueAtTime(1480, now + 0.085);
    env.gain.setValueAtTime(0.28 * gainScale, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.1);
    this.trackVoice(0.1);
  }

  public playKillTick(gainScale = 1): void {
    if (!this.settings.categories.combat) return;
    if (!this.canSpawnVoice("kill", 60)) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(980, now);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.045);
    env.gain.setValueAtTime(0.16 * gainScale, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.06);
    this.trackVoice(0.06);
  }

  public playSlideWhoosh(playerId: string): void {
    if (!this.settings.categories.combat) return;
    const nowMs = performance.now();
    const prevPlayer = this.lastSlidePlayerAt.get(playerId) ?? 0;
    if (nowMs - prevPlayer < 550) return;
    if (!this.canSpawnVoice("slide", 160)) return;
    this.lastSlidePlayerAt.set(playerId, nowMs);
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    this.playFilteredNoise(ctx, 900, "bandpass", 0.11, 0.08, 1.8);
  }

  public playUtilityEffect(name: string): void {
    if (!this.settings.categories.utility) return;
    const lower = name.toLowerCase();
    if (lower.includes("trophy")) {
      if (!this.canSpawnVoice("trophy", 120)) return;
      const ctx = this.ensureContext();
      if (!ctx || !this.masterGain) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(1600, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.09);
      env.gain.setValueAtTime(0.12, now);
      env.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
      osc.connect(env);
      env.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.1);
      this.trackVoice(0.1);
    } else if (lower.includes("smoke")) {
      if (!this.canSpawnVoice("smoke", 220)) return;
      const ctx = this.ensureContext();
      if (!ctx || !this.masterGain) return;
      this.playFilteredNoise(ctx, 2200, "highpass", 0.28, 0.11, 0.8);
    } else {
      if (!this.canSpawnVoice("nade", 150)) return;
      const ctx = this.ensureContext();
      if (!ctx || !this.masterGain) return;
      this.playFilteredNoise(ctx, 190, "lowpass", 0.25, 0.28, 0.9);
    }
  }

  public playObjectiveCue(kind: "hill" | "bomb"): void {
    if (!this.settings.categories.objectives) return;
    if (!this.canSpawnVoice(`obj-${kind}`, 350)) return;
    const ctx = this.ensureContext();
    if (!ctx || !this.masterGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = "sine";
    if (kind === "hill") {
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(659.25, now + 0.08);
    } else {
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(1046.5, now + 0.06);
    }
    env.gain.setValueAtTime(0.15, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    osc.connect(env);
    env.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.23);
    this.trackVoice(0.23);
  }

  private playFilteredNoise(
    ctx: AudioContext,
    freq: number,
    type: BiquadFilterType,
    durSec: number,
    gainPeak: number,
    q: number,
  ): void {
    if (!this.masterGain) return;
    const buf = this.getNoiseBuffer(ctx);
    if (!buf) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = buf;

    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freq, now);
    filter.Q.setValueAtTime(q, now);

    const env = ctx.createGain();
    env.gain.setValueAtTime(Math.max(0.001, gainPeak), now);
    env.gain.exponentialRampToValueAtTime(0.001, now + durSec);

    src.connect(filter);
    filter.connect(env);
    env.connect(this.masterGain);
    src.start(now);
    src.stop(now + durSec);
    this.trackVoice(durSec);
  }

  /**
   * Advances procedural replay audio strictly over forward playback [prevMs, nextMs].
   * Pauses, scrubs, or large seeks reset state silently.
   */
  public advance(
    prevMs: number,
    nextMs: number,
    speed: number,
    replay: MatchReplayV1,
    activeSlides?: Array<{ playerId: string }>,
  ): void {
    const replayId = replay.meta.matchSessionId || `${replay.meta.mapId}-${replay.meta.durationMs}`;
    if (replayId !== this.lastSyncedReplayId) {
      this.lastSyncedReplayId = replayId;
      this.reset();
    }

    const delta = nextMs - prevMs;
    if (delta <= 0 || delta > 600) {
      // Backward scrub or jump: realign cursor silently
      this.lastEventCursor = findFirstEventIndexAfter(replay.events, nextMs);
      return;
    }
    if (this.settings.muted || this.settings.volume <= 0.005) {
      this.lastEventCursor = findFirstEventIndexAfter(replay.events, nextMs);
      return;
    }

    // Gunfire softening at 1.5x-2x and muting above 2x to prevent ear fatigue on fast-forward
    const allowGunfire = speed <= 2.05;
    const gunfireGain = speed > 1.35 ? 0.52 : 1.0;

    if (activeSlides && speed <= 1.6) {
      for (const s of activeSlides) {
        this.playSlideWhoosh(s.playerId);
      }
    }

    const events = replay.events;
    let idx = this.lastEventCursor;
    if (idx >= events.length || (idx > 0 && events[idx - 1].tMs > nextMs)) {
      idx = findFirstEventIndexAfter(events, prevMs);
    } else if (idx < events.length && events[idx].tMs < prevMs - 50) {
      idx = findFirstEventIndexAfter(events, prevMs);
    }

    while (idx < events.length && events[idx].tMs <= nextMs) {
      const ev = events[idx++];
      if (ev.tMs <= prevMs) continue;

      if (ev.type === "damage") {
        const hs = Boolean(ev.data && (ev.data as Record<string, unknown>).headshot);
        if (allowGunfire) {
          this.playGunshot(ev.weaponId, gunfireGain * 0.72);
        }
        if (hs) {
          this.playHeadshotDink(allowGunfire ? gunfireGain : 0.7);
        }
      } else if (ev.type === "kill") {
        if (allowGunfire) {
          this.playGunshot(ev.weaponId, gunfireGain);
        }
        this.playKillTick(allowGunfire ? gunfireGain : 0.75);
      } else if (ev.type === "utility_use" || ev.type === "utility_detonate") {
        const uName = ev.weaponId ? lookupWeapon(ev.weaponId).name : "grenade";
        this.playUtilityEffect(uName);
      } else if (ev.type === "hill_change") {
        this.playObjectiveCue("hill");
      } else if (ev.type === "bomb_plant" || ev.type === "bomb_defuse") {
        this.playObjectiveCue("bomb");
      }
    }

    this.lastEventCursor = idx;
  }
}

function findFirstEventIndexAfter(events: ReplayEvent[], tMs: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (events[mid].tMs <= tMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
