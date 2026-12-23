-- PRISM: Lock SECURITY DEFINER function execution grants & index high-cardinality FK

REVOKE EXECUTE ON FUNCTION public.handle_new_auth_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.acquire_match_ingest_lock(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.try_parse_uuid(text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_platform_admin() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_team_member(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_team_role(uuid, text[]) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.redeem_team_invite(text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.try_parse_uuid(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_platform_admin() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_team_member(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_team_role(uuid, text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.redeem_team_invite(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.acquire_match_ingest_lock(uuid, text) TO service_role;

-- High-cardinality FK index for fast atomic multi-POV DELETE/re-INSERT & cascades
CREATE INDEX IF NOT EXISTS idx_match_events_match_id ON public.match_events(match_id);
CREATE INDEX IF NOT EXISTS idx_matches_scrim_id ON public.matches(scrim_id);
CREATE INDEX IF NOT EXISTS idx_objectives_user_id ON public.objectives(user_id);
CREATE INDEX IF NOT EXISTS idx_mental_logs_user_id ON public.mental_logs(user_id);
