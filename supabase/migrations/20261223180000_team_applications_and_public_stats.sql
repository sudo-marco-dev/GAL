-- Phase 4: Team Applications workflow and public aggregate stats RPC for onboarding.
-- Safe for transactional GitHub auto-deploy (no CONCURRENTLY, no BEGIN/COMMIT).

CREATE TABLE IF NOT EXISTS public.team_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  ign text NOT NULL CHECK (length(trim(ign)) BETWEEN 1 AND 64),
  requested_role text NOT NULL DEFAULT 'player' CHECK (requested_role IN ('player', 'coach')),
  note text CHECK (note IS NULL OR length(note) <= 300),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  granted_role text CHECK (granted_role IS NULL OR granted_role IN ('player', 'coach', 'captain')),
  decision_note text CHECK (decision_note IS NULL OR length(decision_note) <= 300),
  reviewed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_team_applications_pending
  ON public.team_applications (team_id, user_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_team_applications_team_status_created
  ON public.team_applications (team_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_team_applications_user_created
  ON public.team_applications (user_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_team_applications_updated_at ON public.team_applications;
CREATE TRIGGER trg_team_applications_updated_at
  BEFORE UPDATE ON public.team_applications
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.team_applications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS team_applications_select ON public.team_applications;
CREATE POLICY team_applications_select
  ON public.team_applications
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    OR public.has_team_role(team_id, ARRAY['captain', 'coach'])
  );

-- All mutations run strictly through the Fastify backend using service_role.
REVOKE ALL ON TABLE public.team_applications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.team_applications TO authenticated;
GRANT ALL ON TABLE public.team_applications TO service_role;

-- Service-role-only aggregate stats RPC backing GET /api/public/stats (cached 60s at edge).
CREATE OR REPLACE FUNCTION public.get_prism_public_stats()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'replaysImported', (
      SELECT count(*)::integer
      FROM public.matches
      WHERE is_flagged_effective = false
    ),
    'teamsCount', (
      SELECT count(*)::integer
      FROM public.teams
    ),
    'playersTracked', (
      SELECT count(DISTINCT player_uid)::integer
      FROM public.match_players
      WHERE is_bot = false
        AND player_uid IS NOT NULL
        AND length(trim(player_uid)) > 0
    ),
    'teams', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'name', t.name,
          'clanTag', t.clan_tag
        )
        ORDER BY lower(t.name) ASC, t.name ASC
      )
      FROM public.teams t
    ), '[]'::jsonb)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.get_prism_public_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_prism_public_stats() TO service_role;
