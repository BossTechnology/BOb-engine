-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 3, follow-up · the row total
-- bob_cell_row_total(org, channels[], from, to): §6 over actor types too.
--
-- bob_cell_rollup is per (metric, actor_type), so the total of each matrix row
-- had no rollup, and bob-web painted it with a rule of its own (Bob-New
-- ESTADO.md, "P-3 · Slice 3": observed if any actor is, otherwise the first
-- state in §2's order). "No rule lives in TypeScript" (§7): this is that rule,
-- in the database, read from bob_cell_state like the rollup beside it.
--
-- Per metric, over every selected channel, bucket and actor type:
--   pool         the cells, leaving out the not_applicable ones unless every
--                cell of the metric is not_applicable. not_applicable is a
--                property of the pair (metric, actor_type) (§3 step 1): an
--                actor that cannot produce a metric does not make the row
--                inapplicable. Without it, Resolved's total would always be
--                not_applicable, because the customer never resolves.
--   state        observed if any cell of the pool is; otherwise the first
--                state, in §2's order, among the pool
--   reasons      the distinct reasons of the pool's cells in that state, in the
--                rollup's order (position, first bucket, name)
--   value        the sum of the observed cells (declared-absent zeros count as
--                the zeros they are); NULL when nothing is observed
--   provisional  any observed cell is
--   coverage     {"n": channels with an observed cell for any actor,
--                 "m": channels selected, "excluded": [{channel_id, state,
--                 reasons}, …]}, each channel standing as the row does
-- An empty selection is not_applicable, with no_channels_selected (R7), one
-- row per metric the rollup lists.
--
-- Channel figures (actor_type NULL: sentiment, health) have one actor grain,
-- so their total is the rollup's row, without the actor_type column.
--
-- In `bob`, invoker under RLS, BEGIN ATOMIC, the same as bob_cell_rollup (§7,
-- F-47). It reads bob_cell_state and restates nothing of §3.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_cell_row_total(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ
) RETURNS TABLE (
  org_id      UUID,
  metric      TEXT,
  state       TEXT,
  reasons     TEXT[],
  value       NUMERIC,
  provisional BOOLEAN,
  coverage    JSONB
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  WITH
  cell AS (
    SELECT s.*,
           CASE s.state WHEN 'not_applicable' THEN 1 WHEN 'not_configured' THEN 2
                        WHEN 'pending' THEN 3 WHEN 'not_observed' THEN 4
                        WHEN 'observed' THEN 5 END AS rank
      FROM bob.bob_cell_state(p_org, p_channels, p_from, p_to) s
  ),
  -- The pool: not_applicable cells only count when the metric has nothing else.
  pool AS (
    SELECT c.*
      FROM cell c
     WHERE c.rank > 1
        OR NOT EXISTS (SELECT 1 FROM cell o WHERE o.metric = c.metric AND o.rank > 1)
  ),
  -- Each channel's standing for the row over the frame and the actors.
  per_channel AS (
    SELECT p.metric, p.channel_id,
           CASE WHEN bool_or(p.state = 'observed') THEN 5 ELSE min(p.rank) END AS rank
      FROM pool p
     GROUP BY p.metric, p.channel_id
  ),
  per_channel_reasons AS (
    SELECT pc.metric, pc.channel_id, pc.rank,
           ARRAY(SELECT q.reason
                   FROM (SELECT u.reason, min(p.bucket_start) AS first_at, min(u.pos) AS pos
                           FROM pool p
                          CROSS JOIN LATERAL unnest(p.reasons) WITH ORDINALITY u(reason, pos)
                          WHERE p.metric = pc.metric AND p.channel_id = pc.channel_id
                            AND p.rank = pc.rank
                          GROUP BY u.reason) q
                  ORDER BY q.pos, q.first_at, q.reason) AS reasons
      FROM per_channel pc
  ),
  per_metric AS (
    SELECT p.org_id, p.metric,
           CASE WHEN bool_or(p.state = 'observed') THEN 5 ELSE min(p.rank) END AS rank,
           sum(p.value) FILTER (WHERE p.state = 'observed') AS value,
           coalesce(bool_or(p.provisional) FILTER (WHERE p.state = 'observed'), false) AS provisional
      FROM pool p
     GROUP BY p.org_id, p.metric
  ),
  rolled AS (
    SELECT pm.org_id, pm.metric,
           (ARRAY['not_applicable', 'not_configured', 'pending', 'not_observed', 'observed'])[pm.rank] AS state,
           ARRAY(SELECT q.reason
                   FROM (SELECT u.reason, min(u.pos) AS pos, min(p.bucket_start) AS first_at
                           FROM pool p
                          CROSS JOIN LATERAL unnest(p.reasons) WITH ORDINALITY u(reason, pos)
                          WHERE p.metric = pm.metric AND p.rank = pm.rank
                          GROUP BY u.reason) q
                  ORDER BY q.pos, q.first_at, q.reason) AS reasons,
           pm.value, pm.provisional,
           jsonb_build_object(
             'n', (SELECT count(*) FROM per_channel pc
                    WHERE pc.metric = pm.metric AND pc.rank = 5),
             'm', (SELECT count(*) FROM per_channel pc WHERE pc.metric = pm.metric),
             'excluded', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'channel_id', pr.channel_id,
                        'state', (ARRAY['not_applicable', 'not_configured', 'pending',
                                        'not_observed', 'observed'])[pr.rank],
                        'reasons', to_jsonb(pr.reasons))
                        ORDER BY pr.channel_id)
                 FROM per_channel_reasons pr
                WHERE pr.metric = pm.metric AND pr.rank <> 5), '[]'::jsonb)) AS coverage
      FROM per_metric pm
  )
  SELECT r.org_id, r.metric, r.state, r.reasons, r.value, r.provisional, r.coverage
    FROM rolled r
  UNION ALL
  -- R7: nothing selected. The rollup's own answer, one row per metric.
  SELECT DISTINCT n.org_id, n.metric, n.state, n.reasons, n.value, n.provisional, n.coverage
    FROM bob.bob_cell_rollup(p_org, p_channels, p_from, p_to) n
   WHERE cardinality(coalesce(p_channels, ARRAY[]::uuid[])) = 0;
END;

COMMENT ON FUNCTION bob.bob_cell_row_total(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Slice 3 spec §6 over actor types: the total of a matrix row, read from '
  'bob_cell_state. not_applicable actors are left out unless all are; observed '
  'if any cell is, otherwise the first state in §2''s order; coverage "n of m '
  'channels". Invoker, under RLS.';

-- Postgres hands EXECUTE on a new function to PUBLIC. Taken back, then given,
-- as bob_cell_rollup's.
REVOKE ALL ON FUNCTION bob.bob_cell_row_total(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.bob_cell_row_total(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO bob_app, authenticated;

COMMIT;
