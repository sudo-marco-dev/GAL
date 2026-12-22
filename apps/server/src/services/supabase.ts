import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres, { type Sql } from "postgres";

export interface PrismCloudConfig {
  supabaseUrl: string;
  anonKey: string;
  serviceRoleKey: string;
  databaseUrl: string;
}

export function getCloudConfig(): PrismCloudConfig | null {
  const supabaseUrl = (process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? "").trim();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ??
    process.env.SUPABASE_PUBLISHABLE_KEY ??
    process.env.VITE_SUPABASE_ANON_KEY ??
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
    ""
  ).trim();
  const serviceRoleKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ??
    process.env.SUPABASE_SECRET_KEY ??
    ""
  ).trim();
  const databaseUrl = (process.env.DATABASE_URL ?? "").trim();

  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    return null;
  }
  return { supabaseUrl, anonKey, serviceRoleKey, databaseUrl };
}

export function isCloudSupabaseEnabled(): boolean {
  return getCloudConfig() !== null;
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedPgPool: Sql | null = null;

export function getAdminSupabaseClient(): SupabaseClient {
  if (cachedAdminClient) return cachedAdminClient;
  const cfg = getCloudConfig();
  if (!cfg) {
    throw new Error("Supabase cloud environment variables are not configured");
  }
  cachedAdminClient = createClient(cfg.supabaseUrl, cfg.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedAdminClient;
}

/** Creates a per-request Supabase client scoped to the caller's Auth JWT (enforces RLS). */
export function createUserSupabaseClient(jwt: string): SupabaseClient {
  const cfg = getCloudConfig();
  if (!cfg) {
    throw new Error("Supabase cloud environment variables are not configured");
  }
  return createClient(cfg.supabaseUrl, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${jwt}`,
      },
    },
  });
}

/**
 * Pooled Postgres connection compatible with Supabase Supavisor Transaction Mode (port 6543).
 * Used for serialized multi-POV merge transactions (`pg_advisory_xact_lock`).
 */
export function getPgPool(): Sql {
  if (cachedPgPool) return cachedPgPool;
  const cfg = getCloudConfig();
  if (!cfg?.databaseUrl) {
    throw new Error("DATABASE_URL is required for transactional multi-POV ingest");
  }
  cachedPgPool = postgres(cfg.databaseUrl, {
    prepare: false,
    max: 5,
    idle_timeout: 20,
    connect_timeout: 15,
  });
  return cachedPgPool;
}

export function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== "string") return null;
  const m = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim() || null;
}

export interface AuthenticatedUser {
  userId: string;
  email: string | null;
  jwt: string;
  isPlatformAdmin: boolean;
}

export async function verifySupabaseRequestUser(
  authorizationHeader: unknown,
): Promise<AuthenticatedUser | null> {
  const jwt = extractBearerToken(authorizationHeader);
  if (!jwt) return null;
  const admin = getAdminSupabaseClient();
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) return null;

  const { data: profile } = await admin
    .from("profiles")
    .select("is_platform_admin")
    .eq("id", data.user.id)
    .maybeSingle();

  return {
    userId: data.user.id,
    email: data.user.email ?? null,
    jwt,
    isPlatformAdmin: Boolean(profile?.is_platform_admin),
  };
}

/**
 * Produces a strictly non-empty canonical match_session_id so
 * `UNIQUE (team_id, match_session_id)` can never be bypassed by empty/"0" values.
 */
export function normalizeMatchSessionId(
  rawSessionId: string | null | undefined,
  sha256: string,
): string {
  const trimmed = (rawSessionId ?? "").trim();
  if (!trimmed || trimmed === "0" || trimmed.toLowerCase() === "unknown") {
    return `sha256:${sha256}`;
  }
  return trimmed;
}

export async function closeCloudConnections(): Promise<void> {
  if (cachedPgPool) {
    await cachedPgPool.end({ timeout: 5 });
    cachedPgPool = null;
  }
}
