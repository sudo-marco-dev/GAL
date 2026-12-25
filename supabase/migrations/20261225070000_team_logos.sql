-- Custom team logo URL column, public raster-only team-logos bucket,
-- captain/coach/platform-admin team-scoped Storage RLS, and updated public stats RPC.
-- Safe for transactional GitHub auto-deploy (no CONCURRENTLY, no BEGIN/COMMIT).

ALTER TABLE public.teams
  ADD COLUMN IF NOT EXISTS logo_url text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_teams_logo_url_https'
  ) THEN
    ALTER TABLE public.teams
      ADD CONSTRAINT chk_teams_logo_url_https
      CHECK (logo_url IS NULL OR (length(logo_url) <= 512 AND logo_url ~ '^https://'));
  END IF;
END $$;

-- Public bucket strictly for raster images (no SVG to eliminate stored XSS risk).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'team-logos',
  'team-logos',
  true,
  2097152,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS prism_team_logos_select ON storage.objects;
CREATE POLICY prism_team_logos_select ON storage.objects FOR SELECT TO public
  USING (bucket_id = 'team-logos');

DROP POLICY IF EXISTS prism_team_logos_insert ON storage.objects;
CREATE POLICY prism_team_logos_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'team-logos'
    AND (
      public.has_team_role(public.try_parse_uuid((storage.foldername(name))[1]), ARRAY['captain', 'coach'])
      OR public.is_platform_admin()
    )
  );

DROP POLICY IF EXISTS prism_team_logos_update ON storage.objects;
CREATE POLICY prism_team_logos_update ON storage.objects FOR UPDATE TO authenticated
  USING (
    bucket_id = 'team-logos'
    AND (
      public.has_team_role(public.try_parse_uuid((storage.foldername(name))[1]), ARRAY['captain', 'coach'])
      OR public.is_platform_admin()
    )
  )
  WITH CHECK (
    bucket_id = 'team-logos'
    AND (
      public.has_team_role(public.try_parse_uuid((storage.foldername(name))[1]), ARRAY['captain', 'coach'])
      OR public.is_platform_admin()
    )
  );

DROP POLICY IF EXISTS prism_team_logos_delete ON storage.objects;
CREATE POLICY prism_team_logos_delete ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'team-logos'
    AND (
      public.has_team_role(public.try_parse_uuid((storage.foldername(name))[1]), ARRAY['captain', 'coach'])
      OR public.is_platform_admin()
    )
  );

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
          'clanTag', t.clan_tag,
          'logoUrl', t.logo_url
        )
        ORDER BY lower(t.name) ASC, t.name ASC
      )
      FROM public.teams t
    ), '[]'::jsonb)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.get_prism_public_stats() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_prism_public_stats() TO service_role;
