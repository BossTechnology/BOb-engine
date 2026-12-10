-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 3, follow-up · M-4 (F-69)
-- bob_available_state refuses an organization the caller cannot see.
--
-- Found in the review of PR #40. Under A's claim, bob_available_state(B, …)
-- answered: bob_availability() saw none of B's rows under RLS and said what it
-- says of an unconfigured org of one's own (mix_not_declared, observed zeros).
-- Nothing measured leaked, but it never said "not yours", and a screen built on
-- it would paint a foreign org as empty. bob_evaluate already refuses NULL and
-- an unknown org (20261127100500); this does the same here.
--
-- ONE REFUSAL. NULL, unknown and foreign raise the same SQLSTATE (22023,
-- invalid_parameter_value) and the same message, so the refusal tells nobody
-- whether another org exists. "Can see" is RLS on bob.organizations under the
-- caller's claim: bob_app (F-46) and authenticated read their own row only.
--
-- WHY A HELPER. bob_available_state keeps its BEGIN ATOMIC body (§7, the test
-- "Available's translation … has a BEGIN ATOMIC body"), and such a body cannot
-- RAISE. The check is a plpgsql function beside it, in `bob` (it reads `bob`;
-- F-47), invoker, called as a one-time filter. Its body records nothing in
-- pg_depend, which is what plpgsql does; the function that calls it does.
--
-- Signature, columns and grants of bob_available_state are unchanged. Its
-- consumers are the Slice 3 tests; bob-web does not call it.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_require_visible_org(p_org UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = bob, public
AS $$
BEGIN
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM bob.organizations o WHERE o.id = p_org) THEN
    RAISE EXCEPTION 'needs an organization the caller can see, given %', p_org
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN true;
END
$$;

COMMENT ON FUNCTION bob.bob_require_visible_org(UUID) IS
  'M-4 (F-69). True when the caller sees the organization under RLS; otherwise '
  'raises 22023, the same for NULL, unknown and foreign. Invoker.';

CREATE OR REPLACE FUNCTION bob.bob_available_state(
  p_org                  UUID,
  p_channels             UUID[],
  p_user_volume          BIGINT      DEFAULT NULL,
  p_window_minutes       NUMERIC     DEFAULT NULL,
  p_avg_duration_minutes NUMERIC     DEFAULT NULL,
  p_at                   TIMESTAMPTZ DEFAULT now()
) RETURNS TABLE (
  actor_type TEXT,
  state      TEXT,
  reasons    TEXT[],
  value      NUMERIC
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  SELECT a.actor_type,
         CASE
           WHEN a.reason = 'no_channels_selected' THEN 'not_applicable'
           WHEN a.reason = 'mix_not_declared'     THEN 'not_configured'
           ELSE 'observed'
         END,
         CASE WHEN a.reason IS NULL THEN ARRAY[]::text[] ELSE ARRAY[a.reason] END,
         CASE
           WHEN a.reason IN ('no_channels_selected', 'mix_not_declared') THEN NULL
           ELSE coalesce(a.available, 0)::numeric
         END
    FROM public.bob_availability(p_org, p_channels, p_user_volume, p_window_minutes,
                                 p_avg_duration_minutes, p_at) a
   WHERE bob.bob_require_visible_org(p_org);
END;

COMMENT ON FUNCTION bob.bob_available_state(UUID, UUID[], BIGINT, NUMERIC, NUMERIC, TIMESTAMPTZ) IS
  'Slice 3 spec §4. Available in the cell''s shape: mix_not_declared is '
  'not_configured, no_channels_selected is not_applicable (R7), every other '
  'FR-23 reason is an observed 0 carrying that reason. Refuses (22023) an '
  'organization the caller cannot see (M-4, F-69).';

-- Postgres hands EXECUTE on a new function to PUBLIC. Taken back, then given
-- to the two roles that execute bob_available_state, which runs as its caller.
REVOKE ALL ON FUNCTION bob.bob_require_visible_org(UUID)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.bob_require_visible_org(UUID) TO bob_app, authenticated;

COMMIT;
