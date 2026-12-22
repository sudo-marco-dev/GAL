-- PRISM: Fix PL/pgSQL OUT variable ambiguity on ON CONFLICT inside redeem_team_invite()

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
#variable_conflict use_column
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

  SELECT * INTO t FROM public.teams WHERE public.teams.id = inv.team_id;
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
  ON CONFLICT ON CONSTRAINT team_members_pkey DO NOTHING;

  GET DIAGNOSTICS inserted_count = ROW_COUNT;

  IF inserted_count > 0 THEN
    UPDATE public.team_invites
    SET uses_count = uses_count + 1
    WHERE public.team_invites.id = inv.id;

    UPDATE public.profiles
    SET default_team_id = COALESCE(default_team_id, inv.team_id)
    WHERE public.profiles.id = uid;
  END IF;

  RETURN QUERY SELECT t.id, t.slug, t.name, t.clan_tag, inv.role, (inserted_count = 0);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.redeem_team_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_team_invite(text) TO authenticated, service_role;
