-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 8 phase 1 · Migration 1 of 6 · The named rule
--
-- Spec: docs/slice-8-anomalies-autobotz.md §2 (A1). ADR 0004.
--
-- bob.anomaly_rules is extended in place (A1). It has Bob-New's shape
-- (F-74): rule_type, condition, keywords and freq_threshold describe keyword
-- and frequency rules, and nothing in this repository reads them. They stay,
-- unread, until the consumer check in Bob-New; rule_type loses its NOT NULL
-- (its CHECK stays), so a new rule invents none.
--
-- ENABLED IS FALSE BY DEFAULT. A legacy row never starts evaluating by
-- migration. An enabled rule is named and states every parameter: the CHECK,
-- not a convention. No parameter has a column default: the values of §3.3
-- (hour_of_day, 14 days, 48 cells, 3.5 and 5, both) are a proposal to
-- Federico (A11), and until he signs each rule states its own.
--
-- The three durations are Slice 5's: NULL inherits the same three default
-- functions, with the floor of 300 s in the CHECK and in the function.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE bob.anomaly_rules
  ALTER COLUMN rule_type DROP NOT NULL,
  ADD COLUMN enabled                  boolean NOT NULL DEFAULT false,
  ADD COLUMN method                   text,
  ADD COLUMN seasonality              text,
  ADD COLUMN baseline_days            integer,
  ADD COLUMN min_baseline_n           integer,
  ADD COLUMN deviation                numeric,
  ADD COLUMN critical_deviation       numeric,
  ADD COLUMN direction                text,
  ADD COLUMN min_abs_delta            numeric,
  ADD COLUMN cooldown_seconds         integer,
  ADD COLUMN escalation_after_seconds integer,
  ADD COLUMN recovery_dwell_seconds   integer,
  ADD CONSTRAINT anomaly_rules_method_check      CHECK (method IN ('robust_z')),
  ADD CONSTRAINT anomaly_rules_seasonality_check CHECK (seasonality IN ('none', 'hour_of_day')),
  ADD CONSTRAINT anomaly_rules_baseline_days     CHECK (baseline_days BETWEEN 1 AND 28),
  ADD CONSTRAINT anomaly_rules_min_baseline_n    CHECK (min_baseline_n >= 12),
  ADD CONSTRAINT anomaly_rules_deviation         CHECK (deviation > 0),
  ADD CONSTRAINT anomaly_rules_critical_deviation
      CHECK (critical_deviation IS NULL OR critical_deviation > deviation),
  ADD CONSTRAINT anomaly_rules_direction_check   CHECK (direction IN ('up', 'down', 'both')),
  ADD CONSTRAINT anomaly_rules_min_abs_delta     CHECK (min_abs_delta IS NULL OR min_abs_delta >= 0),
  ADD CONSTRAINT anomaly_rules_cooldown_floor
      CHECK (cooldown_seconds IS NULL OR cooldown_seconds >= 300),
  ADD CONSTRAINT anomaly_rules_escalation_floor
      CHECK (escalation_after_seconds IS NULL OR escalation_after_seconds >= 300),
  ADD CONSTRAINT anomaly_rules_recovery_dwell_floor
      CHECK (recovery_dwell_seconds IS NULL OR recovery_dwell_seconds >= 300),
  ADD CONSTRAINT anomaly_rules_named
      CHECK (NOT enabled OR (btrim(name) <> '' AND method IS NOT NULL AND seasonality IS NOT NULL
             AND baseline_days IS NOT NULL AND min_baseline_n IS NOT NULL AND deviation IS NOT NULL
             AND direction IS NOT NULL)),
  ADD CONSTRAINT anomaly_rules_org_id_id_key UNIQUE (org_id, id);

COMMENT ON COLUMN bob.anomaly_rules.enabled IS
  'Slice 8 §2. Only an enabled rule is evaluated. False by default, so a legacy '
  'row never starts evaluating by migration; an enabled rule has a name and every parameter.';
COMMENT ON COLUMN bob.anomaly_rules.method IS
  'Slice 8 §3.3. robust_z: median and MAD of the baseline (A2).';
COMMENT ON COLUMN bob.anomaly_rules.seasonality IS
  'Slice 8 §3.2. none: the whole window; hour_of_day: only cells of the same UTC hour (A3).';
COMMENT ON COLUMN bob.anomaly_rules.baseline_days IS
  'Slice 8 §3.1. How far back the baseline looks, 1 to 28 days, strictly before the judged bucket.';
COMMENT ON COLUMN bob.anomaly_rules.min_baseline_n IS
  'Slice 8 §3.4. Fewest sealed, observed cells a baseline needs; fewer is baseline_insufficient.';
COMMENT ON COLUMN bob.anomaly_rules.deviation IS
  'Slice 8 §3.3. The robust score at which a cell is anomalous (warning).';
COMMENT ON COLUMN bob.anomaly_rules.critical_deviation IS
  'Slice 8 §4.2. NULL, or the score at which an anomaly is critical. Never critical when NULL.';
COMMENT ON COLUMN bob.anomaly_rules.direction IS
  'Slice 8 §3.3. up, down or both: the side of the median a deviation must fall on.';
COMMENT ON COLUMN bob.anomaly_rules.min_abs_delta IS
  'Slice 8 §3.4. NULL, or the distance from the median a cell must also cover, in the '
  'metric''s units. With MAD = 0 it is the only test (score NULL); without it, baseline_flat.';
COMMENT ON COLUMN bob.anomaly_rules.cooldown_seconds IS
  'Slice 8 §2, as Slice 5 §1. NULL inherits bob_default_cooldown_seconds().';
COMMENT ON COLUMN bob.anomaly_rules.escalation_after_seconds IS
  'Slice 8 §2, as Slice 5 §1. NULL inherits bob_default_escalation_after_seconds().';
COMMENT ON COLUMN bob.anomaly_rules.recovery_dwell_seconds IS
  'Slice 8 §2, as Slice 5 §1. NULL inherits bob_default_recovery_dwell_seconds().';
COMMENT ON COLUMN bob.anomaly_rules.rule_type IS
  'Bob-New''s shape (F-74). Read by nothing in BOb; dropped after the consumer check in Bob-New.';
COMMENT ON COLUMN bob.anomaly_rules.condition IS
  'Bob-New''s shape (F-74). Read by nothing in BOb; dropped after the consumer check in Bob-New.';
COMMENT ON COLUMN bob.anomaly_rules.keywords IS
  'Bob-New''s shape (F-74). Read by nothing in BOb; dropped after the consumer check in Bob-New.';
COMMENT ON COLUMN bob.anomaly_rules.freq_threshold IS
  'Bob-New''s shape (F-74). Read by nothing in BOb; dropped after the consumer check in Bob-New.';

-- An enabled rule judges a metric of the catalog. It depends on another
-- table, so a trigger checks it on write.
CREATE FUNCTION bob.bob_anomaly_rule_metric_check()
RETURNS trigger LANGUAGE plpgsql
SET search_path = bob, pg_temp
AS $$
BEGIN
  IF NEW.enabled AND NOT EXISTS (SELECT 1 FROM bob.cell_catalog k WHERE k.metric = NEW.metric_id) THEN
    RAISE EXCEPTION 'anomaly rule %: metric % is not in bob.cell_catalog', NEW.id, NEW.metric_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION bob.bob_anomaly_rule_metric_check()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;

CREATE TRIGGER trg_anomaly_rule_metric_check
  BEFORE INSERT OR UPDATE OF metric_id, enabled ON bob.anomaly_rules
  FOR EACH ROW EXECUTE FUNCTION bob.bob_anomaly_rule_metric_check();

CREATE FUNCTION bob.bob_effective_anomaly_durations(r bob.anomaly_rules,
  OUT cooldown_seconds integer, OUT escalation_after_seconds integer,
  OUT recovery_dwell_seconds integer)
LANGUAGE sql STABLE
SET search_path = bob, pg_temp
BEGIN ATOMIC
  SELECT coalesce(r.cooldown_seconds,         bob.bob_default_cooldown_seconds()),
         coalesce(r.escalation_after_seconds, bob.bob_default_escalation_after_seconds()),
         coalesce(r.recovery_dwell_seconds,   bob.bob_default_recovery_dwell_seconds());
END;

-- A response on an anomaly rule fires at the rule's deviation: it has no
-- trigger_level. sustained_for_seconds keeps its Slice 5 meaning,
-- consecutive anomalous sealed buckets.
ALTER TABLE bob.response_rules
  ADD CONSTRAINT response_rules_anomaly_no_level
      CHECK (anomaly_rule_id IS NULL OR trigger_level IS NULL);

COMMIT;
