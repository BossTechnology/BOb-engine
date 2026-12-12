-- F-76: bob_cell_rollup orders its reasons by §3 step 2, not by position.
--
-- The rollup gathered the reasons of a (metric, actor_type) over channels and
-- buckets by the least position they hold in any cell, then first bucket, then
-- name. When two channels list the same reasons in different positions, that
-- can put a reason the customer cannot fix (no_ground_truth, no_definition:*)
-- before one they can (source_key_unset). bob_cell_row_total fixed it with the
-- order of §3 step 2 (the order of who can fix it, §2); this does the same in
-- the rollup, for the rollup's reasons and for each excluded channel's.
--
-- CREATE OR REPLACE with the same signature, return columns, body shape and
-- grants: bob-web already reads it. Only the ORDER BY of the two reason lists
-- changes. The prefix before ':' is the reason (capability_not_declared:<c>).
-- Reasons outside the §3 step 2 list (not_sealed, none_observed,
-- lag_not_declared) come after it, by position, first bucket and name, as in
-- the row total.
CREATE OR REPLACE FUNCTION bob.bob_cell_rollup(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ
) RETURNS TABLE (
  org_id      UUID,
  metric      TEXT,
  actor_type  TEXT,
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
  -- Each channel's own standing for the metric over the frame.
  per_channel AS (
    SELECT c.metric, coalesce(c.actor_type, '') AS actor_key, c.channel_id,
           CASE WHEN bool_or(c.state = 'observed') THEN 5 ELSE min(c.rank) END AS rank
      FROM cell c
     GROUP BY c.metric, coalesce(c.actor_type, ''), c.channel_id
  ),
  per_channel_reasons AS (
    SELECT pc.metric, pc.actor_key, pc.channel_id, pc.rank,
           ARRAY(SELECT q.reason
                   FROM (SELECT u.reason, min(c.bucket_start) AS first_at, min(u.pos) AS pos,
                                array_position(ARRAY['telemetry_not_started', 'source_key_unset',
                                                     'mix_not_declared', 'capability_not_declared',
                                                     'idle_bound_not_declared', 'no_ground_truth',
                                                     'no_definition'],
                                               split_part(u.reason, ':', 1)) AS canon
                           FROM cell c
                          CROSS JOIN LATERAL unnest(c.reasons) WITH ORDINALITY u(reason, pos)
                          WHERE c.metric = pc.metric AND coalesce(c.actor_type, '') = pc.actor_key
                            AND c.channel_id = pc.channel_id AND c.rank = pc.rank
                          GROUP BY u.reason) q
                  ORDER BY q.canon NULLS LAST, q.pos, q.first_at, q.reason) AS reasons
      FROM per_channel pc
  ),
  per_metric AS (
    SELECT c.org_id, c.metric, c.actor_type,
           CASE WHEN bool_or(c.state = 'observed') THEN 5 ELSE min(c.rank) END AS rank,
           sum(c.value) FILTER (WHERE c.state = 'observed') AS value,
           coalesce(bool_or(c.provisional) FILTER (WHERE c.state = 'observed'), false) AS provisional
      FROM cell c
     GROUP BY c.org_id, c.metric, c.actor_type
  ),
  rolled AS (
    SELECT pm.org_id, pm.metric, pm.actor_type,
           (ARRAY['not_applicable', 'not_configured', 'pending', 'not_observed', 'observed'])[pm.rank] AS state,
           ARRAY(SELECT q.reason
                   FROM (SELECT u.reason, min(u.pos) AS pos, min(c.bucket_start) AS first_at,
                                array_position(ARRAY['telemetry_not_started', 'source_key_unset',
                                                     'mix_not_declared', 'capability_not_declared',
                                                     'idle_bound_not_declared', 'no_ground_truth',
                                                     'no_definition'],
                                               split_part(u.reason, ':', 1)) AS canon
                           FROM cell c
                          CROSS JOIN LATERAL unnest(c.reasons) WITH ORDINALITY u(reason, pos)
                          WHERE c.metric = pm.metric
                            AND coalesce(c.actor_type, '') = coalesce(pm.actor_type, '')
                            AND c.rank = pm.rank
                          GROUP BY u.reason) q
                  ORDER BY q.canon NULLS LAST, q.pos, q.first_at, q.reason) AS reasons,
           pm.value, pm.provisional,
           jsonb_build_object(
             'n', (SELECT count(*) FROM per_channel pc
                    WHERE pc.metric = pm.metric AND pc.actor_key = coalesce(pm.actor_type, '')
                      AND pc.rank = 5),
             'm', (SELECT count(*) FROM per_channel pc
                    WHERE pc.metric = pm.metric AND pc.actor_key = coalesce(pm.actor_type, '')),
             'excluded', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'channel_id', pr.channel_id,
                        'state', (ARRAY['not_applicable', 'not_configured', 'pending',
                                        'not_observed', 'observed'])[pr.rank],
                        'reasons', to_jsonb(pr.reasons))
                        ORDER BY pr.channel_id)
                 FROM per_channel_reasons pr
                WHERE pr.metric = pm.metric AND pr.actor_key = coalesce(pm.actor_type, '')
                  AND pr.rank <> 5), '[]'::jsonb)) AS coverage
      FROM per_metric pm
  ),
  -- R7: nothing selected. One row per catalog cell, nothing to evaluate.
  nothing AS (
    SELECT p_org AS org_id, k.metric, t.actor_type
      FROM bob.cell_catalog k
     CROSS JOIN LATERAL (
             SELECT u.actor_type FROM unnest(ARRAY['user', 'asa', 'human', 'arep']) u(actor_type)
              WHERE k.actor_grain
             UNION ALL
             SELECT NULL::text WHERE NOT k.actor_grain) t
     WHERE k.source IN ('proj_metric_counts', 'proj_durations', 'proj_sentiment',
                        'proj_channel_health', 'none')
       AND cardinality(coalesce(p_channels, ARRAY[]::uuid[])) = 0
  )
  SELECT r.org_id, r.metric, r.actor_type, r.state, r.reasons, r.value,
         r.provisional, r.coverage
    FROM rolled r
  UNION ALL
  SELECT n.org_id, n.metric, n.actor_type, 'not_applicable',
         ARRAY['no_channels_selected'], NULL::numeric, false,
         jsonb_build_object('n', 0, 'm', 0, 'excluded', '[]'::jsonb)
    FROM nothing n;
END;
