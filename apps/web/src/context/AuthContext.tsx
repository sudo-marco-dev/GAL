import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import { invalidateClientCache } from "../lib/clientCache";
import { clearCrepClientCache } from "../lib/crepClient";
import { isSupabaseConfigured, supabase } from "../lib/supabaseClient";

export type TeamRole = "captain" | "coach" | "player";

export interface UserProfile {
  id: string;
  email: string | null;
  displayName: string;
  avatarUrl: string | null;
  codmPlayerUid: string | null;
  isPlatformAdmin: boolean;
  defaultTeamId: string | null;
}

export interface TeamMembership {
  teamId: string;
  slug: string;
  name: string;
  clanTag: string | null;
  logoUrl: string | null;
  defaultRosterId: string | null;
  role: TeamRole;
}

interface AuthContextValue {
  authEnabled: boolean;
  loading: boolean;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  teams: TeamMembership[];
  activeTeam: TeamMembership | null;
  error: string | null;
  needsPasswordSetup: boolean;
  clearPasswordSetup: () => void;
  setActiveTeam: (teamId: string) => void;
  refreshAuth: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<{ error: string | null }>;
  signUpWithEmail: (
    email: string,
    password: string,
    displayName: string,
  ) => Promise<{ error: string | null; needsEmailConfirmation: boolean }>;
  sendPasswordReset: (email: string) => Promise<{ error: string | null }>;
  updatePassword: (newPassword: string) => Promise<{ error: string | null }>;
  signInWithOAuth: (provider: "discord" | "google") => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  redeemInviteCode: (code: string) => Promise<{ error: string | null; teamId?: string; teamName?: string }>;
  createTeamAsAdmin: (input: {
    name: string;
    slug: string;
    clanTag?: string;
  }) => Promise<{ error: string | null; teamId?: string }>;
}

const ACTIVE_TEAM_STORAGE_KEY = "prism:active-team-id";

function hasInviteOrRecoveryHash(): boolean {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash;
  if (!hash) return false;
  const params = new URLSearchParams(hash.startsWith("#") ? hash.slice(1) : hash);
  const type = params.get("type");
  return type === "invite" || type === "recovery";
}

// Capture before Supabase's detectSessionInUrl clears the URL hash asynchronously.
const INITIAL_NEEDS_PASSWORD_SETUP = hasInviteOrRecoveryHash();

let currentAuthToken: string | null = null;
let currentActiveTeamId: string | null = null;

/** Synchronous header builder used by api.ts for authenticated team-scoped API calls. */
export function getPrismAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (currentAuthToken) {
    headers.Authorization = `Bearer ${currentAuthToken}`;
  }
  if (currentActiveTeamId) {
    headers["X-Team-Id"] = currentActiveTeamId;
  }
  return headers;
}

let inFlightRefresh: Promise<string | null> | null = null;

/**
 * Refreshes the Supabase access token when an idle tab receives HTTP 401.
 * Coalesces concurrent 401 retries into a single session lookup/refresh call.
 */
export async function refreshPrismAuthToken(): Promise<string | null> {
  if (!supabase) return null;
  if (!inFlightRefresh) {
    inFlightRefresh = (async () => {
      try {
        const { data: sessData } = await supabase.auth.getSession();
        const curToken = sessData.session?.access_token ?? null;
        if (curToken && curToken !== currentAuthToken) {
          currentAuthToken = curToken;
          return curToken;
        }
        const { data: refData, error } = await supabase.auth.refreshSession();
        if (error || !refData.session?.access_token) return null;
        currentAuthToken = refData.session.access_token;
        return currentAuthToken;
      } catch {
        return null;
      } finally {
        inFlightRefresh = null;
      }
    })();
  }
  return inFlightRefresh;
}

export function getActiveTeamIdSync(): string | null {
  return currentActiveTeamId;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeSlug(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState<boolean>(isSupabaseConfigured);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [teams, setTeams] = useState<TeamMembership[]>([]);
  const [activeTeamId, setActiveTeamIdState] = useState<string | null>(() => {
    try {
      return typeof window !== "undefined" ? window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY) : null;
    } catch {
      return null;
    }
  });
  const [error, setError] = useState<string | null>(null);
  const [needsPasswordSetup, setNeedsPasswordSetup] = useState<boolean>(
    () => INITIAL_NEEDS_PASSWORD_SETUP || hasInviteOrRecoveryHash(),
  );
  const prevTeamIdRef = useRef<string | null>(null);

  const clearPasswordSetup = useCallback(() => {
    setNeedsPasswordSetup(false);
  }, []);

  const applyActiveTeam = useCallback((nextTeamId: string | null) => {
    if (prevTeamIdRef.current !== null && prevTeamIdRef.current !== nextTeamId) {
      invalidateClientCache("all");
      void clearCrepClientCache();
    }
    prevTeamIdRef.current = nextTeamId;
    currentActiveTeamId = nextTeamId;
    setActiveTeamIdState(nextTeamId);
    try {
      if (typeof window !== "undefined") {
        if (nextTeamId) {
          window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, nextTeamId);
        } else {
          window.localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
        }
      }
    } catch {
      // ignore storage failure
    }
  }, []);

  const loadAccountState = useCallback(
    async (activeSession: Session | null) => {
      currentAuthToken = activeSession?.access_token ?? null;
      if (!supabase || !activeSession?.user) {
        setProfile(null);
        setTeams([]);
        applyActiveTeam(null);
        setError(null);
        setLoading(false);
        return;
      }

      const uid = activeSession.user.id;
      try {
        setError(null);
        const [profileRes, memberRes] = await Promise.all([
          supabase
            .from("profiles")
            .select("id, email, display_name, avatar_url, codm_player_uid, is_platform_admin, default_team_id")
            .eq("id", uid)
            .maybeSingle(),
          supabase
            .from("team_members")
            .select("role, team_id, teams!inner(id, slug, name, clan_tag, logo_url, default_roster_id)")
            .eq("user_id", uid),
        ]);

        if (profileRes.error) {
          throw profileRes.error;
        }
        if (memberRes.error) {
          throw memberRes.error;
        }

        const pRow = profileRes.data;
        const resolvedProfile: UserProfile = {
          id: uid,
          email: pRow?.email ?? activeSession.user.email ?? null,
          displayName:
            (pRow?.display_name && pRow.display_name.trim()) ||
            activeSession.user.email?.split("@")[0] ||
            "Player",
          avatarUrl: pRow?.avatar_url ?? null,
          codmPlayerUid: pRow?.codm_player_uid ?? null,
          isPlatformAdmin: Boolean(pRow?.is_platform_admin),
          defaultTeamId: pRow?.default_team_id ?? null,
        };
        setProfile(resolvedProfile);

        const memberships: TeamMembership[] = [];
        for (const row of (memberRes.data ?? []) as Array<{
          role: string;
          team_id: string;
          teams:
            | { id: string; slug: string; name: string; clan_tag: string | null; logo_url: string | null; default_roster_id: string | null }
            | Array<{ id: string; slug: string; name: string; clan_tag: string | null; logo_url: string | null; default_roster_id: string | null }>;
        }>) {
          const team = Array.isArray(row.teams) ? row.teams[0] : row.teams;
          if (!team) continue;
          const role: TeamRole =
            row.role === "captain" || row.role === "coach" ? row.role : "player";
          memberships.push({
            teamId: team.id,
            slug: team.slug,
            name: team.name,
            clanTag: team.clan_tag ?? null,
            logoUrl: team.logo_url ?? null,
            defaultRosterId: team.default_roster_id ?? null,
            role,
          });
        }

        memberships.sort((a, b) => a.name.localeCompare(b.name));
        setTeams(memberships);

        const savedId =
          typeof window !== "undefined" ? window.localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY) : null;
        const candidate =
          memberships.find((m) => m.teamId === savedId)?.teamId ??
          memberships.find((m) => m.teamId === resolvedProfile.defaultTeamId)?.teamId ??
          memberships[0]?.teamId ??
          null;
        applyActiveTeam(candidate);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load PRISM account");
      } finally {
        setLoading(false);
      }
    },
    [applyActiveTeam],
  );

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled) return;
      setSession(data.session ?? null);
      void loadAccountState(data.session ?? null);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (cancelled) return;
      if (event === "PASSWORD_RECOVERY") {
        setNeedsPasswordSetup(true);
      } else if (event === "SIGNED_OUT") {
        setNeedsPasswordSetup(false);
      }
      setSession(nextSession ?? null);
      currentAuthToken = nextSession?.access_token ?? null;
      void loadAccountState(nextSession ?? null);
    });

    return () => {
      cancelled = true;
      sub.subscription.unsubscribe();
    };
  }, [loadAccountState]);

  const refreshAuth = useCallback(async () => {
    if (!supabase) return;
    const { data } = await supabase.auth.getSession();
    setSession(data.session ?? null);
    await loadAccountState(data.session ?? null);
  }, [loadAccountState]);

  const setActiveTeam = useCallback(
    (teamId: string) => {
      if (!teams.some((t) => t.teamId === teamId)) return;
      applyActiveTeam(teamId);
    },
    [applyActiveTeam, teams],
  );

  const signInWithEmail = useCallback(async (email: string, password: string) => {
    if (!supabase) return { error: "Supabase is not configured" };
    const { error: err } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    return { error: err ? err.message : null };
  }, []);

  const signUpWithEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      if (!supabase) {
        return { error: "Supabase is not configured", needsEmailConfirmation: false };
      }
      const { data, error: err } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { full_name: displayName.trim() },
          emailRedirectTo: typeof window !== "undefined" ? window.location.origin : undefined,
        },
      });
      if (err) return { error: err.message, needsEmailConfirmation: false };
      return {
        error: null,
        needsEmailConfirmation: Boolean(data.user && !data.session),
      };
    },
    [],
  );

  const sendPasswordReset = useCallback(async (email: string) => {
    if (!supabase) return { error: "Supabase is not configured" };
    const trimmed = email.trim();
    if (!trimmed) return { error: "Enter your email address." };
    const { error: err } = await supabase.auth.resetPasswordForEmail(trimmed, {
      redirectTo: typeof window !== "undefined" ? window.location.origin : undefined,
    });
    return { error: err ? err.message : null };
  }, []);

  const updatePassword = useCallback(async (newPassword: string) => {
    if (!supabase) return { error: "Supabase is not configured" };
    if (newPassword.length < 8) {
      return { error: "Password must be at least 8 characters." };
    }
    const { error: err } = await supabase.auth.updateUser({ password: newPassword });
    if (err) return { error: err.message };
    setNeedsPasswordSetup(false);
    return { error: null };
  }, []);

  const signInWithOAuth = useCallback(async (provider: "discord" | "google") => {
    if (!supabase) return { error: "Supabase is not configured" };
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: typeof window !== "undefined" ? window.location.origin : undefined,
      },
    });
    return { error: err ? err.message : null };
  }, []);

  const signOut = useCallback(async () => {
    invalidateClientCache("all");
    void clearCrepClientCache();
    currentAuthToken = null;
    applyActiveTeam(null);
    if (!supabase) return;
    await supabase.auth.signOut();
    setSession(null);
    setProfile(null);
    setTeams([]);
    setNeedsPasswordSetup(false);
  }, [applyActiveTeam]);

  const redeemInviteCode = useCallback(
    async (code: string) => {
      if (!supabase) return { error: "Supabase is not configured" };
      const trimmed = code.trim();
      if (!trimmed) return { error: "Enter an invite code." };
      const { data, error: err } = await supabase.rpc("redeem_team_invite", {
        invite_code: trimmed,
      });
      if (err) return { error: err.message };
      const row = Array.isArray(data) ? data[0] : data;
      const joinedTeamId = row?.team_id as string | undefined;
      const joinedName = row?.name as string | undefined;
      if (joinedTeamId) {
        try {
          window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, joinedTeamId);
        } catch {
          // ignore
        }
      }
      await refreshAuth();
      return { error: null, teamId: joinedTeamId, teamName: joinedName };
    },
    [refreshAuth],
  );

  const createTeamAsAdmin = useCallback(
    async (input: { name: string; slug: string; clanTag?: string }) => {
      if (!supabase || !profile?.isPlatformAdmin) {
        return { error: "Platform Admin permission required." };
      }
      const cleanName = input.name.trim();
      const cleanSlug = normalizeSlug(input.slug || input.name);
      if (cleanName.length < 2 || cleanSlug.length < 3) {
        return { error: "Team name must be at least 2 characters." };
      }
      const { data: teamRow, error: tErr } = await supabase
        .from("teams")
        .insert({
          name: cleanName,
          slug: cleanSlug,
          clan_tag: input.clanTag?.trim() || null,
          created_by: profile.id,
        })
        .select("id")
        .single();
      if (tErr || !teamRow) {
        return { error: tErr?.message ?? "Failed to create team" };
      }
      const { error: mErr } = await supabase.from("team_members").insert({
        team_id: teamRow.id,
        user_id: profile.id,
        role: "captain",
      });
      if (mErr) return { error: mErr.message };
      try {
        window.localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, teamRow.id);
      } catch {
        // ignore
      }
      await refreshAuth();
      return { error: null, teamId: teamRow.id };
    },
    [profile, refreshAuth],
  );

  const activeTeam = useMemo(
    () => teams.find((t) => t.teamId === activeTeamId) ?? teams[0] ?? null,
    [teams, activeTeamId],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      authEnabled: isSupabaseConfigured,
      loading,
      session,
      user: session?.user ?? null,
      profile,
      teams,
      activeTeam,
      error,
      needsPasswordSetup,
      clearPasswordSetup,
      setActiveTeam,
      refreshAuth,
      signInWithEmail,
      signUpWithEmail,
      sendPasswordReset,
      updatePassword,
      signInWithOAuth,
      signOut,
      redeemInviteCode,
      createTeamAsAdmin,
    }),
    [
      loading,
      session,
      profile,
      teams,
      activeTeam,
      error,
      needsPasswordSetup,
      clearPasswordSetup,
      setActiveTeam,
      refreshAuth,
      signInWithEmail,
      signUpWithEmail,
      sendPasswordReset,
      updatePassword,
      signInWithOAuth,
      signOut,
      redeemInviteCode,
      createTeamAsAdmin,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
