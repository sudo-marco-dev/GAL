import type { GameMode, ReplayBounds, UtilityKind } from "../types.js";
import aliasesJson from "./aliases.json" with { type: "json" };
import mapsJson from "./maps.json" with { type: "json" };
import modesJson from "./modes.json" with { type: "json" };
import weaponsJson from "./weapons.json" with { type: "json" };

export interface MapRegistryEntry {
  mapId: number;
  slug: string;
  displayName: string;
  defaultBounds: ReplayBounds;
}

export interface ModeRegistryEntry {
  mode: GameMode;
  displayName: string;
}

export type WeaponCategory =
  | "AR"
  | "SMG"
  | "SR"
  | "Marksman"
  | "SG"
  | "LMG"
  | "Pistol"
  | "Melee"
  | "Lethal"
  | "Smoke"
  | "Tactical"
  | "Trophy"
  | "Scorestreak"
  | "Operator"
  | "Launcher"
  | "Lethal/Scorestreak"
  | "Unknown";

export interface WeaponRegistryEntry {
  id: number;
  name: string;
  category: WeaponCategory;
}

export type AliasMap = Record<string, string[]>;

const mapById = new Map<number, MapRegistryEntry>(
  (mapsJson.maps as MapRegistryEntry[]).map((m) => [m.mapId, m]),
);

const playlistTagMap = modesJson.playlistTags as Record<string, ModeRegistryEntry>;
const modeEnumMap = modesJson.modeEnums as Record<string, ModeRegistryEntry>;
const weaponFamilyMap = (weaponsJson.families ?? {}) as Record<
  string,
  { name: string; category: WeaponCategory }
>;
const weaponMap = weaponsJson.weapons as Record<string, { name: string; category: WeaponCategory }>;
const defaultAliases: AliasMap = aliasesJson.aliases as AliasMap;

export function normalizeIgn(ign: string): string {
  return ign.replace(/\u00a0/g, " ").trim().replace(/\s+/g, " ");
}

export function lookupMap(mapId: number): MapRegistryEntry {
  const hit = mapById.get(mapId);
  if (hit) return hit;
  return {
    mapId,
    slug: `map-${mapId}`,
    displayName: `Map #${mapId}`,
    defaultBounds: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
  };
}

export function lookupMode(playlistTag: number, modeEnum: number): ModeRegistryEntry {
  const byTag = playlistTagMap[String(playlistTag)];
  if (byTag) return byTag;
  const byEnum = modeEnumMap[String(modeEnum)];
  if (byEnum) return byEnum;
  return { mode: "unknown", displayName: "Unknown" };
}

export function classifyUtilityKind(itemId: number): UtilityKind {
  const entry = weaponMap[String(itemId)];
  if (entry) {
    switch (entry.category) {
      case "Lethal":
        return "lethal";
      case "Smoke":
        return "smoke";
      case "Tactical":
        return "tactical";
      case "Trophy":
        return "trophy";
      case "Scorestreak":
        return "scorestreak";
      case "Operator":
        return "operator";
      case "Launcher":
        return "launcher";
      case "Lethal/Scorestreak":
        return itemId >= 60000000 ? "scorestreak" : "lethal";
      default:
        break;
    }
  }
  const str = String(itemId);
  if (str.startsWith("401")) return "lethal";
  if (str.startsWith("40202")) return "smoke";
  if (str.startsWith("40207")) return "trophy";
  if (str.startsWith("402")) return "tactical";
  if (str.startsWith("60")) return "scorestreak";
  if (str.startsWith("404") || str.startsWith("110")) return "operator";
  if (str.startsWith("108") || str.startsWith("109")) return "launcher";
  return "unknown";
}

export function lookupWeapon(weaponId: number): WeaponRegistryEntry {
  const exact = weaponMap[String(weaponId)];
  if (exact) {
    return { id: weaponId, name: exact.name, category: exact.category };
  }
  if (weaponId > 0 && weaponId < 60_000_000) {
    const familyKey = String(Math.floor(weaponId / 1000));
    const fam = weaponFamilyMap[familyKey];
    if (fam) {
      return { id: weaponId, name: fam.name, category: fam.category };
    }
  }
  const str = String(weaponId);
  if (str.startsWith("101")) return { id: weaponId, name: "Assault Rifle", category: "AR" };
  if (str.startsWith("102")) return { id: weaponId, name: "Sniper Rifle", category: "SR" };
  if (str.startsWith("103")) return { id: weaponId, name: "LMG", category: "LMG" };
  if (str.startsWith("104")) return { id: weaponId, name: "SMG", category: "SMG" };
  if (str.startsWith("105")) return { id: weaponId, name: "Shotgun", category: "SG" };
  if (str.startsWith("106")) return { id: weaponId, name: "Pistol", category: "Pistol" };
  if (str.startsWith("107")) return { id: weaponId, name: "Melee", category: "Melee" };
  if (str.startsWith("108") || str.startsWith("109")) return { id: weaponId, name: "Launcher", category: "Launcher" };
  if (str.startsWith("110")) return { id: weaponId, name: "Operator Skill", category: "Operator" };
  if (str.startsWith("112")) return { id: weaponId, name: "Marksman", category: "Marksman" };
  if (str.startsWith("40101")) return { id: weaponId, name: "Frag Grenade", category: "Lethal" };
  if (str.startsWith("40102")) return { id: weaponId, name: "Sticky Grenade", category: "Lethal" };
  if (str.startsWith("40107")) return { id: weaponId, name: "Thermite", category: "Lethal" };
  if (str.startsWith("40108")) return { id: weaponId, name: "Molotov Cocktail", category: "Lethal" };
  if (str.startsWith("401")) return { id: weaponId, name: "Lethal", category: "Lethal" };
  if (str.startsWith("40202")) return { id: weaponId, name: "Smoke Grenade", category: "Smoke" };
  if (str.startsWith("40207")) return { id: weaponId, name: "Trophy System", category: "Trophy" };
  if (str.startsWith("40208")) return { id: weaponId, name: "Stim Shot", category: "Tactical" };
  if (str.startsWith("402")) {
    return { id: weaponId, name: "Tactical Grenade", category: "Tactical" };
  }
  if (weaponId >= 60_000_000 && weaponId < 70_000_000) {
    return { id: weaponId, name: "Scorestreak", category: "Scorestreak" };
  }
  if (str.startsWith("40400")) {
    return { id: weaponId, name: "Operator Skill", category: "Operator" };
  }
  if (str.startsWith("15000") || str.startsWith("40011")) {
    return { id: weaponId, name: "Execution / Streak", category: "Operator" };
  }
  return {
    id: weaponId,
    name: `Weapon #${weaponId}`,
    category: "Unknown",
  };
}

export function resolvePlayerAlias(ign: string, aliases: AliasMap = defaultAliases): string {
  const norm = normalizeIgn(ign);
  const lower = norm.toLowerCase();
  for (const [canonical, variants] of Object.entries(aliases)) {
    if (normalizeIgn(canonical).toLowerCase() === lower) {
      return canonical;
    }
    for (const v of variants) {
      if (normalizeIgn(v).toLowerCase() === lower) {
        return canonical;
      }
    }
  }
  return norm;
}

export function listRegisteredMaps(): MapRegistryEntry[] {
  return Array.from(mapById.values());
}
