-- ════════════════════════════════════════════════════════════════════════════
-- BOb-50 ticket 0.2 · A threshold on a duration compares the mean (F-103)
--
-- Spec: docs/umbral-duracion.md. Contract change, recorded in
-- Documentation/contract-amendments.md, "F-103".
--
-- Before: bob_threshold_status compared bob_cell_state's value, which for a
-- cell read from proj_durations is n, the number of samples. A 30-second bound
-- on response_time fired on the 31st response, however fast.
--
-- After: for a cell whose catalog source is proj_durations, the value a
-- threshold compares, and that the evaluator writes to alert_log, is the mean
-- in seconds: sum_ms / n / 1000, read from the same proj_durations row the
-- cell was read from. With n = 0, or no row, there is no mean: the cell is
-- not_evaluated with the reason no_samples. Not zero, and it fires neither
-- bound.
--
-- What does not change: bob_cell_state, and so bob_cell_rollup, the row
-- total, the actor cells, the markers, the detail, BObee's read and the
-- anomaly baseline. Their value for a duration is still n (F-104, F-105).
--
-- The unit is explicit: bob.cell_catalog.threshold_unit says in which unit a
-- bound on each metric is written and compared. 'seconds' for every
-- proj_durations metric, discovered by source, not listed. NULL only where the
-- source is 'none' (nothing is ever compared).
--
-- Replaced whole; same signature and return type, so bob_evaluation_input,
-- which reads it, keeps its dependency, and the privileges are kept.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── The unit ────────────────────────────────────────────────────────────────
ALTER TABLE bob.cell_catalog ADD COLUMN threshold_unit TEXT
  CHECK (threshold_unit IN ('count', 'seconds'));

-- Durations, discovered by source. health_uptime is stored in seconds
-- (proj_channel_health.uptime_seconds). Every other figure the cell reads is
-- a count, health_latency included: its value is latency_n (F-104).
UPDATE bob.cell_catalog
   SET threshold_unit = CASE
         WHEN source = 'proj_durations' THEN 'seconds'
         WHEN metric = 'health_uptime'   THEN 'seconds'
         WHEN source = 'none'            THEN NULL
         ELSE 'count' END;

ALTER TABLE bob.cell_catalog
  ADD CONSTRAINT cell_catalog_threshold_unit_present
      CHECK ((source = 'none') = (threshold_unit IS NULL)),
  ADD CONSTRAINT cell_catalog_duration_in_seconds
      CHECK (source <> 'proj_durations' OR threshold_unit = 'seconds');

COMMENT ON COLUMN bob.cell_catalog.threshold_unit IS
  'BOb-50 0.2 (F-103). The unit in which a threshold bound on this metric is '
  'written and compared by bob_threshold_status: count or seconds. A duration '
  'compares the mean in seconds, not bob_cell_state''s value (n).';

-- ── The breach ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION bob.bob_threshold_status(
  p_org      uuid,
  p_channels uuid[],
  p_from     timestamptz,
  p_to       timestamptz
) RETURNS TABLE (
  org_id         uuid,
  threshold_id   uuid,
  subject_key    text,
  channel_id     uuid,
  metric         text,
  actor_type     text,
  bucket_start   timestamptz,
  status         text,
  side           text,
  bound          numeric,
  value          numeric,
  severity       text,
  proximity_pct  integer,
  sealed         boolean,
  in_peak_window boolean,
  reasons        text[]
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  WITH
  t AS (
    SELECT * FROM bob.threshold_configs x WHERE x.org_id = p_org
  ),
  -- The cell, with the figure a threshold compares. For a duration that is the
  -- mean in seconds from the same proj_durations row; without samples, none.
  c AS (
    SELECT s.channel_id, s.metric, s.actor_type, s.bucket_start, s.state, s.reasons,
           s.provisional,
           CASE WHEN k.source = 'proj_durations'
                THEN d.sum_ms::numeric / nullif(d.n, 0) / 1000
                ELSE s.value END AS value,
           (k.source = 'proj_durations' AND coalesce(d.n, 0) = 0) AS no_samples
      FROM bob.bob_cell_state(p_org, p_channels, p_from, p_to) s
      JOIN bob.cell_catalog k ON k.metric = s.metric
      LEFT JOIN bob.proj_durations d
        ON k.source = 'proj_durations'
       AND d.org_id = p_org AND d.channel_id = s.channel_id AND d.measure = s.metric
       AND d.actor_type = s.actor_type AND d.bucket_start = s.bucket_start
  ),
  j AS (
    SELECT t.id AS threshold_id, t.upper_bound, t.lower_bound, t.peak_mode, t.peak_windows,
           c.channel_id, c.metric, c.actor_type, c.bucket_start, c.state, c.reasons AS cell_reasons,
           c.value, c.provisional, c.no_samples,
           (c.state = 'observed' AND NOT c.provisional AND NOT c.no_samples) AS evaluable,
           NOT (c.state = 'pending' OR c.provisional) AS sealed,
           (t.peak_mode = 'manual' AND EXISTS (
              SELECT 1 FROM jsonb_array_elements(t.peak_windows) w
               WHERE CASE WHEN (w ->> 'start')::time <= (w ->> 'end')::time
                          THEN (c.bucket_start AT TIME ZONE 'UTC')::time >= (w ->> 'start')::time
                           AND (c.bucket_start AT TIME ZONE 'UTC')::time <  (w ->> 'end')::time
                          ELSE (c.bucket_start AT TIME ZONE 'UTC')::time >= (w ->> 'start')::time
                            OR (c.bucket_start AT TIME ZONE 'UTC')::time <  (w ->> 'end')::time
                     END)) AS in_peak
      FROM t
      JOIN c ON c.metric = t.metric_id
     WHERE CASE t.scope_kind
             WHEN 'entity' THEN t.scope_ref = c.channel_id::text
             WHEN 'actor'  THEN t.scope_ref = c.actor_type
             ELSE true
           END
  ),
  v AS (
    SELECT j.*,
           CASE WHEN NOT j.evaluable THEN NULL
                WHEN j.upper_bound IS NOT NULL AND j.value > j.upper_bound THEN 'upper'
                WHEN j.lower_bound IS NOT NULL AND j.value < j.lower_bound THEN 'lower'
           END AS breach_side,
           CASE WHEN NOT j.evaluable THEN NULL
                WHEN j.upper_bound IS NOT NULL AND j.value <= j.upper_bound
                     AND j.value >= j.upper_bound - 0.2 * abs(j.upper_bound) THEN 'upper'
                WHEN j.lower_bound IS NOT NULL AND j.value >= j.lower_bound
                     AND j.value <= j.lower_bound + 0.2 * abs(j.lower_bound) THEN 'lower'
           END AS near_side
      FROM j
  )
  SELECT p_org, v.threshold_id,
         v.threshold_id::text || ':' || v.channel_id::text || ':' || coalesce(v.actor_type, ''),
         v.channel_id, v.metric, v.actor_type, v.bucket_start,
         CASE WHEN NOT v.evaluable OR v.peak_mode = 'observed' THEN 'not_evaluated'
              WHEN v.breach_side IS NOT NULL THEN 'breach'
              WHEN v.near_side IS NOT NULL THEN 'near'
              ELSE 'ok' END,
         coalesce(v.breach_side, v.near_side),
         CASE coalesce(v.breach_side, v.near_side)
              WHEN 'upper' THEN v.upper_bound WHEN 'lower' THEN v.lower_bound END,
         v.value,
         CASE WHEN NOT v.evaluable OR v.peak_mode = 'observed' OR v.breach_side IS NULL THEN NULL
              WHEN abs(v.value - CASE v.breach_side WHEN 'upper' THEN v.upper_bound
                                                    ELSE v.lower_bound END)
                   > 0.2 * abs(CASE v.breach_side WHEN 'upper' THEN v.upper_bound
                                                  ELSE v.lower_bound END) THEN 'critical'
              ELSE 'warning' END,
         CASE WHEN NOT v.evaluable OR v.peak_mode = 'observed'
                   OR v.breach_side IS NOT NULL OR v.near_side IS NULL THEN NULL
              WHEN abs(v.value - CASE v.near_side WHEN 'upper' THEN v.upper_bound
                                                  ELSE v.lower_bound END)
                   <= 0.1 * abs(CASE v.near_side WHEN 'upper' THEN v.upper_bound
                                                 ELSE v.lower_bound END) THEN 10
              ELSE 20 END,
         v.sealed,
         coalesce(v.in_peak, false),
         CASE WHEN v.peak_mode = 'observed' THEN ARRAY['peak_observed_unsupported']
              WHEN v.evaluable AND v.in_peak THEN ARRAY['suppressed_peak_window']
              WHEN v.evaluable THEN ARRAY[]::text[]
              WHEN v.state = 'pending' OR v.provisional
                THEN array_remove(v.cell_reasons, 'none_observed')
              WHEN v.state = 'observed' AND v.no_samples THEN ARRAY['no_samples']
              ELSE ARRAY[v.state] || v.cell_reasons
         END
    FROM v;
END;

COMMENT ON FUNCTION bob.bob_threshold_status(uuid, uuid[], timestamptz, timestamptz) IS
  'Slice 5 spec §5; BOb-50 0.2 (F-103). The one implementation of "is it '
  'breaching": thresholds over bob_cell_state, never evaluation_state or '
  'response_rules. A duration compares its mean in seconds (sum_ms / n), in '
  'the unit cell_catalog.threshold_unit names; without samples, not_evaluated '
  'with no_samples. The evaluator reads it too.';

COMMIT;
