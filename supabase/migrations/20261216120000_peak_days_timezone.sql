-- ════════════════════════════════════════════════════════════════════════════
-- BOb-50 ticket 3.5 · Peak hours with days of the week and a time zone
-- Migration 1 of 2 · what a threshold stores (F-106)
--
-- Spec: docs/hora-pico.md. Before: a manual peak window was {start, end} in
-- UTC, every day. After:
--
--   threshold_configs.peak_timezone   an IANA name, NOT NULL DEFAULT 'UTC'.
--                                     Every window of the threshold is read
--                                     in it. Checked against pg_timezone_names
--                                     by a trigger (a CHECK cannot read it).
--   peak_windows[].days               optional: an array of distinct ISO
--                                     weekdays, 1 = Monday … 7 = Sunday, not
--                                     empty. Absent means every day.
--
-- A window saved before this migration has no days and its threshold gets
-- 'UTC': it covers what it covered. The validator is replaced by a superset,
-- and every stored row is checked against it here: a row it refuses stops
-- the install, as F-54 did, instead of waiting for the evaluator.
--
-- 'observed' stays unsupported (peak_observed_unsupported); nothing here
-- simulates it.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── The windows: days are optional, and checked when present ──────────────
CREATE OR REPLACE FUNCTION bob.bob_peak_windows_valid(w jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE
SET search_path = bob, pg_temp
BEGIN ATOMIC
  SELECT CASE WHEN jsonb_typeof(w) IS DISTINCT FROM 'array' THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(w) e
       WHERE jsonb_typeof(e) IS DISTINCT FROM 'object'
          OR jsonb_typeof(e -> 'start') IS DISTINCT FROM 'string'
          OR jsonb_typeof(e -> 'end') IS DISTINCT FROM 'string'
          OR (e ->> 'start') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          OR (e ->> 'end') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          OR (e ? 'days' AND (
                jsonb_typeof(e -> 'days') IS DISTINCT FROM 'array'
             OR jsonb_array_length(e -> 'days') = 0
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(e -> 'days') d
                         WHERE jsonb_typeof(d) IS DISTINCT FROM 'number'
                            OR d::text !~ '^[1-7]$')
             OR (SELECT count(DISTINCT d) FROM jsonb_array_elements(e -> 'days') d)
                <> jsonb_array_length(e -> 'days'))))
  END;
END;

COMMENT ON FUNCTION bob.bob_peak_windows_valid(jsonb) IS
  'F-54; BOb-50 3.5 (F-106). An array of {start, end} in HH:MM, each with an '
  'optional days: distinct ISO weekdays 1 (Monday) to 7, not empty.';

-- A stored row the new validator refuses stops the install.
DO $$
DECLARE bad uuid;
BEGIN
  SELECT id INTO bad FROM bob.threshold_configs
   WHERE NOT bob.bob_peak_windows_valid(peak_windows) LIMIT 1;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'threshold % has peak_windows the 3.5 validator refuses (a malformed days key)', bad
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- ── The time zone ───────────────────────────────────────────────────────────
ALTER TABLE bob.threshold_configs
  ADD COLUMN peak_timezone TEXT NOT NULL DEFAULT 'UTC';

COMMENT ON COLUMN bob.threshold_configs.peak_timezone IS
  'BOb-50 3.5 (F-106). The IANA time zone the manual peak windows are read in. '
  'Default UTC, which is what every window meant before.';

CREATE FUNCTION bob.bob_peak_timezone_check()
RETURNS trigger LANGUAGE plpgsql
SET search_path = bob, pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.peak_timezone) THEN
    RAISE EXCEPTION 'peak_timezone % is not a time zone name', NEW.peak_timezone
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION bob.bob_peak_timezone_check()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

CREATE TRIGGER trg_peak_timezone_check
  BEFORE INSERT OR UPDATE OF peak_timezone ON bob.threshold_configs
  FOR EACH ROW EXECUTE FUNCTION bob.bob_peak_timezone_check();

COMMIT;
