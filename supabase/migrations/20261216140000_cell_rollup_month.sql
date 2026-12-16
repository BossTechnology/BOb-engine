-- F-109: bob_cell_rollup over a month without building the month's cells.
--
-- After F-102 (20261216100000) the rollup was one pass over the cells, and the
-- cells were the cost: bob_cell_state builds one row per (channel, metric,
-- actor, five-minute bucket), every declared triple crossed with every bucket
-- of the frame, and joins each to the facts, the traffic and the probes. Over
-- 31 days that is 8 928 buckets per triple: 2.4 M cells on the local demo
-- world, ~1.6 M on the customer box (152 118 for 3 days). bob_cell_state
-- alone took 6.0 s locally for 31 days and the rollup 8.3 s; on the box the
-- dashboard's month view takes ~6 s against bob-web's 5 s cut.
--
-- The rollup never needed the cells one by one. It folds them by (channel,
-- metric, actor, state, reason list) into the first bucket, the sum and the
-- provisional flag of each fold. Those come from far less:
--
--   - §3 steps 1 to 3 (not applicable, not configured, declared absent) do
--     not depend on the bucket: bob_cell_state over the frame's first bucket
--     gives each triple's fold, reasons in order. §3 still lives in one place.
--   - A bucket with a row is observed, with the reasons of its row. The rows
--     the feeder wrote are grouped per bucket as bob_cell_state does, then by
--     hash on what decides those reasons (a zero, a row not yet sealed).
--   - A bucket without a row is not_observed while the watermark seals it
--     and pending after. Those cells only matter for a triple with no row in
--     the frame (a triple with a row is observed, and the rollup reads
--     nothing else of an observed triple), and for such a triple
--     bob_cell_state over the frame's first and last bucket gives every
--     state it reaches: sealed_now flips once over the frame.
--
-- So the rollup reads two buckets of bob_cell_state instead of the 8 928 of a
-- month, plus the rows. What it does on its own is the facts' read (the same
-- sources as bob_cell_state) and the reasons of an observed row. From folded
-- on, the body is F-102's, unchanged. The result is the same row for row:
-- tests/rollup-month.test.mjs compares it with the F-102 definition, which
-- folds the live bob_cell_state, over the Slice 3 world and over rows built
-- to reach every branch, so a later change to the cell that this does not
-- follow fails there.
--
-- Measured locally (contract-amendments.md, F-109): demo world over 35 days,
-- five channels, all selected, as bob_app, EXPLAIN ANALYZE of the body.
-- 31 days (2.41 M cells): F-102 8.2 / 8.0 s, this 1.42 / 1.15 s.
-- 7 days: 1.66 / 1.55 s to 0.35 / 0.32 s.
--
-- CREATE OR REPLACE with the same signature, return columns, SECURITY
-- INVOKER, search_path and BEGIN ATOMIC body, so the owner, the comment and
-- the grants of 20261121200100 hold (EXECUTE for bob_app and authenticated,
-- nobody else), as in F-76 and F-102.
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
  -- The frame's first and last five-minute bucket: bob_cell_state's buckets,
  -- those that start inside [p_from, p_to). NULL when there is none.
  frame AS (
    SELECT min(g) AS first_at, max(g) AS last_at
      FROM generate_series(
             date_bin('5 minutes', p_from + interval '5 minutes' - interval '1 microsecond',
                      TIMESTAMPTZ '1970-01-01 00:00:00+00'),
             p_to - interval '1 microsecond',
             interval '5 minutes') g
  ),
  -- The cells of the frame's first bucket and of its last, as bob_cell_state
  -- resolves them: §3 in one place. Steps 1 to 3 do not depend on the bucket,
  -- and sealed_now flips once over the frame, from true to false, so these two
  -- buckets say every state a triple without a row reaches.
  edge AS (
    SELECT s.*, (s.bucket_start = fr.first_at) AS is_first
      FROM frame fr
     CROSS JOIN LATERAL (
             SELECT fr.first_at AS at
             UNION
             SELECT fr.last_at) e
     CROSS JOIN LATERAL bob.bob_cell_state(p_org, p_channels, e.at,
                                           e.at + interval '5 minutes') s
     WHERE fr.first_at IS NOT NULL
  ),
  -- Not applicable, not configured, and declared absent (observed 0 with no
  -- row behind it, so no liveness_source): the same in every bucket, one fold
  -- per triple at the first bucket. The other triples reach §3 step 4.
  fixed AS (
    SELECT e.org_id, e.metric, e.actor_type, e.channel_id,
           CASE e.state WHEN 'not_applicable' THEN 1 WHEN 'not_configured' THEN 2
                        ELSE 5 END AS rank,
           e.reasons, e.bucket_start, e.value, e.provisional
      FROM edge e
     WHERE e.is_first
       AND (e.state IN ('not_applicable', 'not_configured')
            OR (e.state = 'observed' AND e.liveness_source IS NULL))
  ),
  live AS (
    SELECT e.org_id, e.metric, e.actor_type, coalesce(e.actor_type, '') AS actor_key,
           e.channel_id, c.lag_seconds
      FROM edge e
      JOIN bob.channels c ON c.id = e.channel_id
     WHERE e.is_first
       AND NOT (e.state IN ('not_applicable', 'not_configured')
                OR (e.state = 'observed' AND e.liveness_source IS NULL))
  ),
  -- What the feeder wrote in the frame, one line per (channel, metric, actor,
  -- bucket), from each source the catalog names: bob_cell_state's facts.
  facts AS (
    SELECT m.channel_id, m.metric_id AS metric, m.actor_type, m.bucket_start,
           m.event_count::numeric AS value, m.sealed
      FROM bob.proj_metric_counts m
     WHERE m.org_id = p_org AND m.channel_id = ANY (p_channels)
       AND m.bucket_start >= p_from AND m.bucket_start < p_to
    UNION ALL
    SELECT d.channel_id, d.measure, d.actor_type, d.bucket_start,
           d.n::numeric, d.sealed
      FROM bob.proj_durations d
     WHERE d.org_id = p_org AND d.channel_id = ANY (p_channels)
       AND d.bucket_start >= p_from AND d.bucket_start < p_to
    UNION ALL
    SELECT s.channel_id, s.source, NULL::text, s.bucket_start,
           s.reading_count::numeric, s.sealed
      FROM bob.proj_sentiment s
     WHERE s.org_id = p_org AND s.channel_id = ANY (p_channels)
       AND s.bucket_start >= p_from AND s.bucket_start < p_to
    UNION ALL
    SELECT h.channel_id, v.metric, NULL::text, h.bucket_start,
           v.value::numeric, h.sealed
      FROM bob.proj_channel_health h
     CROSS JOIN LATERAL (VALUES
             ('health_latency',     h.latency_n),
             ('health_errors',      h.error_n),
             ('health_uptime',      h.uptime_seconds),
             ('health_disconnects', h.disconnects::bigint)) v(metric, value)
     WHERE h.org_id = p_org AND h.channel_id = ANY (p_channels)
       AND h.bucket_start >= p_from AND h.bucket_start < p_to
       AND v.value IS NOT NULL
  ),
  -- A row counts where bob_cell_state joins it: on one of the frame's buckets
  -- (the projections hold buckets on the five-minute grid, their bucket_grain
  -- checks). Grouped per bucket, as bob_cell_state does, then by what decides
  -- the reasons of an observed cell (a zero, a row not yet sealed), by hash:
  -- the first bucket, the sum, the provisional flag.
  row_fold AS MATERIALIZED (
    SELECT f.channel_id, f.metric, f.actor_key, (f.value = 0) AS zero, f.sealed,
           min(f.bucket_start) AS first_at, sum(f.value) AS value
      FROM (SELECT f.channel_id, f.metric, coalesce(f.actor_type, '') AS actor_key,
                   f.bucket_start, sum(f.value) AS value, bool_and(f.sealed) AS sealed
              FROM facts f
              JOIN frame fr ON f.bucket_start >= fr.first_at AND f.bucket_start <= fr.last_at
             GROUP BY f.channel_id, f.metric, coalesce(f.actor_type, ''), f.bucket_start) f
     GROUP BY f.channel_id, f.metric, f.actor_key, (f.value = 0), f.sealed
  ),
  -- §3 step 4, a bucket with a row: observed, with bob_cell_state's reasons.
  observed AS (
    SELECT x.org_id, x.metric, x.actor_type, x.channel_id, 5 AS rank,
           array_remove(ARRAY[
             CASE WHEN r.zero THEN 'none_observed' END,
             CASE WHEN NOT r.sealed AND x.lag_seconds IS NULL THEN 'lag_not_declared'
                  WHEN NOT r.sealed THEN 'not_sealed' END], NULL) AS reasons,
           r.first_at AS bucket_start, r.value, NOT r.sealed AS provisional
      FROM live x
      JOIN row_fold r
        ON r.channel_id = x.channel_id AND r.metric = x.metric AND r.actor_key = x.actor_key
  ),
  -- §3 step 4, a bucket without a row: not_observed or pending. These cells
  -- only count for a triple with no row in the frame: a triple with a row is
  -- observed, and the rollup reads nothing else of an observed triple
  -- (per_channel and per_metric take rank 5 and join only that rank's
  -- reasons; value and provisional filter on it). For a triple with no row,
  -- its first and last bucket are cells without a row, and they carry every
  -- state it reaches: not_observed if the first is sealed, pending if the
  -- last is not. A pending fold is dated at the last bucket, not at the first
  -- unsealed one; only the order of a pending reason list could see that, and
  -- it cannot: a triple whose channel declares no lag is pending from the
  -- first bucket, so lag_not_declared comes first either way (first bucket,
  -- then name), and the list holds no other reason.
  unobserved AS (
    SELECT e.org_id, e.metric, e.actor_type, e.channel_id,
           CASE e.state WHEN 'pending' THEN 3 ELSE 4 END AS rank,
           e.reasons, e.bucket_start, e.value, e.provisional
      FROM edge e
      JOIN live x
        ON x.channel_id = e.channel_id AND x.metric = e.metric
       AND x.actor_key = coalesce(e.actor_type, '')
     WHERE e.state IN ('pending', 'not_observed')
       AND NOT EXISTS (SELECT 1 FROM row_fold r
                        WHERE r.channel_id = x.channel_id AND r.metric = x.metric
                          AND r.actor_key = x.actor_key)
  ),
  -- Not every cell, but every fold of them that the rollup reads.
  cell AS (
    SELECT * FROM fixed
    UNION ALL
    SELECT * FROM observed
    UNION ALL
    SELECT * FROM unobserved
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

