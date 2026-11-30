-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4 · D55 · Migration 2 of 2 · the switch in the cell (D55-a)
--
-- Spec: docs/slice-4-sentiment.md §9, D55-a and test 22. bob_cell_state,
-- replaced with the same signature and the same columns (CREATE OR REPLACE,
-- never an edit of an applied migration), so what reads it (the rollup, the
-- per-actor cells, the markers, BObee's face, the thresholds, the sentiment
-- panel) keeps its dependency and reads the switch with no change of its own.
--
-- The one change, in §3 step 2: a metric that requires orga_conversation (the
-- ORGA cell, abstained, classifier_down, label_missing), on a channel that
-- declares it and whose switch is not on, is not_configured with the reason
-- sentiment_switch_off, after the capability reasons. The reason is written
-- here and nowhere else (a guard finds it in the catalog). A channel that does
-- not declare orga_conversation keeps capability_not_declared alone: the switch
-- of a source that cannot produce labels says nothing. The switch is read with
-- the channel's own organization, so a row naming another organization's
-- channel is ignored. MECA is not the switch's.
--
-- Not the switch: the auto-off (D55-b). Its turns are classifier_down, on a
-- cell that stays observed.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE OR REPLACE FUNCTION bob.bob_cell_state(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ
) RETURNS TABLE (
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
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  WITH
  org AS (
    SELECT o.id, o.telemetry_started_at
      FROM bob.organizations o
     WHERE o.id = p_org
  ),
  ch AS (
    SELECT c.id, c.org_id, c.lag_seconds, c.idle_bound_seconds,
           public.bob_source_key_unset(c.source_key) AS key_unset,
           -- D55-a: on only where a row of this channel's organization says so.
           EXISTS (SELECT 1 FROM bob.sentiment_switch sw
                    WHERE sw.org_id = c.org_id AND sw.channel_id = c.id
                      AND sw.switched_on) AS sentiment_on
      FROM bob.channels c
     WHERE c.org_id = p_org AND c.id = ANY (p_channels)
  ),
  -- The five-minute buckets that start inside [p_from, p_to).
  buckets AS (
    SELECT g AS bucket_start
      FROM generate_series(
             date_bin('5 minutes', p_from + interval '5 minutes' - interval '1 microsecond',
                      TIMESTAMPTZ '1970-01-01 00:00:00+00'),
             p_to - interval '1 microsecond',
             interval '5 minutes') g
  ),
  cat AS (
    SELECT k.*
      FROM bob.cell_catalog k
     WHERE k.source IN ('proj_metric_counts', 'proj_durations', 'proj_sentiment',
                        'proj_channel_health', 'none')
  ),
  -- What the feeder wrote, one line per (channel, metric, actor, bucket), from
  -- each source the catalog names. `traffic` is evidence of an interaction.
  facts AS (
    SELECT m.channel_id, m.metric_id AS metric, m.actor_type, m.bucket_start,
           m.event_count::numeric AS value, m.sealed,
           (m.event_count > 0 OR m.session_count > 0) AS traffic
      FROM bob.proj_metric_counts m
     WHERE m.org_id = p_org AND m.channel_id = ANY (p_channels)
       AND m.bucket_start >= p_from AND m.bucket_start < p_to
    UNION ALL
    SELECT d.channel_id, d.measure, d.actor_type, d.bucket_start,
           d.n::numeric, d.sealed, d.n > 0
      FROM bob.proj_durations d
     WHERE d.org_id = p_org AND d.channel_id = ANY (p_channels)
       AND d.bucket_start >= p_from AND d.bucket_start < p_to
    UNION ALL
    SELECT s.channel_id, s.source, NULL::text, s.bucket_start,
           s.reading_count::numeric, s.sealed,
           (s.reading_count > 0 OR s.closing_count > 0)
      FROM bob.proj_sentiment s
     WHERE s.org_id = p_org AND s.channel_id = ANY (p_channels)
       AND s.bucket_start >= p_from AND s.bucket_start < p_to
    UNION ALL
    -- Each health component is its own cell (§6.4); a NULL component was not
    -- measured.
    SELECT h.channel_id, v.metric, NULL::text, h.bucket_start,
           v.value::numeric, h.sealed, false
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
  fact AS (
    SELECT f.channel_id, f.metric, coalesce(f.actor_type, '') AS actor_key,
           f.bucket_start, sum(f.value) AS value, bool_and(f.sealed) AS sealed
      FROM facts f
     GROUP BY f.channel_id, f.metric, coalesce(f.actor_type, ''), f.bucket_start
  ),
  -- F-60: RUM signals are inputs, not readings. They show the channel had
  -- traffic, and nothing more: no rule turns them into a MECA state (U2, F-62),
  -- so they make no MECA cell and carry no figure of their own.
  traffic AS (
    SELECT f.channel_id, f.bucket_start
      FROM facts f
     WHERE f.traffic
    UNION
    SELECT r.channel_id, r.bucket_start
      FROM bob.proj_rum_signals r
     WHERE r.org_id = p_org AND r.channel_id = ANY (p_channels)
       AND r.bucket_start >= p_from AND r.bucket_start < p_to
       AND (r.session_count > 0 OR r.signal_count > 0)
  ),
  probe AS (
    SELECT h.channel_id, h.bucket_start
      FROM bob.proj_channel_health h
     WHERE h.org_id = p_org AND h.channel_id = ANY (p_channels)
       AND h.bucket_start >= p_from AND h.bucket_start < p_to
       AND h.observed
  ),
  -- R3: the tenant's watermark, for the cells that have no row.
  watermark AS (
    SELECT max(w.at) AS at
      FROM (SELECT max(x.source_watermark) AS at FROM bob.proj_metric_counts x  WHERE x.org_id = p_org
            UNION ALL
            SELECT max(x.source_watermark) FROM bob.proj_durations x      WHERE x.org_id = p_org
            UNION ALL
            SELECT max(x.source_watermark) FROM bob.proj_sentiment x      WHERE x.org_id = p_org
            UNION ALL
            SELECT max(x.source_watermark) FROM bob.proj_channel_health x WHERE x.org_id = p_org
            UNION ALL
            SELECT max(x.source_watermark) FROM bob.proj_rum_signals x    WHERE x.org_id = p_org) w
  ),
  -- The declarations of §3 steps 1 to 3 do not depend on the bucket: they are
  -- judged once per (channel, metric, actor_type), then crossed with buckets.
  -- MATERIALIZED: inlined, the planner evaluated the capability subquery once
  -- per cell, several times over (EXPLAIN on the fixture).
  declared AS MATERIALIZED (
    SELECT o.id AS org_id,
           c.id AS channel_id, c.lag_seconds,
           k.metric, t.actor_type,
           (t.actor_type IS NOT NULL
            AND NOT (t.actor_type = ANY (k.applicable_actor_types))) AS inapplicable,
           -- §3 step 2, in its order, every reason that applies
           array_remove(ARRAY[
             CASE WHEN o.telemetry_started_at IS NULL THEN 'telemetry_not_started' END,
             CASE WHEN c.key_unset THEN 'source_key_unset' END,
             CASE WHEN k.actor_grain AND NOT k.degenerate AND mix.present IS NULL
                  THEN 'mix_not_declared' END], NULL)
           || ARRAY(SELECT 'capability_not_declared:' || rc.cap
                      FROM unnest(k.required_capabilities) WITH ORDINALITY rc(cap, pos)
                     WHERE NOT EXISTS (
                             SELECT 1 FROM bob.channel_capabilities cc
                              WHERE cc.channel_id = c.id AND cc.capability = rc.cap)
                     ORDER BY rc.pos)
           -- D55-a: declared, and the switch is not on.
           || array_remove(ARRAY[
             CASE WHEN 'orga_conversation' = ANY (k.required_capabilities)
                   AND NOT c.sentiment_on
                   AND EXISTS (SELECT 1 FROM bob.channel_capabilities cc
                                WHERE cc.channel_id = c.id
                                  AND cc.capability = 'orga_conversation')
                  THEN 'sentiment_switch_off' END], NULL)
           || array_remove(ARRAY[
             CASE WHEN k.precondition = 'idle_bound' AND c.idle_bound_seconds IS NULL
                  THEN 'idle_bound_not_declared' END,
             -- D-29's knowledge notes ship empty in v1 and have no table yet:
             -- no ground truth exists for any channel.
             CASE WHEN k.precondition = 'ground_truth' THEN 'no_ground_truth' END,
             CASE WHEN k.undefined_by IS NOT NULL THEN 'no_definition:' || k.undefined_by END],
             NULL) AS missing,
           coalesce(k.actor_grain AND NOT k.degenerate AND mix.present = false, false)
             AS declared_absent
      FROM org o
      JOIN ch c ON c.org_id = o.id
     CROSS JOIN cat k
     CROSS JOIN LATERAL (
             SELECT u.actor_type FROM unnest(ARRAY['user', 'asa', 'human', 'arep']) u(actor_type)
              WHERE k.actor_grain
             UNION ALL
             SELECT NULL::text WHERE NOT k.actor_grain) t
      LEFT JOIN bob.channel_actor_mix mix
             ON mix.org_id = o.id AND mix.channel_id = c.id AND mix.actor_type = t.actor_type
  ),
  judged AS (
    SELECT x.*, b.bucket_start,
           f.value AS row_value,
           f.sealed AS row_sealed,
           (f.metric IS NOT NULL) AS has_row,
           (x.lag_seconds IS NOT NULL AND w.at IS NOT NULL
            AND b.bucket_start + interval '5 minutes' + x.lag_seconds * interval '1 second'
                <= w.at) AS sealed_now,
           (tr.channel_id IS NOT NULL) AS had_traffic,
           (pr.channel_id IS NOT NULL) AS had_probe
      FROM declared x
     CROSS JOIN buckets b
     CROSS JOIN watermark w
      LEFT JOIN fact f
             ON f.channel_id = x.channel_id AND f.metric = x.metric
            AND f.actor_key = coalesce(x.actor_type, '') AND f.bucket_start = b.bucket_start
      LEFT JOIN traffic tr ON tr.channel_id = x.channel_id AND tr.bucket_start = b.bucket_start
      LEFT JOIN probe pr   ON pr.channel_id = x.channel_id AND pr.bucket_start = b.bucket_start
  ),
  resolved AS (
    SELECT j.*,
           CASE
             WHEN j.inapplicable              THEN 'not_applicable'
             WHEN cardinality(j.missing) > 0  THEN 'not_configured'
             WHEN j.declared_absent           THEN 'absent'
             WHEN NOT j.has_row AND NOT j.sealed_now THEN 'pending'
             WHEN NOT j.has_row               THEN 'not_observed'
             ELSE 'row'
           END AS step
      FROM judged j
  )
  SELECT r.org_id, r.channel_id, r.metric, r.actor_type, r.bucket_start,
         CASE r.step WHEN 'absent' THEN 'observed' WHEN 'row' THEN 'observed'
                     ELSE r.step END AS state,
         CASE r.step
           WHEN 'not_applicable' THEN ARRAY[]::text[]
           WHEN 'not_configured' THEN r.missing
           WHEN 'absent'         THEN ARRAY['actor_not_present']
           WHEN 'pending'        THEN CASE WHEN r.lag_seconds IS NULL
                                           THEN ARRAY['lag_not_declared']
                                           ELSE ARRAY['not_sealed'] END
           WHEN 'not_observed'   THEN ARRAY['no_liveness']
           ELSE array_remove(ARRAY[
                  CASE WHEN r.row_value = 0 THEN 'none_observed' END,
                  CASE WHEN NOT r.row_sealed AND r.lag_seconds IS NULL THEN 'lag_not_declared'
                       WHEN NOT r.row_sealed THEN 'not_sealed' END], NULL)
         END AS reasons,
         CASE r.step WHEN 'absent' THEN 0::numeric WHEN 'row' THEN r.row_value END AS value,
         (r.step = 'row' AND NOT r.row_sealed) AS provisional,
         CASE WHEN r.step = 'row' THEN
                CASE WHEN r.had_probe AND NOT r.had_traffic THEN 'probe' ELSE 'traffic' END
         END AS liveness_source
    FROM resolved r;
END;

COMMENT ON FUNCTION bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Slice 3 spec §3 (F-31), F-60 corrected in Slice 4, D55-a. The one '
  'implementation of the cell: state, reasons, value, provisional, '
  'liveness_source for every (channel, metric, actor_type, bucket) inside the '
  'frame. Invoker, under RLS (R4). SQL-standard body, so pg_depend records what '
  'it reads (§7). MECA''s figure is its proj_sentiment readings; RUM rows are '
  'traffic, not readings. ORGA and its label failures are not_configured, '
  'sentiment_switch_off, unless bob.sentiment_switch says on.';

COMMIT;
