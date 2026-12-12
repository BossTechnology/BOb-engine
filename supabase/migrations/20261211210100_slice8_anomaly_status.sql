-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 8 phase 1 · Migration 2 of 6 · The anomaly, one implementation
--
-- Spec: docs/slice-8-anomalies-autobotz.md §3 (A2, A3, A4), §4.1, §4.2.
--
-- bob_anomaly_status(org, channels[], from, to): one row per subject (rule,
-- channel, actor_type) and bucket inside the frame, read from rules and cells
-- only, never from evaluation state or responses (Slice 5 S11). The screen
-- and the evaluator share it. A guard reads pg_depend to hold it to that.
--
-- THE BASELINE of a subject at bucket b: the values of bob_cell_state for the
-- same (channel, metric, actor_type), sealed and observed, not a declared
-- zero (actor_not_present), in [b - baseline_days, b), filtered by the
-- rule's seasonality. An absent cell is not a zero and is not counted; an
-- observed zero is. The judged cell is never in its own baseline.
--
-- THE STATISTIC (robust_z): median and MAD; score = (value - median) /
-- (1.4826 * MAD). Anomalous when |score| >= deviation on the side the rule's
-- direction allows, and |value - median| >= min_abs_delta when that is set.
-- With MAD = 0 the rule needs min_abs_delta, which is then the whole test
-- (score NULL, severity warning); without it, baseline_flat.
--
-- WHAT IS JUDGED: only a sealed, observed cell. Every other cell is
-- not_evaluated with Slice 5 §4's reasons, as bob_threshold_status gives them.
-- A declared zero (actor_not_present) is observed, but it is not an
-- observation either: it is not judged, with that reason.
--
-- ONE READ of bob_cell_state per call, over the frame widened by the longest
-- enabled window, and only for the channels an enabled rule reaches. The
-- baseline of every bucket is taken from that one read, by a join.
--
-- SQL-standard body, invoker, under RLS, in `bob` (Slice 3 §7, F-47, F-51).
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_anomaly_status(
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
  c AS (
    SELECT * FROM bob.bob_cell_state(
      p_org,
      ARRAY(SELECT ch.id FROM bob.channels ch
             WHERE ch.org_id = p_org AND ch.id = ANY (p_channels)
               AND EXISTS (SELECT 1 FROM r
                            WHERE r.scope_kind <> 'entity' OR r.scope_ref = ch.id::text)),
      p_from - coalesce((SELECT max(r.baseline_days) FROM r), 0) * interval '1 day',
      p_to)
  ),
  -- The cells a baseline may hold.
  q AS (
    SELECT c.channel_id, c.metric, c.actor_type, c.bucket_start, c.value
      FROM c
     WHERE c.state = 'observed' AND NOT c.provisional
       AND NOT c.reasons @> ARRAY['actor_not_present']
  ),
  -- The cells judged: inside the frame, under an enabled rule's scope.
  j AS (
    SELECT r.id AS rule_id, r.name AS rule_name, r.seasonality, r.baseline_days,
           r.min_baseline_n, r.deviation, r.critical_deviation, r.direction, r.min_abs_delta,
           c.channel_id, c.metric, c.actor_type, c.bucket_start, c.state,
           c.reasons AS cell_reasons, c.value, c.provisional,
           (c.state = 'observed' AND NOT c.provisional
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
              WHEN v.state = 'observed' THEN v.cell_reasons
              ELSE ARRAY[v.state] || v.cell_reasons
         END
    FROM v;
END;

COMMENT ON FUNCTION bob.bob_anomaly_status(uuid, uuid[], timestamptz, timestamptz) IS
  'Slice 8 spec §4.2. The one implementation of "is it anomalous": enabled anomaly '
  'rules over bob_cell_state, never evaluation state or responses, so a rule with no '
  'response still shows. The baseline is sealed, observed cells only (§3.1). The '
  'evaluator reads it too.';

REVOKE ALL ON FUNCTION bob.bob_anomaly_status(uuid, uuid[], timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;
GRANT EXECUTE ON FUNCTION bob.bob_anomaly_status(uuid, uuid[], timestamptz, timestamptz)
  TO bob_app, authenticated;

COMMIT;
