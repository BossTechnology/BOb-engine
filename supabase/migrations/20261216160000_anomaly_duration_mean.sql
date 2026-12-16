-- ════════════════════════════════════════════════════════════════════════════
-- BOb-50 · M4 · An anomaly on a duration judges the mean (F-111, closes F-105)
--
-- Decision (Henry, 16 Dec): anomalies on duration metrics use the average,
-- consistent with F-103 (20261216110000), where a threshold on a duration
-- compares the mean in seconds.
--
-- Before: bob_anomaly_status judged bob_cell_state's value, which for a cell
-- read from proj_durations is n, the number of samples. A rule on
-- response_time flagged a burst of fast answers and missed one slow bucket.
--
-- After: for a cell whose catalog source is proj_durations, the value judged,
-- the baseline it is judged against, and the value the evaluator writes to
-- alert_log are the mean in seconds of each bucket: sum_ms / n / 1000, from
-- the same proj_durations row the cell was read from. With n = 0, or no row,
-- there is no mean: that cell is not judged (not_evaluated, reason
-- no_samples) and is kept out of every baseline. Not zero. min_abs_delta of a
-- rule on a duration is read in seconds (cell_catalog.threshold_unit).
--
-- What does not change: count metrics, bob_cell_state and everything else that
-- reads it; the statistic (median, MAD, robust_z); the evaluator, which reads
-- this function. A declared zero (actor_not_present) keeps its reason.
--
-- Replaced whole: same signature and return type, so
-- bob_anomaly_evaluation_input keeps its dependency, and the privileges are
-- kept by CREATE OR REPLACE.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION bob.bob_anomaly_status(
  p_org      uuid,
  p_channels uuid[],
  p_from     timestamptz,
  p_to       timestamptz
) RETURNS TABLE (
  org_id          uuid,
  anomaly_rule_id uuid,
  rule_name       text,
  subject_key     text,
  channel_id      uuid,
  metric          text,
  actor_type      text,
  bucket_start    timestamptz,
  status          text,
  side            text,
  value           numeric,
  baseline_median numeric,
  baseline_mad    numeric,
  baseline_n      integer,
  score           numeric,
  severity        text,
  sealed          boolean,
  reasons         text[]
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, pg_temp
BEGIN ATOMIC
  WITH
  r AS (
    SELECT * FROM bob.anomaly_rules a WHERE a.org_id = p_org AND a.enabled
  ),
  -- The cells, with the figure a rule judges. For a duration that is the
  -- mean in seconds from the same proj_durations row (F-111, as F-103 for a
  -- threshold); without samples there is no mean (no_samples).
  c AS (
    SELECT s.channel_id, s.metric, s.actor_type, s.bucket_start, s.state, s.reasons,
           s.provisional,
           CASE WHEN k.source = 'proj_durations'
                THEN d.sum_ms::numeric / nullif(d.n, 0) / 1000
                ELSE s.value END AS value,
           (k.source = 'proj_durations' AND coalesce(d.n, 0) = 0) AS no_samples
      FROM bob.bob_cell_state(
             p_org,
             ARRAY(SELECT ch.id FROM bob.channels ch
                    WHERE ch.org_id = p_org AND ch.id = ANY (p_channels)
                      AND EXISTS (SELECT 1 FROM r
                                   WHERE r.scope_kind <> 'entity' OR r.scope_ref = ch.id::text)),
             p_from - coalesce((SELECT max(r.baseline_days) FROM r), 0) * interval '1 day',
             p_to) s
      JOIN bob.cell_catalog k ON k.metric = s.metric
      LEFT JOIN bob.proj_durations d
        ON k.source = 'proj_durations'
       AND d.org_id = p_org AND d.channel_id = s.channel_id AND d.measure = s.metric
       AND d.actor_type = s.actor_type AND d.bucket_start = s.bucket_start
  ),
  -- The cells a baseline may hold.
  q AS (
    SELECT c.channel_id, c.metric, c.actor_type, c.bucket_start, c.value
      FROM c
     WHERE c.state = 'observed' AND NOT c.provisional AND NOT c.no_samples
       AND NOT c.reasons @> ARRAY['actor_not_present']
  ),
  -- The cells judged: inside the frame, under an enabled rule's scope.
  j AS (
    SELECT r.id AS rule_id, r.name AS rule_name, r.seasonality, r.baseline_days,
           r.min_baseline_n, r.deviation, r.critical_deviation, r.direction, r.min_abs_delta,
           c.channel_id, c.metric, c.actor_type, c.bucket_start, c.state,
           c.reasons AS cell_reasons, c.value, c.provisional, c.no_samples,
           (c.state = 'observed' AND NOT c.provisional AND NOT c.no_samples
            AND NOT c.reasons @> ARRAY['actor_not_present']) AS judgeable,
           NOT (c.state = 'pending' OR c.provisional) AS sealed
      FROM r
      JOIN c ON c.metric = r.metric_id AND c.bucket_start >= p_from
     WHERE CASE r.scope_kind
             WHEN 'entity' THEN r.scope_ref = c.channel_id::text
             WHEN 'actor'  THEN r.scope_ref = c.actor_type
             ELSE true
           END
  ),
  -- Each judged cell's baseline, from the one read above.
  jb AS (
    SELECT j.rule_id, j.channel_id, j.actor_type, j.bucket_start, q.value AS bv
      FROM j
      JOIN q ON q.channel_id = j.channel_id AND q.metric = j.metric
            AND q.actor_type IS NOT DISTINCT FROM j.actor_type
            AND q.bucket_start <  j.bucket_start
            AND q.bucket_start >= j.bucket_start - j.baseline_days * interval '1 day'
            AND (j.seasonality = 'none'
                 OR extract(hour FROM q.bucket_start AT TIME ZONE 'UTC')
                    = extract(hour FROM j.bucket_start AT TIME ZONE 'UTC'))
     WHERE j.judgeable
  ),
  m AS (
    SELECT jb.rule_id, jb.channel_id, jb.actor_type, jb.bucket_start,
           count(*)::integer AS n,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY jb.bv))::numeric AS med
      FROM jb
     GROUP BY jb.rule_id, jb.channel_id, jb.actor_type, jb.bucket_start
  ),
  d AS (
    SELECT m.rule_id, m.channel_id, m.actor_type, m.bucket_start, m.n, m.med,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY abs(jb.bv - m.med)))::numeric AS mad
      FROM m
      JOIN jb ON jb.rule_id = m.rule_id AND jb.channel_id = m.channel_id
             AND jb.actor_type IS NOT DISTINCT FROM m.actor_type AND jb.bucket_start = m.bucket_start
     GROUP BY m.rule_id, m.channel_id, m.actor_type, m.bucket_start, m.n, m.med
  ),
  s AS (
    SELECT j.*, coalesce(d.n, 0) AS n, d.med, d.mad,
           j.value - d.med AS delta,
           CASE WHEN d.mad > 0 THEN (j.value - d.med) / (1.4826 * d.mad) END AS z,
           CASE
             WHEN NOT j.judgeable THEN NULL
             WHEN coalesce(d.n, 0) < j.min_baseline_n THEN 'baseline_insufficient'
             WHEN d.mad = 0 AND j.min_abs_delta IS NULL THEN 'baseline_flat'
           END AS refusal
      FROM j
      LEFT JOIN d ON d.rule_id = j.rule_id AND d.channel_id = j.channel_id
                 AND d.actor_type IS NOT DISTINCT FROM j.actor_type AND d.bucket_start = j.bucket_start
  ),
  v AS (
    SELECT s.*,
           (s.judgeable AND s.refusal IS NULL AND s.delta <> 0
            AND (s.direction = 'both' OR (s.direction = 'up' AND s.delta > 0)
                 OR (s.direction = 'down' AND s.delta < 0))
            AND (s.z IS NULL OR abs(s.z) >= s.deviation)
            AND (s.min_abs_delta IS NULL OR abs(s.delta) >= s.min_abs_delta)) AS anomalous
      FROM s
  )
  SELECT p_org, v.rule_id, v.rule_name,
         'anomaly:' || v.rule_id::text || ':' || v.channel_id::text || ':' || coalesce(v.actor_type, ''),
         v.channel_id, v.metric, v.actor_type, v.bucket_start,
         CASE WHEN NOT v.judgeable OR v.refusal IS NOT NULL THEN 'not_evaluated'
              WHEN v.anomalous THEN 'anomaly'
              ELSE 'ok' END,
         CASE WHEN v.judgeable AND v.refusal IS NULL AND v.delta > 0 THEN 'up'
              WHEN v.judgeable AND v.refusal IS NULL AND v.delta < 0 THEN 'down' END,
         v.value,
         v.med, v.mad, v.n,
         CASE WHEN v.judgeable AND v.refusal IS NULL THEN v.z END,
         CASE WHEN NOT v.anomalous THEN NULL
              WHEN v.critical_deviation IS NOT NULL AND v.z IS NOT NULL
                   AND abs(v.z) >= v.critical_deviation THEN 'critical'
              ELSE 'warning' END,
         v.sealed,
         CASE WHEN v.judgeable AND v.refusal IS NOT NULL THEN ARRAY[v.refusal]
              WHEN v.judgeable THEN ARRAY[]::text[]
              WHEN v.state = 'pending' OR v.provisional
                THEN array_remove(v.cell_reasons, 'none_observed')
              WHEN v.state = 'observed' AND v.no_samples
                   AND NOT v.cell_reasons @> ARRAY['actor_not_present'] THEN ARRAY['no_samples']
              WHEN v.state = 'observed' THEN v.cell_reasons
              ELSE ARRAY[v.state] || v.cell_reasons
         END
    FROM v;
END;

COMMENT ON FUNCTION bob.bob_anomaly_status(uuid, uuid[], timestamptz, timestamptz) IS
  'Slice 8 spec §4.2; BOb-50 M4 (F-111). The one implementation of "is it '
  'anomalous": enabled anomaly rules over bob_cell_state, never evaluation state '
  'or responses. The baseline is sealed, observed cells only (§3.1). A duration '
  'is judged on its mean in seconds (sum_ms / n), its baseline too; without '
  'samples, not_evaluated with no_samples. The evaluator reads it too.';

COMMIT;
