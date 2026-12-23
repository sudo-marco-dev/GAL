-- Phase 2: Immutable team audit trail, tightened player_aliases RLS, and least-privilege grants

CREATE TABLE IF NOT EXISTS public.team_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_name text NOT NULL,
  actor_email text,
  actor_role text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  summary text NOT NULL,
  metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_team_audit_logs_team_created
  ON public.team_audit_logs (team_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_team_audit_logs_action
  ON public.team_audit_logs (team_id, action, created_at DESC);

ALTER TABLE public.team_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS team_audit_logs_select_staff ON public.team_audit_logs;
CREATE POLICY team_audit_logs_select_staff
  ON public.team_audit_logs
  FOR SELECT
  TO authenticated
  USING (public.has_team_role(team_id, ARRAY['captain', 'coach']));

-- Strictly append-only via service_role backend (no INSERT/UPDATE/DELETE for clients)
REVOKE ALL ON TABLE public.team_audit_logs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.team_audit_logs TO authenticated;
GRANT ALL ON TABLE public.team_audit_logs TO service_role;

-- Revoke excessive default DDL/trigger privileges from client roles across all public tables
REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM PUBLIC, anon, authenticated;

-- Tighten player_aliases writes: staff manage any UID in their team; players manage only their linked codm_player_uid
DROP POLICY IF EXISTS player_aliases_insert ON public.player_aliases;
CREATE POLICY player_aliases_insert
  ON public.player_aliases
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_team_role(team_id, ARRAY['captain', 'coach'])
    OR (
      public.is_team_member(team_id)
      AND player_key = (SELECT p.codm_player_uid FROM public.profiles p WHERE p.id = (select auth.uid()))
    )
  );

DROP POLICY IF EXISTS player_aliases_update ON public.player_aliases;
CREATE POLICY player_aliases_update
  ON public.player_aliases
  FOR UPDATE
  TO authenticated
  USING (
    public.has_team_role(team_id, ARRAY['captain', 'coach'])
    OR (
      public.is_team_member(team_id)
      AND player_key = (SELECT p.codm_player_uid FROM public.profiles p WHERE p.id = (select auth.uid()))
    )
  )
  WITH CHECK (
    public.has_team_role(team_id, ARRAY['captain', 'coach'])
    OR (
      public.is_team_member(team_id)
      AND player_key = (SELECT p.codm_player_uid FROM public.profiles p WHERE p.id = (select auth.uid()))
    )
  );

DROP POLICY IF EXISTS player_aliases_delete_staff ON public.player_aliases;
CREATE POLICY player_aliases_delete_staff
  ON public.player_aliases
  FOR DELETE
  TO authenticated
  USING (
    public.has_team_role(team_id, ARRAY['captain', 'coach'])
    OR (
      public.is_team_member(team_id)
      AND player_key = (SELECT p.codm_player_uid FROM public.profiles p WHERE p.id = (select auth.uid()))
    )
  );

-- Preserve exact return signature from 0003 while logging member.join atomically
CREATE OR REPLACE FUNCTION public.redeem_team_invite(invite_code text)
 RETURNS TABLE(team_id uuid, slug text, name text, clan_tag text, role text, already_member boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
#variable_conflict use_column
DECLARE
  uid uuid := (select auth.uid());
  inv public.team_invites%ROWTYPE;
  t public.teams%ROWTYPE;
  prof record;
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
    SELECT p.display_name, p.email INTO prof FROM public.profiles p WHERE p.id = uid;

    UPDATE public.team_invites
    SET uses_count = uses_count + 1
    WHERE public.team_invites.id = inv.id;

    UPDATE public.profiles
    SET default_team_id = COALESCE(default_team_id, inv.team_id)
    WHERE public.profiles.id = uid;

    INSERT INTO public.team_audit_logs (
      team_id, actor_user_id, actor_name, actor_email, actor_role,
      action, entity_type, entity_id, summary, metadata_json
    ) VALUES (
      inv.team_id,
      uid,
      COALESCE(NULLIF(trim(prof.display_name), ''), split_part(COALESCE(prof.email, 'player'), '@', 1)),
      prof.email,
      inv.role,
      'member.join',
      'member',
      uid::text,
      'Joined team using invite code ' || inv.code || ' as ' || inv.role,
      jsonb_build_object('invite_code', inv.code, 'role', inv.role)
    );
  END IF;

  RETURN QUERY SELECT t.id, t.slug, t.name, t.clan_tag, inv.role, (inserted_count = 0);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.redeem_team_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_team_invite(text) TO authenticated;
