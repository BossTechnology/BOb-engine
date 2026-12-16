-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · M1 · the sentiment panel without the frame squared (F-108)
--
-- bob_sentiment_rollup read 58 ms over 9 h, 4.7 s over 7 days and 36 s over 17
-- days on a local copy of a box; bob-web reads it under a 5 s statement_timeout.
-- Measured here (contract-amendments.md, F-108), two causes, both in what the
-- rollup reads, bob_sentiment_panel:
--
--   1. The blend joined `checked` to itself on (channel, bucket). The planner
--      cannot see into bob_cell_state, guesses ten rows, and picks a nested
--      loop: 18.6 M comparisons over 3 days, quadratic in the frame, and run
--      even when the organization has no weight (the weight was checked after
--      the join).
--   2. The panel needs two metrics, ORGA and MECA, and read bob_cell_state for
--      all of them, then dropped 96 % of the cells (233 280 to 8 640 at 3
--      days; 12.9 s for every cell over 31 days).
--
-- The change, with the same contract:
--
--   bob_cell_state(org, channels[], from, to, metrics[])
--     The body of bob_cell_state (20261130100100, D55-a), verbatim, with two
--     filters: the catalog rows and the facts that become cells are those of
--     `metrics`; NULL is every metric. Every fact still counts as traffic, so
--     a cell's liveness does not depend on which metrics were asked for. Same
--     name: there is still one implementation of the cell.
--   bob_cell_state(org, channels[], from, to)
--     The same signature and columns, now the five-argument one with NULL.
--     Every reader (rollup, row total, per-actor cells, thresholds, anomalies,
--     BObee's view) gets what it got.
--   bob_sentiment_panel
--     Asks for ORGA and MECA only, and builds the blend in one GROUP BY over
--     (channel, bucket) with FILTER, keeping the inner join's rule in a HAVING.
--     The rest of its body is the 20261128110200 body.
--   bob_sentiment_rollup is unchanged: it was slow because the panel was.
--
-- Equivalence: tests/sentiment-panel-single-pass.test.mjs builds the previous
-- definitions from their own files under other names and compares them with
-- these, row for row, with EXCEPT ALL both ways.
--
-- Privileges: CREATE OR REPLACE keeps those of the two replaced functions. The
-- new five-argument function is granted as bob_cell_state: bob_app and
-- authenticated, nobody else.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_cell_state(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ,
  p_metrics  TEXT[]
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
       -- M1: only the metrics asked for; NULL is every metric.
       AND (p_metrics IS NULL OR k.metric = ANY (p_metrics))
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
     -- M1: a fact of a metric not asked for is still traffic (below), never a cell.
     WHERE p_metrics IS NULL OR f.metric = ANY (p_metrics)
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
  SELECT k.org_id, k.channel_id, k.metric, k.actor_type, k.bucket_start,
         k.state, k.reasons, k.value, k.provisional, k.liveness_source
    FROM bob.bob_cell_state(p_org, p_channels, p_from, p_to, NULL) k;
END;

CREATE OR REPLACE FUNCTION bob.bob_sentiment_panel(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ
) RETURNS TABLE (
  org_id           UUID,
  channel_id       UUID,
  source           TEXT,
  bucket_start     TIMESTAMPTZ,
  state            TEXT,
  reasons          TEXT[],
  provisional      BOOLEAN,
  s0_count         BIGINT,
  s1_count         BIGINT,
  s2_count         BIGINT,
  s3_count         BIGINT,
  s4_count         BIGINT,
  labelled         BIGINT,
  s0_share         NUMERIC,
  s1_share         NUMERIC,
  s2_share         NUMERIC,
  s3_share         NUMERIC,
  s4_share         NUMERIC,
  closing_s0_count BIGINT,
  closing_s1_count BIGINT,
  closing_s2_count BIGINT,
  closing_s3_count BIGINT,
  closing_s4_count BIGINT,
  abstained        BIGINT,
  classifier_down  BIGINT,
  label_missing    BIGINT,
  customer_turns   BIGINT
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  WITH
  cfg AS (
    SELECT sc.mechanical_weight AS w
      FROM bob.sentiment_config sc
     WHERE sc.org_id = p_org
  ),
  cell AS (
    SELECT k.*
      FROM bob.bob_cell_state(p_org, p_channels, p_from, p_to,
                             ARRAY['orga', 'meca']) k
  ),
  -- What the feeder wrote per (channel, source, bucket): reading and closing
  -- counts per state. Counts only; a share is the application's (PR-1).
  piv AS (
    SELECT s.channel_id, s.source, s.bucket_start,
           coalesce(sum(s.reading_count) FILTER (WHERE s.state = 's0'), 0)::bigint AS r0,
           coalesce(sum(s.reading_count) FILTER (WHERE s.state = 's1'), 0)::bigint AS r1,
           coalesce(sum(s.reading_count) FILTER (WHERE s.state = 's2'), 0)::bigint AS r2,
           coalesce(sum(s.reading_count) FILTER (WHERE s.state = 's3'), 0)::bigint AS r3,
           coalesce(sum(s.reading_count) FILTER (WHERE s.state = 's4'), 0)::bigint AS r4,
           coalesce(sum(s.closing_count) FILTER (WHERE s.state = 's0'), 0)::bigint AS k0,
           coalesce(sum(s.closing_count) FILTER (WHERE s.state = 's1'), 0)::bigint AS k1,
           coalesce(sum(s.closing_count) FILTER (WHERE s.state = 's2'), 0)::bigint AS k2,
           coalesce(sum(s.closing_count) FILTER (WHERE s.state = 's3'), 0)::bigint AS k3,
           coalesce(sum(s.closing_count) FILTER (WHERE s.state = 's4'), 0)::bigint AS k4
      FROM bob.proj_sentiment s
     WHERE s.org_id = p_org AND s.channel_id = ANY (p_channels)
       AND s.bucket_start >= p_from AND s.bucket_start < p_to
     GROUP BY s.channel_id, s.source, s.bucket_start
  ),
  -- The three failure values of ORGA and the true denominator (§5). Degenerate:
  -- `user` only. Rows that disagree on the denominator are a gap.
  fail AS (
    SELECT m.channel_id, m.bucket_start,
           sum(m.event_count) FILTER (WHERE m.metric_id = 'abstained')::bigint       AS abstained,
           sum(m.event_count) FILTER (WHERE m.metric_id = 'classifier_down')::bigint AS classifier_down,
           sum(m.event_count) FILTER (WHERE m.metric_id = 'label_missing')::bigint   AS label_missing,
           max(m.session_count)::bigint AS customer_turns,
           min(m.session_count) <> max(m.session_count) AS turns_disagree
      FROM bob.proj_metric_counts m
     WHERE m.org_id = p_org AND m.channel_id = ANY (p_channels)
       AND m.actor_type = 'user'
       AND m.metric_id IN ('abstained', 'classifier_down', 'label_missing')
       AND m.bucket_start >= p_from AND m.bucket_start < p_to
     GROUP BY m.channel_id, m.bucket_start
  ),
  -- The two source cells as bob_cell_state resolved them, with their counts.
  -- Failure values show wherever labels are expected and a row exists, even if
  -- no sentiment row does: an outage that labelled nothing is what they are for.
  src AS (
    SELECT c.org_id, c.channel_id, c.metric AS source, c.bucket_start,
           c.state, c.reasons AS cell_reasons, c.provisional,
           CASE WHEN c.state = 'observed' THEN p.r0 END AS s0_count,
           CASE WHEN c.state = 'observed' THEN p.r1 END AS s1_count,
           CASE WHEN c.state = 'observed' THEN p.r2 END AS s2_count,
           CASE WHEN c.state = 'observed' THEN p.r3 END AS s3_count,
           CASE WHEN c.state = 'observed' THEN p.r4 END AS s4_count,
           CASE WHEN c.state = 'observed' THEN p.r0 + p.r1 + p.r2 + p.r3 + p.r4 END AS labelled,
           CASE WHEN c.state = 'observed' AND c.metric = 'orga' THEN p.k0 END AS closing_s0_count,
           CASE WHEN c.state = 'observed' AND c.metric = 'orga' THEN p.k1 END AS closing_s1_count,
           CASE WHEN c.state = 'observed' AND c.metric = 'orga' THEN p.k2 END AS closing_s2_count,
           CASE WHEN c.state = 'observed' AND c.metric = 'orga' THEN p.k3 END AS closing_s3_count,
           CASE WHEN c.state = 'observed' AND c.metric = 'orga' THEN p.k4 END AS closing_s4_count,
           CASE WHEN c.metric = 'orga' AND c.state NOT IN ('not_configured', 'not_applicable')
                THEN f.abstained END AS abstained,
           CASE WHEN c.metric = 'orga' AND c.state NOT IN ('not_configured', 'not_applicable')
                THEN f.classifier_down END AS classifier_down,
           CASE WHEN c.metric = 'orga' AND c.state NOT IN ('not_configured', 'not_applicable')
                THEN f.label_missing END AS label_missing,
           CASE WHEN c.metric = 'orga' AND c.state NOT IN ('not_configured', 'not_applicable')
                THEN f.customer_turns END AS customer_turns,
           coalesce(f.turns_disagree, false) AS turns_disagree
      FROM cell c
      LEFT JOIN piv p  ON p.channel_id = c.channel_id AND p.source = c.metric
                      AND p.bucket_start = c.bucket_start
      LEFT JOIN fail f ON f.channel_id = c.channel_id AND f.bucket_start = c.bucket_start
  ),
  -- §5: the identity, on every sealed observed ORGA bucket. A missing piece is
  -- a gap, never a zero, and nothing is renormalised.
  checked AS (
    SELECT s.*,
           (s.source = 'orga' AND s.state = 'observed' AND NOT s.provisional
            AND (s.turns_disagree
                 OR (s.customer_turns IS NULL AND s.labelled > 0)
                 OR (s.customer_turns IS NOT NULL
                     AND (s.abstained IS NULL OR s.classifier_down IS NULL
                          OR s.label_missing IS NULL
                          OR s.labelled + s.abstained + s.classifier_down + s.label_missing
                             <> s.customer_turns)))) AS gap
      FROM src s
  ),
  -- §3.3: one weight per organization, read now. Both sources observed with
  -- labelled > 0, or no blended figure; the reasons say which one is missing.
  -- M1: one pass over the ORGA and MECA rows of each (channel, bucket), folded
  -- with FILTER, instead of joining `checked` to itself. Each source has exactly
  -- one row per (channel, bucket) (no actor grain), and the HAVING keeps the
  -- inner join's rule: no blended row unless both are there. The self-join was
  -- a nested loop over the frame squared (18.6 M comparisons at 3 days), run
  -- even with no weight set.
  pair AS (
    SELECT k.channel_id, k.bucket_start,
           min(k.state) FILTER (WHERE k.source = 'orga') AS o_state,
           min(k.state) FILTER (WHERE k.source = 'meca') AS m_state,
           bool_or(k.provisional) FILTER (WHERE k.source = 'orga') AS o_prov,
           bool_or(k.provisional) FILTER (WHERE k.source = 'meca') AS m_prov,
           min(k.s0_count) FILTER (WHERE k.source = 'orga') AS o0,
           min(k.s1_count) FILTER (WHERE k.source = 'orga') AS o1,
           min(k.s2_count) FILTER (WHERE k.source = 'orga') AS o2,
           min(k.s3_count) FILTER (WHERE k.source = 'orga') AS o3,
           min(k.s4_count) FILTER (WHERE k.source = 'orga') AS o4,
           min(k.labelled) FILTER (WHERE k.source = 'orga') AS ol,
           min(k.s0_count) FILTER (WHERE k.source = 'meca') AS m0,
           min(k.s1_count) FILTER (WHERE k.source = 'meca') AS m1,
           min(k.s2_count) FILTER (WHERE k.source = 'meca') AS m2,
           min(k.s3_count) FILTER (WHERE k.source = 'meca') AS m3,
           min(k.s4_count) FILTER (WHERE k.source = 'meca') AS m4,
           min(k.labelled) FILTER (WHERE k.source = 'meca') AS ml
      FROM checked k
     WHERE EXISTS (SELECT 1 FROM cfg WHERE cfg.w IS NOT NULL)
     GROUP BY k.channel_id, k.bucket_start
    HAVING count(*) FILTER (WHERE k.source = 'orga') = 1
       AND count(*) FILTER (WHERE k.source = 'meca') = 1
  ),
  blend AS (
    SELECT x.channel_id, x.bucket_start,
           (x.o_state = 'observed' AND x.ol > 0) AS ok_o,
           (x.m_state = 'observed' AND x.ml > 0) AS ok_m,
           CASE WHEN x.o_state = 'observed' THEN 4 ELSE
                CASE x.o_state WHEN 'not_applicable' THEN 1 WHEN 'not_configured' THEN 2
                               WHEN 'pending' THEN 3 ELSE 4 END END AS rk_o,
           CASE WHEN x.m_state = 'observed' THEN 4 ELSE
                CASE x.m_state WHEN 'not_applicable' THEN 1 WHEN 'not_configured' THEN 2
                               WHEN 'pending' THEN 3 ELSE 4 END END AS rk_m,
           x.o_prov OR x.m_prov AS provisional,
           x.o0, x.o1, x.o2, x.o3, x.o4, x.ol,
           x.m0, x.m1, x.m2, x.m3, x.m4, x.ml,
           cfg.w
      FROM pair x
     CROSS JOIN cfg
     WHERE cfg.w IS NOT NULL
  )
  SELECT k.org_id, k.channel_id, k.source, k.bucket_start, k.state,
         k.cell_reasons || CASE WHEN k.gap THEN ARRAY['accounting_gap'] ELSE ARRAY[]::text[] END,
         k.provisional,
         k.s0_count, k.s1_count, k.s2_count, k.s3_count, k.s4_count, k.labelled,
         NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric,
         k.closing_s0_count, k.closing_s1_count, k.closing_s2_count, k.closing_s3_count,
         k.closing_s4_count,
         k.abstained, k.classifier_down, k.label_missing, k.customer_turns
    FROM checked k
  UNION ALL
  SELECT p_org, b.channel_id, 'blended', b.bucket_start,
         CASE WHEN b.ok_o AND b.ok_m THEN 'observed'
              ELSE CASE LEAST(CASE WHEN b.ok_o THEN 9 ELSE b.rk_o END,
                              CASE WHEN b.ok_m THEN 9 ELSE b.rk_m END)
                     WHEN 1 THEN 'not_applicable' WHEN 2 THEN 'not_configured'
                     WHEN 3 THEN 'pending' ELSE 'not_observed' END END,
         array_remove(ARRAY[CASE WHEN NOT b.ok_o THEN 'blend_source_absent:orga' END,
                            CASE WHEN NOT b.ok_m THEN 'blend_source_absent:meca' END], NULL),
         b.provisional AND b.ok_o AND b.ok_m,
         NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint,
         CASE WHEN b.ok_o AND b.ok_m THEN (1 - b.w) * b.o0 / b.ol + b.w * b.m0 / b.ml END,
         CASE WHEN b.ok_o AND b.ok_m THEN (1 - b.w) * b.o1 / b.ol + b.w * b.m1 / b.ml END,
         CASE WHEN b.ok_o AND b.ok_m THEN (1 - b.w) * b.o2 / b.ol + b.w * b.m2 / b.ml END,
         CASE WHEN b.ok_o AND b.ok_m THEN (1 - b.w) * b.o3 / b.ol + b.w * b.m3 / b.ml END,
         CASE WHEN b.ok_o AND b.ok_m THEN (1 - b.w) * b.o4 / b.ol + b.w * b.m4 / b.ml END,
         NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint,
         NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint
    FROM blend b;
END;

COMMENT ON FUNCTION bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ, TEXT[]) IS
  'The one implementation of the cell (Slice 3 §3, F-60, D55-a), for the '
  'metrics named; NULL is every metric. Every fact still counts as traffic. '
  'The four-argument bob_cell_state is this with NULL. Invoker, under RLS.';

COMMENT ON FUNCTION bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Slice 3 spec §3 (F-31), F-60 corrected in Slice 4, D55-a. The one '
  'implementation of the cell: state, reasons, value, provisional, '
  'liveness_source for every (channel, metric, actor_type, bucket) inside the '
  'frame. Since F-108, the five-argument bob_cell_state with every metric. '
  'Invoker, under RLS (R4). SQL-standard body, so pg_depend records what it reads.';

REVOKE ALL ON FUNCTION bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;
GRANT EXECUTE ON FUNCTION bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ, TEXT[])
  TO bob_app, authenticated;

COMMIT;
