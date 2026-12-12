-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 8 phase 1 · Migration 4 of 6 · The anomaly half of the cycle
--
-- Spec: docs/slice-8-anomalies-autobotz.md §4.3, §5 (A5). ADR 0004.
--
-- bob_anomaly_evaluation_input(org, from, to)  SQL-standard body:
--                                      bob_anomaly_status crossed with the
--                                      responses, ordered. The evaluator reads
--                                      the anomaly only through it.
-- bob_evaluate_anomalies_at(org, at)   the loop of bob_evaluate_at, for
--                                      anomaly subjects, with Slice 5 §7
--                                      unchanged: the bucket's clock, fire past
--                                      the sustained buckets and outside the
--                                      cooldown, escalate once, recover after
--                                      the dwell, catch up 24 h in order.
-- bob_evaluate(org)                    replaced, same signature: both halves at
--                                      one instant, read once.
--
-- DIFFERENCES FROM THE THRESHOLD HALF, all from the spec:
--   - a cell the baseline cannot judge (baseline_insufficient, baseline_flat)
--     moves no state, as an absent one; a subject that has never had a cell
--     judged gets no state row (§9 test 8);
--   - the alert says what the cell was compared with (§4.3);
--   - no peak windows: seasonality absorbs a predictable peak (§3.2).
--
-- ONE TRANSACTION, ONE LOCK. The same transaction lock as bob_evaluate_at,
-- with the same key (F-55), as the first statement. No helper: a function
-- outside the bob_evaluate* names would escape PR #101's guard.
--
-- WHO RUNS IT. bob_evaluate keeps its grant (CREATE OR REPLACE with the same
-- return type): bob_evaluador executes it, and nothing else. The new function
-- is executed by nobody the application runs as, bob_evaluador included.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_anomaly_evaluation_input(p_org uuid, p_from timestamptz, p_to timestamptz)
RETURNS TABLE (
  anomaly_rule_id uuid, subject_key text, channel_id uuid, metric text, actor_type text,
  bucket_start timestamptz, status text, value numeric, baseline_median numeric,
  baseline_mad numeric, baseline_n integer, score numeric, severity text, sealed boolean,
  reasons text[],
  response_id uuid, response_type text, sustained_for_seconds integer,
  cooldown_seconds integer, escalation_after_seconds integer, recovery_dwell_seconds integer
)
LANGUAGE sql STABLE
SET search_path = bob, pg_temp
BEGIN ATOMIC
  SELECT s.anomaly_rule_id, s.subject_key, s.channel_id, s.metric, s.actor_type,
         s.bucket_start, s.status, s.value, s.baseline_median, s.baseline_mad, s.baseline_n,
         s.score, s.severity, s.sealed, s.reasons,
         r.id, r.type, r.sustained_for_seconds,
         (bob.bob_effective_anomaly_durations(a)).cooldown_seconds,
         (bob.bob_effective_anomaly_durations(a)).escalation_after_seconds,
         (bob.bob_effective_anomaly_durations(a)).recovery_dwell_seconds
    FROM bob.bob_anomaly_status(
           p_org, ARRAY(SELECT c.id FROM bob.channels c WHERE c.org_id = p_org),
           p_from, p_to) s
    JOIN bob.anomaly_rules a ON a.id = s.anomaly_rule_id AND a.org_id = p_org
    JOIN bob.response_rules r ON r.anomaly_rule_id = a.id AND r.org_id = p_org
   ORDER BY s.subject_key, r.id, s.bucket_start;
END;

CREATE FUNCTION bob.bob_evaluate_anomalies_at(p_org uuid, p_at timestamptz)
RETURNS TABLE (threshold_id uuid, subject_key text, response_id uuid,
               bucket_start timestamptz, outcome text, reasons text[], alert_id uuid)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = bob, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  horizon   timestamptz;
  x         record;
  st        bob.anomaly_evaluation_state;
  have      boolean := false;
  stored    boolean := false;
  touched   boolean := false;
  stopped   boolean := false;
  bend      timestamptz;
  need      integer;
  a_id      uuid;
  q_state   text;
  q_reason  text;
  prev_sev  text;
  esc_id    uuid;
  first_id  uuid;
BEGIN
  -- One evaluation of an organization at a time, the threshold half's lock
  -- (F-55). Re-entrant inside bob_evaluate, which already holds it.
  PERFORM pg_advisory_xact_lock(hashtextextended('bob_evaluate ' || p_org::text, 0));
  IF p_org IS NULL OR NOT EXISTS (SELECT 1 FROM bob.organizations o WHERE o.id = p_org) THEN
    RAISE EXCEPTION 'bob_evaluate needs an organization that exists, given %', p_org
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_at IS NULL THEN
    RAISE EXCEPTION 'bob_evaluate needs a time' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  horizon := date_bin('5 minutes', p_at - interval '24 hours', TIMESTAMPTZ '1970-01-01 00:00:00+00');

  FOR x IN SELECT * FROM bob.bob_anomaly_evaluation_input(p_org, horizon, p_at) LOOP
    IF NOT have OR x.subject_key IS DISTINCT FROM st.subject_key
       OR x.response_id IS DISTINCT FROM st.response_id THEN
      IF have AND (stored OR touched) THEN
        INSERT INTO bob.anomaly_evaluation_state AS e VALUES (st.*)
        ON CONFLICT (org_id, subject_key, response_id) DO UPDATE SET
          anomalous_since = EXCLUDED.anomalous_since, past_level_buckets = EXCLUDED.past_level_buckets,
          last_fired_at = EXCLUDED.last_fired_at, last_alert_id = EXCLUDED.last_alert_id,
          escalated_alert_id = EXCLUDED.escalated_alert_id, inside_since = EXCLUDED.inside_since,
          last_bucket_evaluated = EXCLUDED.last_bucket_evaluated, updated_at = clock_timestamp();
      END IF;
      SELECT * INTO st FROM bob.anomaly_evaluation_state e
       WHERE e.org_id = p_org AND e.subject_key = x.subject_key AND e.response_id = x.response_id;
      stored := FOUND;
      IF NOT stored THEN
        st := ROW(p_org, x.subject_key, x.response_id, x.anomaly_rule_id, x.channel_id, x.actor_type,
                  NULL, 0, NULL, NULL, NULL, NULL, NULL, clock_timestamp())::bob.anomaly_evaluation_state;
      END IF;
      have := true;
      touched := false;
      stopped := false;
      IF st.last_bucket_evaluated IS NOT NULL
         AND st.last_bucket_evaluated < horizon - interval '5 minutes' THEN
        threshold_id := NULL; subject_key := x.subject_key; response_id := x.response_id;
        bucket_start := st.last_bucket_evaluated; outcome := 'refused';
        reasons := ARRAY['catch_up_window_exceeded']; alert_id := NULL;
        RETURN NEXT;
        st.past_level_buckets := 0;
        st.inside_since := NULL;
      END IF;
    END IF;

    CONTINUE WHEN stopped;
    CONTINUE WHEN st.last_bucket_evaluated IS NOT NULL AND x.bucket_start <= st.last_bucket_evaluated;

    threshold_id := NULL; subject_key := x.subject_key; response_id := x.response_id;
    bucket_start := x.bucket_start; reasons := x.reasons; alert_id := NULL;
    bend := x.bucket_start + interval '5 minutes';

    IF x.status = 'not_evaluated' THEN
      outcome := 'refused';
      RETURN NEXT;
      IF NOT x.sealed THEN
        stopped := true;
        CONTINUE;
      END IF;
      -- Absent, or a baseline that cannot judge: no state moves. An anomaly
      -- in progress stays one, its escalation clock runs, and neither the
      -- sustained count nor the recovery dwell advances across the gap.
      st.past_level_buckets := 0;
      st.inside_since := NULL;
      st.last_bucket_evaluated := x.bucket_start;
      CONTINUE;
    END IF;

    touched := true;
    outcome := NULL;
    IF x.status = 'anomaly' THEN
      st.anomalous_since := coalesce(st.anomalous_since, x.bucket_start);
      st.inside_since := NULL;
      st.past_level_buckets := st.past_level_buckets + 1;
      need := CASE WHEN x.sustained_for_seconds IS NULL THEN 1
                   ELSE ceil(x.sustained_for_seconds / 300.0)::integer END;

      IF st.past_level_buckets >= need
         AND (st.last_fired_at IS NULL
              OR bend - st.last_fired_at >= x.cooldown_seconds * interval '1 second') THEN
        INSERT INTO bob.alert_log (org_id, metric_id, metric_name, alert_type, value, threshold,
               severity, responses_fired, anomaly_rule_id, response_id, subject_key, channel_id,
               actor_type, bucket_start, baseline_median, baseline_mad, baseline_n, score)
        VALUES (p_org, x.metric, x.metric, 'anomaly', x.value, x.baseline_median, x.severity,
                jsonb_build_array(x.response_id), x.anomaly_rule_id, x.response_id, x.subject_key,
                x.channel_id, x.actor_type, x.bucket_start, x.baseline_median, x.baseline_mad,
                x.baseline_n, x.score)
        RETURNING id INTO a_id;
        st.last_fired_at := bend;
        st.last_alert_id := a_id;
        alert_id := a_id;
        outcome := 'fired';
        IF x.response_type = 'action' THEN
          BEGIN
            INSERT INTO bob.outbound_queue (org_id, response_rule_id, alert_log_id, idempotency_key)
            VALUES (p_org, x.response_id, a_id, a_id::text)
            RETURNING state, suppressed_reason INTO q_state, q_reason;
            outcome := 'fired_intention_' || q_state;
            IF q_reason IS NOT NULL THEN reasons := reasons || q_reason; END IF;
          EXCEPTION WHEN check_violation THEN
            outcome := 'fired_intention_refused';
            reasons := reasons || SQLERRM;
          END;
        END IF;
        RETURN NEXT;
      END IF;

      -- Escalation: once per subject and anomaly, however many responses the
      -- subject has, and only if an alert was fired in this anomaly.
      IF st.escalated_alert_id IS NULL
         AND bend - st.anomalous_since >= x.escalation_after_seconds * interval '1 second' THEN
        SELECT a.id INTO esc_id FROM bob.alert_log a
         WHERE a.org_id = p_org AND a.subject_key = x.subject_key
           AND a.alert_type = 'escalation' AND a.bucket_start >= st.anomalous_since
         LIMIT 1;
        IF esc_id IS NOT NULL THEN
          st.escalated_alert_id := esc_id;
        ELSE
          SELECT a.id, a.severity INTO first_id, prev_sev FROM bob.alert_log a
           WHERE a.org_id = p_org AND a.subject_key = x.subject_key
             AND a.alert_type = 'anomaly' AND a.bucket_start >= st.anomalous_since
           ORDER BY a.bucket_start, a.created_at, a.id
           LIMIT 1;
          IF first_id IS NOT NULL THEN
            INSERT INTO bob.alert_log (org_id, metric_id, metric_name, alert_type, value, threshold,
                   severity, responses_fired, anomaly_rule_id, response_id, subject_key, channel_id,
                   actor_type, bucket_start, escalates_alert_id, baseline_median, baseline_mad,
                   baseline_n, score)
            VALUES (p_org, x.metric, x.metric, 'escalation', x.value, x.baseline_median,
                    CASE prev_sev WHEN 'info' THEN 'warning' ELSE 'critical' END,
                    '[]'::jsonb, x.anomaly_rule_id, x.response_id, x.subject_key, x.channel_id,
                    x.actor_type, x.bucket_start, first_id, x.baseline_median, x.baseline_mad,
                    x.baseline_n, x.score)
            RETURNING id INTO a_id;
            st.escalated_alert_id := a_id;
            alert_id := a_id; outcome := 'escalated'; reasons := x.reasons;
            RETURN NEXT;
          END IF;
        END IF;
      END IF;
    ELSE
      st.past_level_buckets := 0;
      IF st.anomalous_since IS NOT NULL THEN
        st.inside_since := coalesce(st.inside_since, x.bucket_start);
        IF bend - st.inside_since >= x.recovery_dwell_seconds * interval '1 second' THEN
          IF st.last_alert_id IS NOT NULL THEN
            INSERT INTO bob.alert_log (org_id, metric_id, metric_name, alert_type, value, threshold,
                   severity, responses_fired, anomaly_rule_id, response_id, subject_key, channel_id,
                   actor_type, bucket_start, baseline_median, baseline_mad, baseline_n, score)
            VALUES (p_org, x.metric, x.metric, 'recovery', x.value, x.baseline_median, 'info',
                    '[]'::jsonb, x.anomaly_rule_id, x.response_id, x.subject_key, x.channel_id,
                    x.actor_type, x.bucket_start, x.baseline_median, x.baseline_mad,
                    x.baseline_n, x.score)
            RETURNING id INTO a_id;
            alert_id := a_id; outcome := 'recovered';
            RETURN NEXT;
          END IF;
          -- A recovery ends the anomaly and clears its cooldown (Slice 5, ruling 5).
          st.anomalous_since := NULL; st.inside_since := NULL; st.last_fired_at := NULL;
          st.last_alert_id := NULL; st.escalated_alert_id := NULL;
        END IF;
      END IF;
    END IF;
    st.last_bucket_evaluated := x.bucket_start;
  END LOOP;

  IF have AND (stored OR touched) THEN
    INSERT INTO bob.anomaly_evaluation_state AS e VALUES (st.*)
    ON CONFLICT (org_id, subject_key, response_id) DO UPDATE SET
      anomalous_since = EXCLUDED.anomalous_since, past_level_buckets = EXCLUDED.past_level_buckets,
      last_fired_at = EXCLUDED.last_fired_at, last_alert_id = EXCLUDED.last_alert_id,
      escalated_alert_id = EXCLUDED.escalated_alert_id, inside_since = EXCLUDED.inside_since,
      last_bucket_evaluated = EXCLUDED.last_bucket_evaluated, updated_at = clock_timestamp();
  END IF;
END $$;

COMMENT ON FUNCTION bob.bob_evaluate_anomalies_at(uuid, timestamptz) IS
  'Slice 8 spec §4.3. The anomaly half of bob_evaluate, with an injected clock: '
  'Slice 5 §7 on anomaly subjects. Same lock as bob_evaluate_at. No role the '
  'application runs as executes it, bob_evaluador included.';

-- Both halves at one instant, read once. Same signature and return type, so
-- the EXECUTE bob_evaluador holds is kept.
CREATE OR REPLACE FUNCTION bob.bob_evaluate(p_org uuid)
RETURNS TABLE (threshold_id uuid, subject_key text, response_id uuid,
               bucket_start timestamptz, outcome text, reasons text[], alert_id uuid)
LANGUAGE sql SECURITY DEFINER
SET search_path = bob, public, pg_temp
BEGIN ATOMIC
  WITH t AS MATERIALIZED (SELECT clock_timestamp() AS at)
  SELECT e.* FROM t, LATERAL bob.bob_evaluate_at(p_org, t.at) e
  UNION ALL
  SELECT a.* FROM t, LATERAL bob.bob_evaluate_anomalies_at(p_org, t.at) a;
END;

REVOKE ALL ON FUNCTION
  bob.bob_anomaly_evaluation_input(uuid, timestamptz, timestamptz),
  bob.bob_evaluate_anomalies_at(uuid, timestamptz)
FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;

COMMIT;
