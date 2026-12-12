-- BOb-39 · bob.bob_ai_cell_state() reads its tenant from bob.ai_org().
-- docs/bobee-inference.md §6.2 (BQ-2, F-80).
--
-- CREATE OR REPLACE with the same signature, return columns, body shape,
-- owner and grants, as F-60 did: bob.v_ai_cell_state reads it, and the
-- migration that made it (20261121200100) is not edited. Only the claim
-- changes: bob.ai_org() instead of auth.jwt() ->> 'org_id'. A singular claim,
-- a claim left on the session, or a claim without this transaction's seal now
-- reads nothing.

BEGIN;

CREATE OR REPLACE FUNCTION bob.bob_ai_cell_state()
RETURNS TABLE (
  org_id          UUID,
  channel_id      UUID,
  metric          TEXT,
  actor_type      TEXT,
  bucket_start    TIMESTAMPTZ,
  state           TEXT,
  reasons         TEXT[],
  value           NUMERIC,
  provisional     BOOLEAN,
  liveness_source TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = bob, public
BEGIN ATOMIC
  WITH claim AS (
    SELECT bob.ai_org() AS org_id
  )
  SELECT s.org_id, s.channel_id, s.metric, s.actor_type, s.bucket_start,
         s.state, s.reasons, s.value, s.provisional, s.liveness_source
    FROM claim
   CROSS JOIN LATERAL bob.bob_cell_state(
           claim.org_id,
           ARRAY(SELECT c.id FROM bob.channels c WHERE c.org_id = claim.org_id),
           date_trunc('day', now(), 'UTC'),
           date_bin('5 minutes', now(), TIMESTAMPTZ '1970-01-01 00:00:00+00')
             + interval '5 minutes') s
   WHERE claim.org_id IS NOT NULL
     AND s.org_id = claim.org_id;
END;

COMMENT ON FUNCTION bob.bob_ai_cell_state() IS
  'Slice 3 spec §7 (R6), docs/bobee-inference.md §6.2. Definer, owned by the '
  'migration owner: bob_cell_state for the tenant of bob.ai_org() over the '
  'current day. Filters on it itself. EXECUTE: bob_ai_ro alone, through '
  'bob.v_ai_cell_state.';

COMMIT;
