-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4 · Migration 3 of 3 · the sentiment panel and its rollup
--
-- Spec: docs/slice-4-sentiment.md §3, §4, §5. Two functions in `bob`, invoker,
-- under RLS, with a SQL-standard body (BEGIN ATOMIC), so a restore of `bob`
-- alone carries them and pg_depend records that they read bob_cell_state
-- (F-47, F-51). Nothing in `public`.
--
-- bob_sentiment_panel(org, channels[], from, to)
--   One row per (channel, source, bucket) for source orga and meca, with the
--   state and the reasons FROM bob_cell_state, not recomputed (one
--   implementation). Counts per state, never percentages (PR-1): the five
--   counts and `labelled`, NULL unless the cell is observed; closing counts
--   per state, ORGA only, never summed (D-15); the three label failures and the
--   true denominator, ORGA only (§5). Where the identity labelled + abstained +
--   classifier_down + label_missing = customer_turns fails on a sealed observed
--   bucket the row also carries `accounting_gap`; nothing is renormalised.
--
--   With a mechanical weight set in bob.sentiment_config, a third row per
--   (channel, bucket), source = 'blended': the shares (1 - w) * orga_share +
--   w * meca_share, computed on shares and not counts, read now and stored
--   nowhere. It has a figure only when both sources are observed with
--   labelled > 0. Otherwise it has no figure and says why:
--   blend_source_absent:orga and/or :meca, and ORGA is not renormalised onto
--   the one that is there. No weight (NULL, or no row) means no blended row at
--   all. A weight of 0 is a weight.
--
-- bob_sentiment_rollup(org, channels[], from, to)
--   Over channels and time, per source. Counts are summed over the observed
--   cells; the blended shares are taken after summing the counts of the
--   channel-buckets that blend. `blend_partial` names the channels that have
--   no blended figure anywhere in the frame, so the others are not blended
--   around them in silence (§3.3).
--
-- Privileges: bob_app and authenticated execute them. bob_ai_ro does not
-- (BObee reads v_ai_cell_state), and neither do the feeder, anon or
-- service_role.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_sentiment_panel(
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
      FROM bob.bob_cell_state(p_org, p_channels, p_from, p_to) k
     WHERE k.metric IN ('orga', 'meca')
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
  blend AS (
    SELECT o.channel_id, o.bucket_start,
           (o.state = 'observed' AND o.labelled > 0) AS ok_o,
           (m.state = 'observed' AND m.labelled > 0) AS ok_m,
           CASE WHEN o.state = 'observed' THEN 4 ELSE
                CASE o.state WHEN 'not_applicable' THEN 1 WHEN 'not_configured' THEN 2
                             WHEN 'pending' THEN 3 ELSE 4 END END AS rk_o,
           CASE WHEN m.state = 'observed' THEN 4 ELSE
                CASE m.state WHEN 'not_applicable' THEN 1 WHEN 'not_configured' THEN 2
                             WHEN 'pending' THEN 3 ELSE 4 END END AS rk_m,
           o.provisional OR m.provisional AS provisional,
           o.s0_count AS o0, o.s1_count AS o1, o.s2_count AS o2, o.s3_count AS o3, o.s4_count AS o4, o.labelled AS ol,
           m.s0_count AS m0, m.s1_count AS m1, m.s2_count AS m2, m.s3_count AS m3, m.s4_count AS m4, m.labelled AS ml,
           cfg.w
      FROM checked o
      JOIN checked m ON m.channel_id = o.channel_id AND m.bucket_start = o.bucket_start
                    AND m.source = 'meca'
     CROSS JOIN cfg
     WHERE o.source = 'orga' AND cfg.w IS NOT NULL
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

CREATE FUNCTION bob.bob_sentiment_rollup(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ
) RETURNS TABLE (
  source           TEXT,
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
  blend_partial    UUID[]
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  WITH
  p AS (
    SELECT x.*,
           CASE x.state WHEN 'observed' THEN 0 WHEN 'not_applicable' THEN 1
                        WHEN 'not_configured' THEN 2 WHEN 'pending' THEN 3
                        ELSE 4 END AS rk
      FROM bob.bob_sentiment_panel(p_org, p_channels, p_from, p_to) x
  ),
  -- Over channels and time, per source: counts summed over the observed cells,
  -- never shares (Slice 3 §6 shape). Observed if any cell is; otherwise the
  -- first state in the order of the cell.
  agg AS (
    SELECT p.source, min(p.rk) AS rk,
           sum(p.s0_count)::bigint AS s0_count,
           sum(p.s1_count)::bigint AS s1_count,
           sum(p.s2_count)::bigint AS s2_count,
           sum(p.s3_count)::bigint AS s3_count,
           sum(p.s4_count)::bigint AS s4_count,
           sum(p.labelled)::bigint AS labelled,
           coalesce(bool_or(p.provisional) FILTER (WHERE p.state = 'observed'), false) AS provisional
      FROM p
     WHERE p.source IN ('orga', 'meca')
     GROUP BY p.source
  ),
  -- The blend: the channel-buckets that have an observed blended row, their
  -- ORGA and MECA counts summed first, shares taken after (§3.3).
  bk AS (
    SELECT p.channel_id, p.bucket_start FROM p WHERE p.source = 'blended' AND p.state = 'observed'
  ),
  ob AS (
    SELECT (SELECT count(*) FROM bk) AS n,
           (SELECT sc.mechanical_weight FROM bob.sentiment_config sc WHERE sc.org_id = p_org) AS w,
           (SELECT count(*) FROM p WHERE p.source = 'blended') AS has_blend
  ),
  so AS (
    SELECT sum(p.s0_count) AS s0_count, sum(p.s1_count) AS s1_count, sum(p.s2_count) AS s2_count, sum(p.s3_count) AS s3_count, sum(p.s4_count) AS s4_count, sum(p.labelled) AS lab
      FROM p JOIN bk USING (channel_id, bucket_start) WHERE p.source = 'orga'
  ),
  sm AS (
    SELECT sum(p.s0_count) AS s0_count, sum(p.s1_count) AS s1_count, sum(p.s2_count) AS s2_count, sum(p.s3_count) AS s3_count, sum(p.s4_count) AS s4_count, sum(p.labelled) AS lab
      FROM p JOIN bk USING (channel_id, bucket_start) WHERE p.source = 'meca'
  ),
  brk AS (
    SELECT min(p.rk) AS rk FROM p WHERE p.source = 'blended'
  )
  SELECT a.source,
         CASE a.rk WHEN 0 THEN 'observed' WHEN 1 THEN 'not_applicable' WHEN 2 THEN 'not_configured'
                   WHEN 3 THEN 'pending' ELSE 'not_observed' END,
         coalesce((SELECT array_agg(DISTINCT r ORDER BY r)
                     FROM p CROSS JOIN LATERAL unnest(p.reasons) r
                    WHERE p.source = a.source AND p.rk = a.rk), ARRAY[]::text[]),
         a.provisional,
         a.s0_count,
         a.s1_count,
         a.s2_count,
         a.s3_count,
         a.s4_count,
         a.labelled,
         NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric, NULL::numeric,
         NULL::uuid[]
    FROM agg a
  UNION ALL
  SELECT 'blended',
         CASE WHEN ob.n > 0 THEN 'observed'
              ELSE CASE brk.rk WHEN 1 THEN 'not_applicable' WHEN 2 THEN 'not_configured'
                               WHEN 3 THEN 'pending' ELSE 'not_observed' END END,
         CASE WHEN ob.n > 0 THEN ARRAY[]::text[]
              ELSE coalesce((SELECT array_agg(DISTINCT r ORDER BY r)
                               FROM p CROSS JOIN LATERAL unnest(p.reasons) r
                              WHERE p.source = 'blended' AND p.rk = brk.rk), ARRAY[]::text[]) END,
         coalesce((SELECT bool_or(p.provisional) FROM p JOIN bk USING (channel_id, bucket_start)
                    WHERE p.source = 'blended'), false),
         NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint,
         CASE WHEN ob.n > 0 THEN (1 - ob.w) * so.s0_count / nullif(so.lab, 0) + ob.w * sm.s0_count / nullif(sm.lab, 0) END,
         CASE WHEN ob.n > 0 THEN (1 - ob.w) * so.s1_count / nullif(so.lab, 0) + ob.w * sm.s1_count / nullif(sm.lab, 0) END,
         CASE WHEN ob.n > 0 THEN (1 - ob.w) * so.s2_count / nullif(so.lab, 0) + ob.w * sm.s2_count / nullif(sm.lab, 0) END,
         CASE WHEN ob.n > 0 THEN (1 - ob.w) * so.s3_count / nullif(so.lab, 0) + ob.w * sm.s3_count / nullif(sm.lab, 0) END,
         CASE WHEN ob.n > 0 THEN (1 - ob.w) * so.s4_count / nullif(so.lab, 0) + ob.w * sm.s4_count / nullif(sm.lab, 0) END,
         -- Channels the weight is set for and that have no blended figure in
         -- the whole frame, named instead of quietly blended around (§3.3).
         (SELECT array_agg(c.channel_id ORDER BY c.channel_id)
            FROM (SELECT DISTINCT p.channel_id FROM p WHERE p.source = 'blended') c
           WHERE NOT EXISTS (SELECT 1 FROM bk WHERE bk.channel_id = c.channel_id))
    FROM ob CROSS JOIN so CROSS JOIN sm CROSS JOIN brk
   WHERE ob.has_blend > 0;
END;

COMMENT ON FUNCTION bob.bob_sentiment_panel(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Slice 4 spec §3 to §5. Per (channel, source, bucket): state and reasons from '
  'bob_cell_state, counts per state, closing counts per state (ORGA), the three '
  'label failures and the true denominator. source blended: the read-time '
  'blend on shares, only with a weight in sentiment_config. Invoker, under RLS.';

COMMENT ON FUNCTION bob.bob_sentiment_rollup(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Slice 4 spec §3.3. The panel over channels and time, per source. Counts '
  'summed before shares; blend_partial names the channels left out of the blend.';

REVOKE ALL ON FUNCTION bob.bob_sentiment_panel(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
REVOKE ALL ON FUNCTION bob.bob_sentiment_rollup(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.bob_sentiment_panel(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO bob_app, authenticated;
GRANT EXECUTE ON FUNCTION bob.bob_sentiment_rollup(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO bob_app, authenticated;

COMMIT;
