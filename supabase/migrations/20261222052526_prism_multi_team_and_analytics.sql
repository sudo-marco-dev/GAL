-- PRISM (Packet Replay Intel & Scrim Metrics)
-- Phase 1 Schema: Multi-Team Tenancy, Invite-Only RBAC, Normalized Match Analytics,
-- Race-Free Multi-POV Constraints, Global Map Calibrations, Storage Buckets & Strict RLS.
--
-- Notes:
-- - All SECURITY DEFINER helpers lock search_path = public, pg_temp.
-- - All RLS policies wrap auth.uid() in (select auth.uid()) for initPlan performance.
-- - Explicit least-privilege GRANTs are included so deployments work cleanly even when
--   "Grant API access to new tables automatically" is disabled in Supabase.

-- ---------------------------------------------------------------------------
-- 1. Core Helper Functions
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.try_parse_uuid(val text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
BEGIN
  IF val IS NULL OR val !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RETURN NULL;
  END IF;
  RETURN val::uuid;
END;
$$;

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Tenancy, Auth Profiles, Invites & Platform Settings
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  display_name text NOT NULL DEFAULT '',
  avatar_url text,
  codm_player_uid text,
  is_platform_admin boolean NOT NULL DEFAULT false,
  default_team_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 100),
  clan_tag text CHECK (clan_tag IS NULL OR length(trim(clan_tag)) <= 16),
  default_roster_id uuid,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_profiles_default_team'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT fk_profiles_default_team
      FOREIGN KEY (default_team_id) REFERENCES public.teams(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.team_members (
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('captain', 'coach', 'player')) DEFAULT 'player',
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_team_members_user_id ON public.team_members(user_id);

CREATE TABLE IF NOT EXISTS public.team_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE CHECK (length(trim(code)) BETWEEN 6 AND 64),
  role text NOT NULL CHECK (role IN ('captain', 'coach', 'player')) DEFAULT 'player',
  max_uses integer CHECK (max_uses IS NULL OR max_uses >= 1),
  uses_count integer NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
  expires_at timestamptz,
  revoked boolean NOT NULL DEFAULT false,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_team_invites_team_id ON public.team_invites(team_id);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  key text PRIMARY KEY,
  value_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_settings (key, value_json)
VALUES ('retain_raw_bin_archive', 'false'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Global map calibrations & names (readable by all authenticated users, writable only by Platform Admin)
CREATE TABLE IF NOT EXISTS public.global_map_calibrations (
  map_id text PRIMARY KEY,
  mode text NOT NULL DEFAULT 'svg' CHECK (mode IN ('svg', 'local_image', 'blueprint', 'tactical', 'ingame', 'v1', 'v2')),
  world_to_pixel jsonb NOT NULL,
  reflect_z boolean NOT NULL DEFAULT true,
  p1 jsonb,
  p2 jsonb,
  w1 jsonb,
  w2 jsonb,
  image_storage_path text,
  transform jsonb,
  point_geometry jsonb,
  notes text,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.global_map_names (
  map_id integer PRIMARY KEY,
  display_name text NOT NULL CHECK (length(trim(display_name)) > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- 3. RLS Security Definer Helpers (Zero Recursion)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT p.is_platform_admin FROM public.profiles p WHERE p.id = (select auth.uid())),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.is_team_member(target_team_id uuid)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.team_members tm
    WHERE tm.team_id = target_team_id
      AND tm.user_id = (select auth.uid())
  );
$$;

CREATE OR REPLACE FUNCTION public.has_team_role(target_team_id uuid, allowed_roles text[])
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT public.is_platform_admin() OR EXISTS (
    SELECT 1
    FROM public.team_members tm
    WHERE tm.team_id = target_team_id
      AND tm.user_id = (select auth.uid())
      AND tm.role = ANY(allowed_roles)
  );
$$;

-- Prevent clients from escalating their own is_platform_admin flag
CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.is_platform_admin IS DISTINCT FROM OLD.is_platform_admin
     AND current_user NOT IN ('postgres', 'supabase_admin', 'service_role')
     AND COALESCE((select auth.role()), '') <> 'service_role'
  THEN
    RAISE EXCEPTION 'Forbidden: cannot modify is_platform_admin';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_no_escalation ON public.profiles;
CREATE TRIGGER trg_profiles_no_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_privilege_escalation();

-- Auto-create profile row when a new auth user signs up (Email, Discord, Google)
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  meta_name text;
  meta_avatar text;
BEGIN
  meta_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'name'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'preferred_username'), ''),
    NULLIF(trim(NEW.raw_user_meta_data ->> 'user_name'), ''),
    split_part(COALESCE(NEW.email, 'player'), '@', 1)
  );
  meta_avatar := NULLIF(trim(NEW.raw_user_meta_data ->> 'avatar_url'), '');

  INSERT INTO public.profiles (id, email, display_name, avatar_url)
  VALUES (NEW.id, NEW.email, meta_name, meta_avatar)
  ON CONFLICT (id) DO UPDATE SET
    email = COALESCE(EXCLUDED.email, public.profiles.email),
    avatar_url = COALESCE(public.profiles.avatar_url, EXCLUDED.avatar_url),
    display_name = CASE
      WHEN length(trim(public.profiles.display_name)) = 0 THEN EXCLUDED.display_name
      ELSE public.profiles.display_name
    END;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- Atomic invite redemption RPC (prevents brute-force enumeration of team_invites)
CREATE OR REPLACE FUNCTION public.redeem_team_invite(invite_code text)
RETURNS TABLE (
  team_id uuid,
  slug text,
  name text,
  clan_tag text,
  role text,
  already_member boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  uid uuid := (select auth.uid());
  inv public.team_invites%ROWTYPE;
  t public.teams%ROWTYPE;
  inserted_count integer := 0;
BEGIN
  IF uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT *
  INTO inv
  FROM public.team_invites ti
  WHERE upper(trim(ti.code)) = upper(trim(invite_code))
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid invite code';
  END IF;
  IF inv.revoked THEN
    RAISE EXCEPTION 'Invite code has been revoked';
  END IF;
  IF inv.expires_at IS NOT NULL AND inv.expires_at <= now() THEN
    RAISE EXCEPTION 'Invite code has expired';
  END IF;

  SELECT * INTO t FROM public.teams WHERE id = inv.team_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target team no longer exists';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.team_members tm
    WHERE tm.team_id = inv.team_id AND tm.user_id = uid
  ) THEN
    RETURN QUERY
      SELECT t.id, t.slug, t.name, t.clan_tag, tm.role, true
      FROM public.team_members tm
      WHERE tm.team_id = inv.team_id AND tm.user_id = uid;
    RETURN;
  END IF;

  IF inv.max_uses IS NOT NULL AND inv.uses_count >= inv.max_uses THEN
    RAISE EXCEPTION 'Invite code has reached maximum uses';
  END IF;

  INSERT INTO public.team_members (team_id, user_id, role)
  VALUES (inv.team_id, uid, inv.role)
  ON CONFLICT (team_id, user_id) DO NOTHING;

  GET DIAGNOSTICS inserted_count = ROW_COUNT;

  IF inserted_count > 0 THEN
    UPDATE public.team_invites
    SET uses_count = uses_count + 1
    WHERE id = inv.id;

    UPDATE public.profiles
    SET default_team_id = COALESCE(default_team_id, inv.team_id)
    WHERE id = uid;
  END IF;

  RETURN QUERY SELECT t.id, t.slug, t.name, t.clan_tag, inv.role, (inserted_count = 0);
END;
$$;

-- Helper used by server multi-POV ingest transactions (service_role)
CREATE OR REPLACE FUNCTION public.acquire_match_ingest_lock(p_team_id uuid, p_match_session_id text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(p_team_id::text || ':' || p_match_session_id, 0));
$$;

-- ---------------------------------------------------------------------------
-- 4. Team-Scoped Scrims, Matches, Multi-POV & Normalized Analytics Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.scrims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  opponent text,
  team_tag text,
  played_at bigint,
  notes text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_scrims_team_played ON public.scrims(team_id, played_at DESC);

CREATE TABLE IF NOT EXISTS public.matches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  scrim_id uuid REFERENCES public.scrims(id) ON DELETE SET NULL,
  match_session_id text NOT NULL CHECK (length(trim(match_session_id)) > 0),
  primary_sha256 text NOT NULL,
  filename text NOT NULL,
  crep_storage_path text NOT NULL,
  crep_version integer NOT NULL DEFAULT 1 CHECK (crep_version >= 1),
  raw_storage_path text,
  region text NOT NULL CHECK (region IN ('garena', 'global')),
  package_name text,
  recorded_at bigint NOT NULL,
  map_id integer NOT NULL,
  map_name text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('hardpoint', 'snd', 'control', 'training', 'unknown')),
  room_type text NOT NULL DEFAULT 'custom' CHECK (room_type IN ('custom', 'ranked', 'training')),
  has_rules boolean NOT NULL DEFAULT false,
  live_start_ms integer NOT NULL DEFAULT 0,
  duration_ms integer NOT NULL,
  score_team0 integer NOT NULL,
  score_team1 integer NOT NULL,
  focus_team smallint NOT NULL DEFAULT 0 CHECK (focus_team IN (0, 1)),
  team_tag text,
  pov_count integer NOT NULL DEFAULT 1 CHECK (pov_count >= 1),
  pov_player_uids text[] NOT NULL DEFAULT '{}',
  notes text,
  forensics_json jsonb,
  summary_json jsonb NOT NULL,
  analytics_schema_version integer NOT NULL DEFAULT 7,
  analytics_json jsonb,
  uploaded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_matches_team_session UNIQUE (team_id, match_session_id)
);

CREATE INDEX IF NOT EXISTS idx_matches_team_recorded ON public.matches(team_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_matches_team_mode_map ON public.matches(team_id, mode, map_id);
CREATE INDEX IF NOT EXISTS idx_matches_team_scrim ON public.matches(team_id, scrim_id);
CREATE INDEX IF NOT EXISTS idx_matches_team_sha256 ON public.matches(team_id, primary_sha256);

CREATE TABLE IF NOT EXISTS public.match_povs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  sha256 text NOT NULL,
  filename text NOT NULL,
  pov_player_uid text,
  raw_storage_path text,
  uploaded_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_match_povs_team_sha256 UNIQUE (team_id, sha256)
);

CREATE INDEX IF NOT EXISTS idx_match_povs_match ON public.match_povs(match_id);

CREATE TABLE IF NOT EXISTS public.match_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  player_uid text NOT NULL,
  ign text NOT NULL,
  team_slot smallint NOT NULL CHECK (team_slot IN (0, 1)),
  is_bot boolean NOT NULL DEFAULT false,
  is_spectator boolean NOT NULL DEFAULT false,
  is_pov boolean NOT NULL DEFAULT false,
  kills integer NOT NULL DEFAULT 0,
  deaths integer NOT NULL DEFAULT 0,
  assists integer NOT NULL DEFAULT 0,
  score integer NOT NULL DEFAULT 0,
  damage integer NOT NULL DEFAULT 0,
  objective_ticks integer NOT NULL DEFAULT 0,
  shots_fired integer NOT NULL DEFAULT 0,
  shots_hit integer NOT NULL DEFAULT 0,
  headshots integer NOT NULL DEFAULT 0,
  headshot_pct numeric(5, 2) NOT NULL DEFAULT 0,
  headshot_kill_pct numeric(5, 2) NOT NULL DEFAULT 0,
  avg_ttk_ms integer,
  first_bloods integer NOT NULL DEFAULT 0,
  first_deaths integer NOT NULL DEFAULT 0,
  trades_made integer NOT NULL DEFAULT 0,
  trades_missed integer NOT NULL DEFAULT 0,
  untraded_deaths integer NOT NULL DEFAULT 0,
  no_gun_deaths integer NOT NULL DEFAULT 0,
  match_rating numeric(6, 3),
  role_tag text,
  slides integer NOT NULL DEFAULT 0,
  jumps integer NOT NULL DEFAULT 0,
  crouches integer NOT NULL DEFAULT 0,
  prones integer NOT NULL DEFAULT 0,
  mantles integer NOT NULL DEFAULT 0,
  distance_m numeric(8, 2) NOT NULL DEFAULT 0,
  max_speed_ms numeric(6, 2) NOT NULL DEFAULT 0,
  primary_weapon_id integer,
  attachment_ids integer[] NOT NULL DEFAULT '{}',
  secondary_weapon_id integer,
  lethal_id integer,
  tactical_id integer,
  perk_ids integer[] NOT NULL DEFAULT '{}',
  operator_skill_id integer,
  scorestreak_ids integer[] NOT NULL DEFAULT '{}',
  device_model text,
  os_version text,
  gpu text,
  isp_carrier text,
  network_type text,
  account_bind text,
  clan text,
  mp_rank_points integer,
  min_ping_ms integer,
  avg_ping_ms integer,
  max_ping_ms integer,
  CONSTRAINT uq_match_players_match_uid UNIQUE (match_id, player_uid)
);

CREATE INDEX IF NOT EXISTS idx_match_players_team_uid ON public.match_players(team_id, player_uid);
CREATE INDEX IF NOT EXISTS idx_match_players_team_hs ON public.match_players(team_id, headshot_pct DESC);
CREATE INDEX IF NOT EXISTS idx_match_players_team_rating ON public.match_players(team_id, match_rating DESC);

CREATE TABLE IF NOT EXISTS public.match_player_weapons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  player_uid text NOT NULL,
  weapon_id integer NOT NULL,
  weapon_name text,
  kills integer NOT NULL DEFAULT 0,
  shots_hit integer NOT NULL DEFAULT 0,
  headshots integer NOT NULL DEFAULT 0,
  headshot_pct numeric(5, 2) NOT NULL DEFAULT 0,
  damage integer NOT NULL DEFAULT 0,
  CONSTRAINT uq_match_weapons_match_uid_weapon UNIQUE (match_id, player_uid, weapon_id)
);

CREATE INDEX IF NOT EXISTS idx_match_weapons_team_weapon ON public.match_player_weapons(team_id, weapon_id);
CREATE INDEX IF NOT EXISTS idx_match_weapons_team_uid ON public.match_player_weapons(team_id, player_uid);

CREATE TABLE IF NOT EXISTS public.match_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  round_index integer NOT NULL,
  label text NOT NULL,
  start_ms integer NOT NULL,
  unlock_ms integer,
  end_ms integer NOT NULL,
  hill_index integer,
  atk_team smallint,
  winner_team smallint,
  outcome text,
  score_after_t0 integer,
  score_after_t1 integer,
  lives_left_t0 integer,
  lives_left_t1 integer,
  hill_x real,
  hill_z real,
  CONSTRAINT uq_match_rounds_match_idx UNIQUE (match_id, round_index)
);

CREATE INDEX IF NOT EXISTS idx_match_rounds_team_match ON public.match_rounds(team_id, match_id, round_index);

CREATE TABLE IF NOT EXISTS public.match_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  t_ms integer NOT NULL,
  round_index integer,
  event_type text NOT NULL,
  actor_uid text,
  target_uid text,
  team_slot smallint,
  weapon_id integer,
  is_headshot boolean NOT NULL DEFAULT false,
  damage_amount integer,
  distance_m real,
  death_reason text,
  x real,
  y real,
  z real,
  data_json jsonb
);

CREATE INDEX IF NOT EXISTS idx_match_events_team_match_t ON public.match_events(team_id, match_id, t_ms);
CREATE INDEX IF NOT EXISTS idx_match_events_team_type_actor ON public.match_events(team_id, event_type, actor_uid);
CREATE INDEX IF NOT EXISTS idx_match_events_team_type_target ON public.match_events(team_id, event_type, target_uid);

-- ---------------------------------------------------------------------------
-- 5. Team Prep, Playbook, Rosters, Annotations & Personal Development Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.team_rosters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  name text NOT NULL,
  anchor_player_id text,
  member_ids text[] NOT NULL DEFAULT '{}',
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_team_rosters_team ON public.team_rosters(team_id);

CREATE TABLE IF NOT EXISTS public.player_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  player_key text NOT NULL,
  alias text NOT NULL,
  canonical_name text,
  team_tag text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_player_aliases_team_key UNIQUE (team_id, player_key)
);

CREATE TABLE IF NOT EXISTS public.annotations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  match_id uuid NOT NULL REFERENCES public.matches(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  round_label text,
  t_ms integer,
  kind text NOT NULL DEFAULT 'stroke',
  geometry_json jsonb NOT NULL,
  label text,
  color text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_annotations_match ON public.annotations(match_id);
CREATE INDEX IF NOT EXISTS idx_annotations_team ON public.annotations(team_id);

CREATE TABLE IF NOT EXISTS public.strats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  map_id text NOT NULL,
  mode text NOT NULL DEFAULT 'hardpoint',
  title text NOT NULL,
  side text,
  tags text[] NOT NULL DEFAULT '{}',
  strokes_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  notes text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_strats_team_map ON public.strats(team_id, map_id);

CREATE TABLE IF NOT EXISTS public.callouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  map_id text NOT NULL,
  name text NOT NULL,
  x real NOT NULL,
  z real NOT NULL,
  color text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_callouts_team_map ON public.callouts(team_id, map_id);

CREATE TABLE IF NOT EXISTS public.session_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  session_key text NOT NULL,
  scrim_id uuid REFERENCES public.scrims(id) ON DELETE SET NULL,
  reviewer_name text NOT NULL,
  focus_player_id text,
  stars smallint NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comms smallint NOT NULL CHECK (comms BETWEEN 1 AND 5),
  teamwork smallint NOT NULL CHECK (teamwork BETWEEN 1 AND 5),
  mental smallint NOT NULL CHECK (mental BETWEEN 1 AND 5),
  aim smallint NOT NULL CHECK (aim BETWEEN 1 AND 5),
  notes text,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_session_reviews_team_key ON public.session_reviews(team_id, session_key);

CREATE TABLE IF NOT EXISTS public.objectives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  metric_key text NOT NULL,
  target_value double precision NOT NULL,
  comparator text NOT NULL CHECK (comparator IN ('lte', 'gte')),
  scope_mode text NOT NULL DEFAULT 'all' CHECK (scope_mode IN ('all', 'hardpoint', 'snd', 'control')),
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_objectives_team_user ON public.objectives(team_id, user_id);

CREATE TABLE IF NOT EXISTS public.mental_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  logged_date date NOT NULL,
  energy smallint NOT NULL CHECK (energy BETWEEN 1 AND 5),
  sleep smallint NOT NULL CHECK (sleep BETWEEN 1 AND 5),
  stress smallint NOT NULL CHECK (stress BETWEEN 1 AND 5),
  mood smallint NOT NULL CHECK (mood BETWEEN 1 AND 5),
  shared_with_staff boolean NOT NULL DEFAULT false,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_mental_logs_team_user_date UNIQUE (team_id, user_id, logged_date)
);

CREATE INDEX IF NOT EXISTS idx_mental_logs_team_user ON public.mental_logs(team_id, user_id, logged_date DESC);

-- ---------------------------------------------------------------------------
-- 6. updated_at Triggers
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'profiles',
    'teams',
    'platform_settings',
    'global_map_calibrations',
    'global_map_names',
    'scrims',
    'matches',
    'team_rosters',
    'strats',
    'session_reviews',
    'objectives'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_updated_at()',
      tbl,
      tbl
    );
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Explicit Least-Privilege Grants
-- ---------------------------------------------------------------------------

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon;

GRANT USAGE ON SCHEMA public TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.try_parse_uuid(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_team_member(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_team_role(uuid, text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_team_invite(text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.acquire_match_ingest_lock(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_match_ingest_lock(uuid, text) TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.match_povs, public.match_players, public.match_player_weapons, public.match_rounds, public.match_events FROM authenticated;
REVOKE INSERT, DELETE ON public.profiles FROM authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 8. Row-Level Security (Strict Team Isolation)
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.global_map_calibrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.global_map_names ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scrims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_povs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_players ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_player_weapons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_rosters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.player_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.annotations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.callouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.objectives ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mental_logs ENABLE ROW LEVEL SECURITY;

-- Fix pg_temp safety note & ensure profiles_select uses SECURITY DEFINER helper cleanly
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated
  USING (
    id = (select auth.uid())
    OR public.is_platform_admin()
    OR EXISTS (
      SELECT 1
      FROM public.team_members my_tm
      JOIN public.team_members other_tm ON other_tm.team_id = my_tm.team_id
      WHERE my_tm.user_id = (select auth.uid())
        AND other_tm.user_id = profiles.id
    )
  );
CREATE POLICY profiles_update_self ON public.profiles FOR UPDATE TO authenticated
  USING (id = (select auth.uid()) OR public.is_platform_admin())
  WITH CHECK (id = (select auth.uid()) OR public.is_platform_admin());

-- teams
CREATE POLICY teams_select ON public.teams FOR SELECT TO authenticated
  USING (public.is_team_member(id) OR public.is_platform_admin());
CREATE POLICY teams_insert_admin ON public.teams FOR INSERT TO authenticated
  WITH CHECK (public.is_platform_admin());
CREATE POLICY teams_update_staff ON public.teams FOR UPDATE TO authenticated
  USING (public.has_team_role(id, ARRAY['captain', 'coach']))
  WITH CHECK (public.has_team_role(id, ARRAY['captain', 'coach']));
CREATE POLICY teams_delete_admin ON public.teams FOR DELETE TO authenticated
  USING (public.is_platform_admin());

-- team_members
CREATE POLICY team_members_select ON public.team_members FOR SELECT TO authenticated
  USING (
    user_id = (select auth.uid())
    OR public.is_team_member(team_id)
    OR public.is_platform_admin()
  );
CREATE POLICY team_members_insert_captain ON public.team_members FOR INSERT TO authenticated
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain']));
CREATE POLICY team_members_update_captain ON public.team_members FOR UPDATE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain']))
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain']));
CREATE POLICY team_members_delete_captain_or_self ON public.team_members FOR DELETE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain']) OR user_id = (select auth.uid()));

-- team_invites (direct access restricted to staff; regular users use redeem_team_invite RPC)
CREATE POLICY team_invites_select_staff ON public.team_invites FOR SELECT TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY team_invites_insert_staff ON public.team_invites FOR INSERT TO authenticated
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY team_invites_update_staff ON public.team_invites FOR UPDATE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']))
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY team_invites_delete_staff ON public.team_invites FOR DELETE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));

-- platform_settings
CREATE POLICY platform_settings_select ON public.platform_settings FOR SELECT TO authenticated
  USING (true);
CREATE POLICY platform_settings_insert_admin ON public.platform_settings FOR INSERT TO authenticated
  WITH CHECK (public.is_platform_admin());
CREATE POLICY platform_settings_update_admin ON public.platform_settings FOR UPDATE TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());
CREATE POLICY platform_settings_delete_admin ON public.platform_settings FOR DELETE TO authenticated
  USING (public.is_platform_admin());

-- global_map_calibrations & global_map_names
CREATE POLICY global_map_cal_select ON public.global_map_calibrations FOR SELECT TO authenticated
  USING (true);
CREATE POLICY global_map_cal_insert_admin ON public.global_map_calibrations FOR INSERT TO authenticated
  WITH CHECK (public.is_platform_admin());
CREATE POLICY global_map_cal_update_admin ON public.global_map_calibrations FOR UPDATE TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());
CREATE POLICY global_map_cal_delete_admin ON public.global_map_calibrations FOR DELETE TO authenticated
  USING (public.is_platform_admin());

CREATE POLICY global_map_names_select ON public.global_map_names FOR SELECT TO authenticated
  USING (true);
CREATE POLICY global_map_names_insert_admin ON public.global_map_names FOR INSERT TO authenticated
  WITH CHECK (public.is_platform_admin());
CREATE POLICY global_map_names_update_admin ON public.global_map_names FOR UPDATE TO authenticated
  USING (public.is_platform_admin())
  WITH CHECK (public.is_platform_admin());
CREATE POLICY global_map_names_delete_admin ON public.global_map_names FOR DELETE TO authenticated
  USING (public.is_platform_admin());

-- scrims
CREATE POLICY scrims_select ON public.scrims FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY scrims_insert ON public.scrims FOR INSERT TO authenticated
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY scrims_update ON public.scrims FOR UPDATE TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin())
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY scrims_delete_staff ON public.scrims FOR DELETE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));

-- matches (inserts performed authoritatively by server service_role; staff can update metadata & delete)
CREATE POLICY matches_select ON public.matches FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY matches_update_staff ON public.matches FOR UPDATE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']))
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY matches_delete_staff ON public.matches FOR DELETE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));

-- normalized match telemetry child tables (read-only for team members; written atomically by service_role)
CREATE POLICY match_povs_select ON public.match_povs FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY match_players_select ON public.match_players FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY match_player_weapons_select ON public.match_player_weapons FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY match_rounds_select ON public.match_rounds FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY match_events_select ON public.match_events FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());

-- team prep tables
CREATE POLICY team_rosters_select ON public.team_rosters FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY team_rosters_insert_staff ON public.team_rosters FOR INSERT TO authenticated
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY team_rosters_update_staff ON public.team_rosters FOR UPDATE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']))
  WITH CHECK (public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY team_rosters_delete_staff ON public.team_rosters FOR DELETE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));

CREATE POLICY player_aliases_select ON public.player_aliases FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY player_aliases_insert ON public.player_aliases FOR INSERT TO authenticated
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY player_aliases_update ON public.player_aliases FOR UPDATE TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin())
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY player_aliases_delete_staff ON public.player_aliases FOR DELETE TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));

CREATE POLICY annotations_select ON public.annotations FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY annotations_insert ON public.annotations FOR INSERT TO authenticated
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY annotations_update ON public.annotations FOR UPDATE TO authenticated
  USING (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']))
  WITH CHECK (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY annotations_delete ON public.annotations FOR DELETE TO authenticated
  USING (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']));

CREATE POLICY strats_select ON public.strats FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY strats_insert ON public.strats FOR INSERT TO authenticated
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY strats_update ON public.strats FOR UPDATE TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin())
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY strats_delete ON public.strats FOR DELETE TO authenticated
  USING (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']));

CREATE POLICY callouts_select ON public.callouts FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY callouts_insert ON public.callouts FOR INSERT TO authenticated
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY callouts_update ON public.callouts FOR UPDATE TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin())
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY callouts_delete ON public.callouts FOR DELETE TO authenticated
  USING (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']));

CREATE POLICY session_reviews_select ON public.session_reviews FOR SELECT TO authenticated
  USING (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY session_reviews_insert ON public.session_reviews FOR INSERT TO authenticated
  WITH CHECK (public.is_team_member(team_id) OR public.is_platform_admin());
CREATE POLICY session_reviews_update ON public.session_reviews FOR UPDATE TO authenticated
  USING (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']))
  WITH CHECK (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']));
CREATE POLICY session_reviews_delete ON public.session_reviews FOR DELETE TO authenticated
  USING (created_by = (select auth.uid()) OR public.has_team_role(team_id, ARRAY['captain', 'coach']));

-- objectives (personal per player inside a team; staff can read)
CREATE POLICY objectives_select ON public.objectives FOR SELECT TO authenticated
  USING (
    (user_id = (select auth.uid()) AND public.is_team_member(team_id))
    OR public.has_team_role(team_id, ARRAY['captain', 'coach'])
  );
CREATE POLICY objectives_insert ON public.objectives FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()) AND public.is_team_member(team_id));
CREATE POLICY objectives_update ON public.objectives FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid()) AND public.is_team_member(team_id))
  WITH CHECK (user_id = (select auth.uid()) AND public.is_team_member(team_id));
CREATE POLICY objectives_delete ON public.objectives FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()) AND public.is_team_member(team_id));

-- mental_logs (strictly personal unless shared_with_staff = true)
CREATE POLICY mental_logs_select ON public.mental_logs FOR SELECT TO authenticated
  USING (
    (user_id = (select auth.uid()) AND public.is_team_member(team_id))
    OR (shared_with_staff = true AND public.has_team_role(team_id, ARRAY['captain', 'coach']))
  );
CREATE POLICY mental_logs_insert ON public.mental_logs FOR INSERT TO authenticated
  WITH CHECK (user_id = (select auth.uid()) AND public.is_team_member(team_id));
CREATE POLICY mental_logs_update ON public.mental_logs FOR UPDATE TO authenticated
  USING (user_id = (select auth.uid()) AND public.is_team_member(team_id))
  WITH CHECK (user_id = (select auth.uid()) AND public.is_team_member(team_id));
CREATE POLICY mental_logs_delete ON public.mental_logs FOR DELETE TO authenticated
  USING (user_id = (select auth.uid()) AND public.is_team_member(team_id));

-- ---------------------------------------------------------------------------
-- 9. Supabase Storage Buckets & Strict Team-Scoped Storage RLS
-- ---------------------------------------------------------------------------

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
  ('raw-uploads', 'raw-uploads', false, 26214400, ARRAY['application/octet-stream']),
  ('replays-crep', 'replays-crep', false, 15728640, ARRAY['application/octet-stream']),
  ('replays-raw', 'replays-raw', false, 26214400, ARRAY['application/octet-stream']),
  ('map-assets', 'map-assets', true, 15728640, ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Team members can upload temporary .bin files only into {team_id}/*
DROP POLICY IF EXISTS prism_raw_uploads_insert ON storage.objects;
CREATE POLICY prism_raw_uploads_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'raw-uploads'
    AND public.is_team_member(public.try_parse_uuid((storage.foldername(name))[1]))
  );

DROP POLICY IF EXISTS prism_raw_uploads_select ON storage.objects;
CREATE POLICY prism_raw_uploads_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'raw-uploads'
    AND (
      public.is_team_member(public.try_parse_uuid((storage.foldername(name))[1]))
      OR public.is_platform_admin()
    )
  );

-- Team members can download their own team's pre-decoded .crep replay files only
DROP POLICY IF EXISTS prism_replays_crep_select ON storage.objects;
CREATE POLICY prism_replays_crep_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'replays-crep'
    AND (
      public.is_team_member(public.try_parse_uuid((storage.foldername(name))[1]))
      OR public.is_platform_admin()
    )
  );

-- Optional raw .bin archive is readable only by Platform Admin
DROP POLICY IF EXISTS prism_replays_raw_admin ON storage.objects;
CREATE POLICY prism_replays_raw_admin ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'replays-raw' AND public.is_platform_admin());

-- Global map assets: public read, Platform Admin write
DROP POLICY IF EXISTS prism_map_assets_read ON storage.objects;
CREATE POLICY prism_map_assets_read ON storage.objects FOR SELECT
  USING (bucket_id = 'map-assets');

DROP POLICY IF EXISTS prism_map_assets_write_admin ON storage.objects;
CREATE POLICY prism_map_assets_write_admin ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'map-assets' AND public.is_platform_admin());

DROP POLICY IF EXISTS prism_map_assets_update_admin ON storage.objects;
CREATE POLICY prism_map_assets_update_admin ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'map-assets' AND public.is_platform_admin())
  WITH CHECK (bucket_id = 'map-assets' AND public.is_platform_admin());

DROP POLICY IF EXISTS prism_map_assets_delete_admin ON storage.objects;
CREATE POLICY prism_map_assets_delete_admin ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'map-assets' AND public.is_platform_admin());
