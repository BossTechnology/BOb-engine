-- ════════════════════════════════════════════════════════════════════════════
-- BOb-50 ticket 3.5 · Peak hours with days of the week and a time zone
-- Migration 2 of 2 · the breach reads the window in local time (F-106)
--
-- Spec: docs/hora-pico.md. bob_threshold_status replaced whole, from
-- 20261216110000 (0.2); only in_peak changes. A bucket is inside a manual
-- window when its start, read in threshold_configs.peak_timezone, falls in
-- [start, end) on one of the window's days (every day without days). A
-- window that crosses midnight belongs to the day it starts: 22:00-02:00 on
-- Friday covers Friday 22:00 to Saturday 02:00. Local time follows the zone's
-- daylight-saving rules, bucket by bucket.
--
-- With no days and 'UTC', the old windows, this is the expression it
-- replaces. 'observed' is still refused (peak_observed_unsupported).
--
-- Same signature and return type: bob_evaluation_input keeps its dependency
-- and the privileges are kept.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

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
           t.peak_timezone,
           c.channel_id, c.metric, c.actor_type, c.bucket_start, c.state, c.reasons AS cell_reasons,
           c.value, c.provisional, c.no_samples,
           (c.state = 'observed' AND NOT c.provisional AND NOT c.no_samples) AS evaluable,
           NOT (c.state = 'pending' OR c.provisional) AS sealed,
           -- The bucket's start read in the threshold's time zone: its local
           -- time and ISO weekday. A window that crosses midnight belongs to
           -- the day it starts, so its tail is checked against the day before.
           (t.peak_mode = 'manual' AND EXISTS (
              SELECT 1
                FROM jsonb_array_elements(t.peak_windows) w,
                     LATERAL (SELECT (c.bucket_start AT TIME ZONE t.peak_timezone) AS lt) l,
                     LATERAL (SELECT l.lt::time AS tod,
                                     extract(isodow FROM l.lt)::int AS dow,
                                     extract(isodow FROM l.lt - interval '1 day')::int AS prev) x
               WHERE CASE WHEN (w ->> 'start')::time <= (w ->> 'end')::time
                          THEN x.tod >= (w ->> 'start')::time
                           AND x.tod <  (w ->> 'end')::time
                           AND (NOT (w ? 'days') OR (w -> 'days') @> to_jsonb(x.dow))
                          ELSE (x.tod >= (w ->> 'start')::time
                                AND (NOT (w ? 'days') OR (w -> 'days') @> to_jsonb(x.dow)))
                            OR (x.tod <  (w ->> 'end')::time
                                AND (NOT (w ? 'days') OR (w -> 'days') @> to_jsonb(x.prev)))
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
  'Slice 5 spec §5; BOb-50 0.2 (F-103) and 3.5 (F-106). The one implementation '
  'of "is it breaching": thresholds over bob_cell_state, never evaluation_state '
  'or response_rules. A duration compares its mean in seconds; without samples, '
  'no_samples. Manual peak windows are read in peak_timezone, on their days. '
  'The evaluator reads it too.';

COMMIT;
