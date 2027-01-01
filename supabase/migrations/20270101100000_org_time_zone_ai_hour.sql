-- ════════════════════════════════════════════════════════════════════════════
-- BOb-50 · F-120, F-124 · An organization has a time zone; BObee reads its day
--
-- Decisions (Henry, 31 Dec and 1 Jan): estado_metrica gives one row per hour,
-- in the organization's day, and the zone is a field of the organization.
--
--   bob.organizations.time_zone   an IANA name, NOT NULL DEFAULT 'UTC'.
--                                 Checked against pg_timezone_names by a
--                                 trigger (a CHECK cannot read it), as
--                                 threshold_configs.peak_timezone is. The
--                                 operator sets it: bob_app still writes
--                                 nothing on bob.organizations (F-46).
--   bob.bob_ai_cell_state()       "today" starts at the organization's
--                                 midnight, not at 00:00 UTC. With the
--                                 default it reads what it read.
--   bob.v_ai_cell_state           three columns at the end:
--     hour_start        the start of the bucket's local hour
--     local_hour        the same, written in the organization's zone
--     duration_sum_ms   for a metric read from proj_durations, the sum behind
--                       the cell. The cell's value is then the number of
--                       samples, so sum_ms / value is the mean. NULL for any
--                       other metric, and for a cell that is not observed.
--
-- Nothing is dropped. CREATE OR REPLACE keeps the owner, the grants and the
-- signature of the function; the view only grows at the end. The tenant is
-- still bob.ai_org()'s, filtered inside the definer function: what the view
-- adds is joined on the org_id of the rows that function gave.
--
-- threshold_configs.peak_timezone is not touched.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE bob.organizations
  ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC';

COMMENT ON COLUMN bob.organizations.time_zone IS
  'BOb-50 (F-120). The IANA time zone of the organization''s day. Default UTC, '
  'which is what "today" meant before. Set by the operator.';

CREATE FUNCTION bob.bob_org_time_zone_check()
RETURNS trigger LANGUAGE plpgsql
SET search_path = bob, pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = NEW.time_zone) THEN
    RAISE EXCEPTION 'time_zone % is not a time zone name', NEW.time_zone
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION bob.bob_org_time_zone_check()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

CREATE TRIGGER trg_org_time_zone_check
  BEFORE INSERT OR UPDATE OF time_zone ON bob.organizations
  FOR EACH ROW EXECUTE FUNCTION bob.bob_org_time_zone_check();

CREATE OR REPLACE FUNCTION bob.bob_ai_cell_state()
RETURNS TABLE (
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
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = bob, public
BEGIN ATOMIC
  WITH claim AS (
    SELECT o.id AS org_id, o.time_zone
      FROM bob.organizations o
     WHERE o.id = bob.ai_org()
  )
  SELECT s.org_id, s.channel_id, s.metric, s.actor_type, s.bucket_start,
         s.state, s.reasons, s.value, s.provisional, s.liveness_source
    FROM claim
   CROSS JOIN LATERAL bob.bob_cell_state(
           claim.org_id,
           ARRAY(SELECT c.id FROM bob.channels c WHERE c.org_id = claim.org_id),
           date_trunc('day', now(), claim.time_zone),
           date_bin('5 minutes', now(), TIMESTAMPTZ '1970-01-01 00:00:00+00')
             + interval '5 minutes') s
   WHERE claim.org_id IS NOT NULL
     AND s.org_id = claim.org_id;
END;

COMMENT ON FUNCTION bob.bob_ai_cell_state() IS
  'Slice 3 spec §7 (R6), docs/bobee-inference.md §6.2. Definer, owned by the '
  'migration owner: bob_cell_state for the tenant of bob.ai_org() over the '
  'current day in organizations.time_zone (F-120). Filters on it itself. '
  'EXECUTE: bob_ai_ro alone, through bob.v_ai_cell_state.';

CREATE OR REPLACE VIEW bob.v_ai_cell_state
WITH (security_invoker = false) AS
  SELECT a.org_id, a.channel_id, a.metric, a.actor_type, a.bucket_start,
         a.state, a.reasons, a.value, a.provisional, a.liveness_source,
         date_trunc('hour', a.bucket_start, o.time_zone) AS hour_start,
         to_char(date_trunc('hour', a.bucket_start, o.time_zone) AT TIME ZONE o.time_zone,
                 'YYYY-MM-DD HH24:MI') AS local_hour,
         CASE WHEN k.source = 'proj_durations' AND a.state = 'observed' THEN (
           SELECT d.sum_ms FROM bob.proj_durations d
            WHERE d.org_id = a.org_id AND d.channel_id = a.channel_id
              AND d.measure = a.metric AND d.actor_type = a.actor_type
              AND d.bucket_start = a.bucket_start) END AS duration_sum_ms
    FROM bob.bob_ai_cell_state() a
    JOIN bob.organizations o ON o.id = a.org_id
    JOIN bob.cell_catalog k ON k.metric = a.metric;

COMMENT ON VIEW bob.v_ai_cell_state IS
  'Slice 3 spec §7 (R6). BObee''s face on the cell: today''s cells of the '
  'tenant of bob.ai_org(), today being the day in organizations.time_zone '
  '(F-120), unobserved channels included as values. No display_name. For a '
  'metric read from proj_durations, value is the number of samples and '
  'duration_sum_ms the sum behind them (F-124). Granted to bob_ai_ro alone.';

COMMIT;
