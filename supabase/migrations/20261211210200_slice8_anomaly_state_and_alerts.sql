-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 8 phase 1 · Migration 3 of 6 · anomaly_evaluation_state, and
-- what alert_log learns
--
-- Spec: docs/slice-8-anomalies-autobotz.md §4.3.
--
-- A sibling of evaluation_state, keyed (org_id, subject_key, response_id),
-- with anomaly_rule_id in place of threshold_id: Slice 5's NOT NULL and FK
-- stay as they are, and the tenancy suite finds the new table with no new
-- code. Only the evaluator writes it (it runs as the migration owner);
-- bob_app and authenticated read their own organization's rows.
--
-- An anomaly alert says what it was compared with: the cell (value), the
-- baseline median (threshold, and baseline_median), its MAD, how many cells
-- it was (baseline_n) and how far (score). alert_type gains 'anomaly';
-- recovery and escalation are reused. An alert names a threshold or an
-- anomaly rule, never both, and an anomaly names its rule.
--
-- anomaly_rule_id is a plain FK, ON DELETE SET NULL, as threshold_id was
-- first: a composite one with SET NULL would null org_id, which is NOT NULL.
-- So deleting a rule that has anomaly alerts is refused by the CHECK (the
-- alert keeps its cause, as F-50 wants); the rule is disabled instead. An
-- organization is still removed whole: its alerts go in the same statement.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE bob.anomaly_evaluation_state (
  org_id                uuid        NOT NULL REFERENCES bob.organizations (id) ON DELETE CASCADE,
  subject_key           text        NOT NULL,
  response_id           uuid        NOT NULL,
  anomaly_rule_id       uuid        NOT NULL,
  channel_id            uuid        NOT NULL,
  actor_type            text,
  anomalous_since       timestamptz,
  past_level_buckets    integer     NOT NULL DEFAULT 0,
  last_fired_at         timestamptz,
  last_alert_id         uuid,
  escalated_alert_id    uuid,
  inside_since          timestamptz,
  last_bucket_evaluated timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, subject_key, response_id),
  CONSTRAINT anomaly_evaluation_state_subject_key CHECK (subject_key LIKE 'anomaly:%'),
  FOREIGN KEY (org_id, response_id) REFERENCES bob.response_rules (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, anomaly_rule_id) REFERENCES bob.anomaly_rules (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, last_alert_id) REFERENCES bob.alert_log (org_id, id),
  FOREIGN KEY (org_id, escalated_alert_id) REFERENCES bob.alert_log (org_id, id)
);

COMMENT ON TABLE bob.anomaly_evaluation_state IS
  'Slice 8 spec §4.3. Anomaly state per (subject, response): when the anomaly began, '
  'the cooldown, the one escalation, the recovery dwell, and the last sealed bucket '
  'judged. Written by bob_evaluate alone. A subject whose baseline never judged a '
  'cell has no row.';

ALTER TABLE bob.anomaly_evaluation_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org_anomaly_evaluation_state_read" ON bob.anomaly_evaluation_state FOR SELECT
  TO authenticated, bob_app
  USING (org_id = (auth.jwt() ->> 'org_id')::uuid);

REVOKE ALL ON bob.anomaly_evaluation_state
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;
GRANT SELECT ON bob.anomaly_evaluation_state TO bob_app, authenticated;

ALTER TABLE bob.alert_log
  ADD COLUMN anomaly_rule_id uuid REFERENCES bob.anomaly_rules (id) ON DELETE SET NULL,
  ADD COLUMN baseline_median numeric,
  ADD COLUMN baseline_mad    numeric,
  ADD COLUMN baseline_n      integer,
  ADD COLUMN score           numeric,
  ADD CONSTRAINT alert_log_anomaly_names_rule
      CHECK (alert_type <> 'anomaly' OR anomaly_rule_id IS NOT NULL),
  ADD CONSTRAINT alert_log_threshold_or_anomaly
      CHECK (threshold_id IS NULL OR anomaly_rule_id IS NULL);

ALTER TABLE bob.alert_log DROP CONSTRAINT alert_log_alert_type_check;
ALTER TABLE bob.alert_log ADD CONSTRAINT alert_log_alert_type_check
  CHECK (alert_type IN ('upper', 'lower', 'recovery', 'keyword', 'verification_failed',
                        'escalation', 'anomaly'));

CREATE INDEX idx_al_anomaly_rule ON bob.alert_log (anomaly_rule_id) WHERE anomaly_rule_id IS NOT NULL;

COMMENT ON COLUMN bob.alert_log.anomaly_rule_id IS
  'Slice 8 §4.3. The named anomaly rule an anomaly, its escalation or its recovery '
  'belongs to. Never with threshold_id.';
COMMENT ON COLUMN bob.alert_log.baseline_median IS
  'Slice 8 §4.3. The median of the baseline the cell was compared with (also in threshold).';
COMMENT ON COLUMN bob.alert_log.baseline_mad IS
  'Slice 8 §4.3. The MAD of that baseline.';
COMMENT ON COLUMN bob.alert_log.baseline_n IS
  'Slice 8 §4.3. How many sealed, observed cells the baseline held.';
COMMENT ON COLUMN bob.alert_log.score IS
  'Slice 8 §4.3. (value - median) / (1.4826 * MAD); NULL when MAD = 0 and min_abs_delta decided.';

COMMIT;
