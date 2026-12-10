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
-- Per metric, over every channel bob_cell_state returns, bucket and actor type:
--   pool         in each channel, the cells of the actors that can produce
--                the metric and are not declared absent. When a channel has
--                none, its declared-absent zeros (observed 0,
--                actor_not_present); when it has none of those either, its
--                not_applicable cells. not_applicable belongs to the pair
--                (metric, actor_type) (§3 step 1): an actor that cannot
--                produce a metric does not make the row inapplicable (else
--                Resolved's total would always be not_applicable). An absent
--                actor's zero does not paint the row observed while the actor
--                that works the channel is pending or not configured: absent is
--                not zero (§2; review of #103). Where every actor of a channel
--                is declared absent, that channel is the observed 0 (FR-11).
--   state        observed if any cell of the pool is; otherwise the first
--                state, in §2's order, among the pool
--   reasons      the distinct reasons of the pool's cells in that state: first
--                in §3 step 2's order (who can fix them, §2), then the others
--                by position in a cell, first bucket and name
--   value        the sum of the pool's observed cells; NULL when none is
--   provisional  any observed cell of the pool is
--   coverage     {"n": channels whose pool has an observed cell,
--                 "m": channels bob_cell_state returned for the metric (the
--                 selected ones the caller can see), "excluded": [{channel_id,
--                 state, reasons}, …]}, each channel standing as the row does
-- An empty selection is not_applicable, with no_channels_selected (R7), one
-- row per metric the rollup lists.
--
-- An organization the caller cannot see is refused (22023), with or without
-- channels, through bob_require_visible_org, as bob_available_state (M-4,
-- F-69, migration 20261209120000). bob_cell_rollup does not refuse yet.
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
                        WHEN 'observed' THEN 5 END AS rank,
           CASE WHEN s.state = 'not_applicable' THEN 3
                WHEN s.state = 'observed' AND 'actor_not_present' = ANY (s.reasons) THEN 2
                ELSE 1 END AS tier
      FROM bob.bob_cell_state(p_org, p_channels, p_from, p_to) s
  ),
  -- The pool: per channel, the best tier it has.
  pool AS (
    SELECT c.*
      FROM (SELECT c.*, min(c.tier) OVER (PARTITION BY c.metric, c.channel_id) AS best
              FROM cell c) c
     WHERE c.tier = c.best
  ),
  -- Each channel's standing for the row over the frame and the actors.
  per_channel AS (
    SELECT p.org_id, p.metric, p.channel_id,
           CASE WHEN bool_or(p.state = 'observed') THEN 5 ELSE min(p.rank) END AS rank,
           sum(p.value) FILTER (WHERE p.state = 'observed') AS value,
           coalesce(bool_or(p.provisional) FILTER (WHERE p.state = 'observed'), false) AS provisional
      FROM pool p
     GROUP BY p.org_id, p.metric, p.channel_id
  ),
  -- Every reason once per (metric, channel, rank), with where it first shows.
  -- canon is its place in §3 step 2, the order of who can fix it (§2): a
  -- reason's position inside one cell says nothing once actors with different
  -- lists are gathered (third review of #103). The prefix before ':' is the
  -- reason (capability_not_declared:<capability>). Other reasons (pending,
  -- not_observed, observed) come after, by position, bucket and name.
  reason_at AS (
    SELECT p.metric, p.channel_id, p.rank, u.reason,
           array_position(ARRAY['telemetry_not_started', 'source_key_unset', 'mix_not_declared',
                                'capability_not_declared', 'idle_bound_not_declared',
                                'no_ground_truth', 'no_definition'],
                          split_part(u.reason, ':', 1)) AS canon,
           min(u.pos) AS pos, min(p.bucket_start) AS first_at
      FROM pool p
     CROSS JOIN LATERAL unnest(p.reasons) WITH ORDINALITY u(reason, pos)
     GROUP BY p.metric, p.channel_id, p.rank, u.reason
  ),
  channel_reasons AS (
    SELECT pc.metric, pc.channel_id, pc.rank,
           coalesce(array_agg(r.reason ORDER BY r.canon NULLS LAST, r.pos, r.first_at, r.reason)
                      FILTER (WHERE r.reason IS NOT NULL), ARRAY[]::text[]) AS reasons
      FROM per_channel pc
      LEFT JOIN reason_at r
        ON r.metric = pc.metric AND r.channel_id = pc.channel_id AND r.rank = pc.rank
     GROUP BY pc.metric, pc.channel_id, pc.rank
  ),
  per_metric AS (
    SELECT pc.org_id, pc.metric,
           max(pc.rank) FILTER (WHERE pc.rank = 5) AS observed,
           min(pc.rank) AS lowest,
           sum(pc.value) AS value,
           bool_or(pc.provisional) AS provisional,
           count(*) FILTER (WHERE pc.rank = 5) AS n,
           count(*) AS m
      FROM per_channel pc
     GROUP BY pc.org_id, pc.metric
  ),
  metric_rank AS (
    SELECT pm.*, coalesce(pm.observed, pm.lowest) AS rank FROM per_metric pm
  ),
  -- The metric's reasons: those of the pool's cells in the metric's state.
  metric_reasons AS (
    SELECT mr.metric,
           coalesce(array_agg(q.reason ORDER BY q.canon NULLS LAST, q.pos, q.first_at, q.reason)
                      FILTER (WHERE q.reason IS NOT NULL), ARRAY[]::text[]) AS reasons
      FROM metric_rank mr
      LEFT JOIN (SELECT r.metric, r.rank, r.reason, min(r.canon) AS canon,
                        min(r.pos) AS pos, min(r.first_at) AS first_at
                   FROM reason_at r
                  GROUP BY r.metric, r.rank, r.reason) q
        ON q.metric = mr.metric AND q.rank = mr.rank
     GROUP BY mr.metric
  ),
  metric_excluded AS (
    SELECT cr.metric,
           jsonb_agg(jsonb_build_object(
             'channel_id', cr.channel_id,
             'state', (ARRAY['not_applicable', 'not_configured', 'pending',
                             'not_observed', 'observed'])[cr.rank],
             'reasons', to_jsonb(cr.reasons))
             ORDER BY cr.channel_id) AS excluded
      FROM channel_reasons cr
     WHERE cr.rank <> 5
     GROUP BY cr.metric
  )
  SELECT mr.org_id, mr.metric,
         (ARRAY['not_applicable', 'not_configured', 'pending', 'not_observed', 'observed'])[mr.rank],
         rs.reasons,
         CASE WHEN mr.rank = 5 THEN mr.value END,
         CASE WHEN mr.rank = 5 THEN mr.provisional ELSE false END,
         jsonb_build_object('n', mr.n, 'm', mr.m,
                            'excluded', coalesce(me.excluded, '[]'::jsonb))
    FROM metric_rank mr
    JOIN metric_reasons rs ON rs.metric = mr.metric
    LEFT JOIN metric_excluded me ON me.metric = mr.metric
   WHERE bob.bob_require_visible_org(p_org)
  UNION ALL
  -- R7: nothing selected. The rollup's own answer, one row per metric.
  SELECT DISTINCT n.org_id, n.metric, n.state, n.reasons, n.value, n.provisional, n.coverage
    FROM bob.bob_cell_rollup(p_org, p_channels, p_from, p_to) n
   WHERE cardinality(coalesce(p_channels, ARRAY[]::uuid[])) = 0
     AND bob.bob_require_visible_org(p_org);
END;

COMMENT ON FUNCTION bob.bob_cell_row_total(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Slice 3 spec §6 over actor types: the total of a matrix row, read from '
  'bob_cell_state. Per channel, the pool is the applicable actors not declared '
  'absent; if none, the absent ones (FR-11); if none, the not_applicable ones. '
  'Observed if any cell of the pool is, otherwise the first state in §2''s order; '
  'coverage "n of m channels". Refuses an organization the caller cannot see. '
  'Invoker, under RLS.';

-- Postgres hands EXECUTE on a new function to PUBLIC. Taken back, then given,
-- as bob_cell_rollup's.
REVOKE ALL ON FUNCTION bob.bob_cell_row_total(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.bob_cell_row_total(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO bob_app, authenticated;

COMMIT;
