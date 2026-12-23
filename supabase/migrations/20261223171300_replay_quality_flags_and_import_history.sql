-- Phase 3: Replay quality flags, manual override, indexed effective-flag column,
-- import history index, and idempotent backfill for existing matches.

ALTER TABLE public.matches
  ADD COLUMN IF NOT EXISTS quality_flags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS flag_override text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_matches_flag_override'
  ) THEN
    ALTER TABLE public.matches
      ADD CONSTRAINT chk_matches_flag_override
      CHECK (flag_override IS NULL OR flag_override IN ('keep', 'flagged'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'matches'
      AND column_name = 'is_flagged_effective'
  ) THEN
    ALTER TABLE public.matches
      ADD COLUMN is_flagged_effective boolean
        GENERATED ALWAYS AS (
          CASE
            WHEN flag_override = 'keep' THEN false
            WHEN flag_override = 'flagged' THEN true
            ELSE cardinality(quality_flags) > 0
          END
        ) STORED;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_matches_team_flagged_recorded
  ON public.matches (team_id, is_flagged_effective, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_team_audit_logs_team_replay_created
  ON public.team_audit_logs (team_id, created_at DESC)
  WHERE entity_type = 'replay';

-- Idempotent backfill matching classifyReplayQuality() rules from @codm/replay-parser
-- Competitive map IDs derived from packages/codm-replay-parser/src/registries/maps.json (excluding 271712512 Training Range)
WITH evaluated AS (
  SELECT
    m.id,
    ARRAY_REMOVE(ARRAY[
      CASE
        WHEN m.score_team0 = 0 AND m.score_team1 = 0 THEN 'zero_zero_draw'
        ELSE NULL
      END,
      CASE
        WHEN m.map_id NOT IN (
          268500997, -- Tunisia
          269549592, -- Takeoff
          269549600, 268501024, -- Summit
          269549652, -- Hacienda
          269549687, -- Combine
          269549589, 268501013, 100001, -- Firing Range
          270139394, 268500994, 100002, -- Standoff
          270139414, 268501014, 100003, -- Raid
          269549639, 268501063, 100006, -- Slums
          269549672, 100011, -- Arsenal
          270139493, 100013, -- Crossroads Strike
          268501045, 100015, -- Coastal
          268501015, 100016 -- Meltdown
        ) THEN 'non_comp_map'
        ELSE NULL
      END,
      CASE
        WHEN pc.total_humans < 8 OR LEAST(pc.t0_humans, pc.t1_humans) < 4 THEN 'small_lobby'
        ELSE NULL
      END,
      CASE
        WHEN m.score_team0 = 0 AND m.score_team1 = 0 THEN NULL
        WHEN m.mode = 'hardpoint'
          AND GREATEST(m.score_team0, m.score_team1) < CASE WHEN COALESCE(NULLIF(m.summary_json->>'scoreLimit', '')::int, 0) >= 50 THEN (m.summary_json->>'scoreLimit')::int ELSE 250 END
          AND NOT (
            COALESCE(NULLIF(m.summary_json->>'timeLimitSec', '')::int, 0) > 0
            AND GREATEST(0, m.duration_ms - COALESCE(m.live_start_ms, 0)) >= ((m.summary_json->>'timeLimitSec')::int - 15) * 1000
          ) THEN 'unfinished'
        WHEN m.mode = 'snd'
          AND GREATEST(m.score_team0, m.score_team1) < CASE WHEN COALESCE(NULLIF(m.summary_json->>'scoreLimit', '')::int, 0) >= 3 THEN (m.summary_json->>'scoreLimit')::int ELSE 6 END
          THEN 'unfinished'
        WHEN m.mode = 'control'
          AND GREATEST(m.score_team0, m.score_team1) < CASE WHEN COALESCE(NULLIF(m.summary_json->>'scoreLimit', '')::int, 0) >= 2 THEN (m.summary_json->>'scoreLimit')::int ELSE 3 END
          THEN 'unfinished'
        ELSE NULL
      END
    ]::text[], NULL) AS computed_flags
  FROM public.matches m
  CROSS JOIN LATERAL (
    SELECT
      COUNT(*) FILTER (
        WHERE COALESCE((p->>'isBot')::boolean, false) = false
          AND COALESCE((p->>'isSpectator')::boolean, false) = false
      ) AS total_humans,
      COUNT(*) FILTER (
        WHERE COALESCE((p->>'isBot')::boolean, false) = false
          AND COALESCE((p->>'isSpectator')::boolean, false) = false
          AND (p->>'team')::int = 0
      ) AS t0_humans,
      COUNT(*) FILTER (
        WHERE COALESCE((p->>'isBot')::boolean, false) = false
          AND COALESCE((p->>'isSpectator')::boolean, false) = false
          AND (p->>'team')::int = 1
      ) AS t1_humans
    FROM jsonb_array_elements(COALESCE(m.summary_json->'players', '[]'::jsonb)) AS p
  ) pc
)
UPDATE public.matches m
SET
  quality_flags = e.computed_flags,
  summary_json = jsonb_set(
    COALESCE(m.summary_json, '{}'::jsonb),
    '{qualityFlags}',
    to_jsonb(e.computed_flags),
    true
  )
FROM evaluated e
WHERE m.id = e.id
  AND m.quality_flags IS DISTINCT FROM e.computed_flags;
