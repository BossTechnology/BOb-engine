-- F-102: bob_cell_rollup gathers its reasons in one pass, not one per group.
--
-- Measured on a customer box (main 2d96ecb, real data, a 3-day frame over all
-- of the organization's channels): bob_cell_state returned 152 118 rows in
-- 273 ms, bob_cell_rollup took 6 479 ms. bob-web reads it under a 5 s
-- statement_timeout, so the panel fell over.
--
-- The F-76 definition (20261211200000) built each reason list with a
-- correlated subquery that unnested the whole `cell` CTE again, once per
-- (metric, actor, channel) for the excluded channels and once per
-- (metric, actor) for the rollup: quadratic in the cells of the frame. The
-- n / m counts and coverage.excluded did the same over per_channel.
--
-- This reads the cells once, folded by (org, metric, actor, channel, rank,
-- reason list); unnests that once, aggregated by (metric, actor_key,
-- channel_id, rank, reason), and again by (metric, actor_key, rank, reason)
-- for the rollup; and builds the arrays with array_agg(... ORDER BY ...) and
-- plain joins. The result is the same row for row: the same reasons in the same
-- order (§3 step 2 canon NULLS LAST, then least position, then first bucket,
-- then name), the same counts, the same excluded list. Where the old
-- subquery found no reason it gave '{}', so the arrays are coalesced to '{}'.
--
-- CREATE OR REPLACE with the same signature, return columns, SECURITY
-- INVOKER, search_path and BEGIN ATOMIC body: bob-web already reads it.
-- CREATE OR REPLACE keeps the owner, the comment and the grants of
-- 20261121200100 (EXECUTE for bob_app and authenticated, nobody else), as
-- F-76 did; tests/rollup-single-pass.test.mjs checks they held.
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
  -- The one pass over the cells. Buckets of one channel and rank mostly
  -- repeat the same reason list, so they fold to one row per distinct list,
  -- with its first bucket and, for observed cells, the sum and the
  -- provisional flag. Everything below reads this, not the cells.
  folded AS (
    SELECT c.org_id, c.metric, c.actor_type, c.channel_id, c.rank, c.reasons,
           min(c.bucket_start) AS first_at,
           sum(c.value) AS value,
           bool_or(c.provisional) AS provisional
      FROM cell c
     GROUP BY c.org_id, c.metric, c.actor_type, c.channel_id, c.rank, c.reasons
  ),
  -- Each channel's own standing for the metric over the frame.
  per_channel AS (
    SELECT f.metric, coalesce(f.actor_type, '') AS actor_key, f.channel_id,
           CASE WHEN bool_or(f.rank = 5) THEN 5 ELSE min(f.rank) END AS rank
      FROM folded f
     GROUP BY f.metric, coalesce(f.actor_type, ''), f.channel_id
  ),
  -- The one unnest: each reason of each (metric, actor, channel, rank), with
  -- the least position it holds and the first bucket it shows up in.
  channel_reason AS (
    SELECT f.metric, coalesce(f.actor_type, '') AS actor_key, f.channel_id, f.rank,
           u.reason, min(u.pos) AS pos, min(f.first_at) AS first_at
      FROM folded f
     CROSS JOIN LATERAL unnest(f.reasons) WITH ORDINALITY u(reason, pos)
     GROUP BY f.metric, coalesce(f.actor_type, ''), f.channel_id, f.rank, u.reason
  ),
  -- The same, over channels: for the rollup's own reasons.
  metric_reason AS (
    SELECT cr.metric, cr.actor_key, cr.rank, cr.reason,
           min(cr.pos) AS pos, min(cr.first_at) AS first_at
      FROM channel_reason cr
     GROUP BY cr.metric, cr.actor_key, cr.rank, cr.reason
  ),
  channel_reasons AS (
    SELECT cr.metric, cr.actor_key, cr.channel_id, cr.rank,
           array_agg(cr.reason ORDER BY
                       array_position(ARRAY['telemetry_not_started', 'source_key_unset',
                                            'mix_not_declared', 'capability_not_declared',
                                            'idle_bound_not_declared', 'no_ground_truth',
                                            'no_definition'],
                                      split_part(cr.reason, ':', 1)) NULLS LAST,
                       cr.pos, cr.first_at, cr.reason) AS reasons
      FROM channel_reason cr
     GROUP BY cr.metric, cr.actor_key, cr.channel_id, cr.rank
  ),
  metric_reasons AS (
    SELECT mr.metric, mr.actor_key, mr.rank,
           array_agg(mr.reason ORDER BY
                       array_position(ARRAY['telemetry_not_started', 'source_key_unset',
                                            'mix_not_declared', 'capability_not_declared',
                                            'idle_bound_not_declared', 'no_ground_truth',
                                            'no_definition'],
                                      split_part(mr.reason, ':', 1)) NULLS LAST,
                       mr.pos, mr.first_at, mr.reason) AS reasons
      FROM metric_reason mr
     GROUP BY mr.metric, mr.actor_key, mr.rank
  ),
  per_channel_reasons AS (
    SELECT pc.metric, pc.actor_key, pc.channel_id, pc.rank,
           coalesce(cr.reasons, ARRAY[]::text[]) AS reasons
      FROM per_channel pc
      LEFT JOIN channel_reasons cr
        ON cr.metric = pc.metric AND cr.actor_key = pc.actor_key
       AND cr.channel_id = pc.channel_id AND cr.rank = pc.rank
  ),
  -- n, m and the excluded channels of each (metric, actor).
  per_metric_coverage AS (
    SELECT pr.metric, pr.actor_key,
           count(*) FILTER (WHERE pr.rank = 5) AS n,
           count(*) AS m,
           jsonb_agg(jsonb_build_object(
                       'channel_id', pr.channel_id,
                       'state', (ARRAY['not_applicable', 'not_configured', 'pending',
                                       'not_observed', 'observed'])[pr.rank],
                       'reasons', to_jsonb(pr.reasons))
                     ORDER BY pr.channel_id) FILTER (WHERE pr.rank <> 5) AS excluded
      FROM per_channel_reasons pr
     GROUP BY pr.metric, pr.actor_key
  ),
  per_metric AS (
    SELECT f.org_id, f.metric, f.actor_type,
           CASE WHEN bool_or(f.rank = 5) THEN 5 ELSE min(f.rank) END AS rank,
           sum(f.value) FILTER (WHERE f.rank = 5) AS value,
           coalesce(bool_or(f.provisional) FILTER (WHERE f.rank = 5), false) AS provisional
      FROM folded f
     GROUP BY f.org_id, f.metric, f.actor_type
  ),
  rolled AS (
    SELECT pm.org_id, pm.metric, pm.actor_type,
           (ARRAY['not_applicable', 'not_configured', 'pending', 'not_observed', 'observed'])[pm.rank] AS state,
           coalesce(mr.reasons, ARRAY[]::text[]) AS reasons,
           pm.value, pm.provisional,
           jsonb_build_object(
             'n', coalesce(cv.n, 0),
             'm', coalesce(cv.m, 0),
             'excluded', coalesce(cv.excluded, '[]'::jsonb)) AS coverage
      FROM per_metric pm
      LEFT JOIN metric_reasons mr
        ON mr.metric = pm.metric AND mr.actor_key = coalesce(pm.actor_type, '')
       AND mr.rank = pm.rank
      LEFT JOIN per_metric_coverage cv
        ON cv.metric = pm.metric AND cv.actor_key = coalesce(pm.actor_type, '')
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

