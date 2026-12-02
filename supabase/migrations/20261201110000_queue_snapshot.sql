-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · The queue snapshot (PR B, Febor, 1 Dec). [PROPOSED · Federico signs]
--
-- A PBX sends one snapshot per queue every five minutes: who waits, and how many
-- agents are logged in, free and on a call (Febor: pbx.cola.foto). Until now the
-- feeder dropped it. No table could hold it honestly:
--   - the Human «Disponibles» row is FR-20, a DISTINCT count of on-shift actors
--     from actor_shifts, which is authored intent and not liveness;
--   - the snapshot carries counts per queue and no identities, so it cannot
--     become shift rows without inventing actors;
--   - summing its free agents across queues is the FR-20 defect itself: an
--     agent in two queues counts twice.
--
-- So a ninth projection, read per queue, never totalled:
--   bob.proj_queue_snapshot   one row per (channel, queue, bucket); the latest
--                             snapshot of the bucket. Gauges, not counts: a
--                             reader never sums them across rows.
--   bob.bob_queue_state       the latest snapshot of each queue at an instant,
--                             observed when it is at most two snapshots old,
--                             else not_observed with snapshot_stale.
--
-- The feeder writes it on a channel that declares `queue` (F-29: the channel
-- has a queue). FR-20 and bob_available_state do not change.
-- contract-amendments.md, «La foto de la cola».
--
-- Version 20261201110000, not 20261201100000: release/febor-v2 already holds a
-- 20261201100000 (slice4b_topics_registry), and resto only applies versions
-- above max(bob.schema_migrations). To undo: DROP FUNCTION bob.bob_queue_state,
-- DROP TABLE bob.proj_queue_snapshot (its partitions go with it), and recreate
-- bob.proj_ensure_partition with the eight of 20261118100200 (body unchanged).
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE bob.proj_queue_snapshot (
  org_id           UUID        NOT NULL,
  channel_id       UUID        NOT NULL REFERENCES bob.channels(id),
  queue_ref        TEXT        NOT NULL
                   CHECK (length(queue_ref) BETWEEN 1 AND 128),
  bucket_start     TIMESTAMPTZ NOT NULL,
  observed_at      TIMESTAMPTZ NOT NULL,
  -- PR-10: a figure the snapshot did not carry is NULL, never 0.
  waiting          INTEGER     CHECK (waiting >= 0),
  agents_logged_in INTEGER     CHECK (agents_logged_in >= 0),
  agents_available INTEGER     CHECK (agents_available >= 0),
  agents_on_call   INTEGER     CHECK (agents_on_call >= 0),
  -- the snapshot lands in the bucket of its own instant
  CONSTRAINT proj_queue_snapshot_in_bucket
    CHECK (observed_at >= bucket_start AND observed_at < bucket_start + interval '5 minutes'),
  sealed           BOOLEAN     NOT NULL DEFAULT false,
  computed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  source_watermark TIMESTAMPTZ NOT NULL,
  feeder_version   TEXT        NOT NULL,
  CONSTRAINT proj_queue_snapshot_bucket_grain
    CHECK (extract(epoch FROM bucket_start) % 300 = 0),
  PRIMARY KEY (org_id, channel_id, queue_ref, bucket_start)
) PARTITION BY RANGE (bucket_start);

-- PR-4 and §2, as the eight.
SELECT public.bob_grant_projection('bob.proj_queue_snapshot'::regclass);
ALTER TABLE bob.proj_queue_snapshot ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_proj_queue_snapshot ON bob.proj_queue_snapshot FOR ALL
  USING (org_id = (auth.jwt() ->> 'org_id')::uuid)
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid);

-- §3 (H1): the partition function names the projections it accepts. Now nine;
-- the body is the one of 20261118100200 otherwise.
CREATE OR REPLACE FUNCTION bob.proj_ensure_partition(parent regclass, month date)
RETURNS regclass
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, bob, public
SET TimeZone = 'UTC'
AS $$
DECLARE
  nine CONSTANT oid[] := ARRAY[
    'bob.proj_metric_counts'::regclass, 'bob.proj_sentiment'::regclass,
    'bob.proj_durations'::regclass,     'bob.proj_channel_health'::regclass,
    'bob.proj_rum_signals'::regclass,   'bob.proj_actor_metrics'::regclass,
    'bob.proj_detections'::regclass,    'bob.proj_deliveries'::regclass,
    'bob.proj_queue_snapshot'::regclass]::oid[];
  parent_name text;
  child_name  text;
  child       regclass;
  lower_bound timestamptz;
  upper_bound timestamptz;
BEGIN
  IF parent IS NULL OR NOT (parent::oid = ANY (nine)) THEN
    RAISE EXCEPTION 'proj_ensure_partition: % is not one of the nine projections in schema bob',
      coalesce(parent::text, 'NULL') USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF month IS NULL OR month <> date_trunc('month', month)::date THEN
    RAISE EXCEPTION 'proj_ensure_partition: % is not the first day of a month',
      coalesce(month::text, 'NULL') USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT c.relname INTO parent_name FROM pg_class c WHERE c.oid = parent;
  child_name  := format('%s_y%sm%s', parent_name,
                        to_char(month, 'YYYY'), to_char(month, 'MM'));
  lower_bound := month::timestamp AT TIME ZONE 'UTC';
  upper_bound := (month + interval '1 month')::timestamp AT TIME ZONE 'UTC';

  PERFORM pg_advisory_xact_lock(hashtext('bob.proj_ensure_partition'),
                                hashtext(child_name));

  -- Checked, then created, under the lock above: the same effect as the IF NOT
  -- EXISTS of 20261118100200, written so the resto guard (F-51) reads a schema.
  IF to_regclass(format('bob.%I', child_name)) IS NULL THEN
    EXECUTE format('CREATE TABLE bob.%I PARTITION OF %s '
                   'FOR VALUES FROM (%L) TO (%L)',
                   child_name, parent, lower_bound, upper_bound);
  END IF;
  child := format('bob.%I', child_name)::regclass;

  IF NOT EXISTS (
    SELECT 1 FROM pg_inherits i
      JOIN pg_class c2 ON c2.oid = i.inhrelid
     WHERE i.inhrelid = child AND i.inhparent = parent
       AND pg_get_expr(c2.relpartbound, c2.oid) =
           format('FOR VALUES FROM (%L) TO (%L)', lower_bound, upper_bound)) THEN
    RAISE EXCEPTION 'proj_ensure_partition: % exists and is not the % partition of %',
      child, month, parent USING ERRCODE = 'duplicate_table';
  END IF;

  PERFORM public.bob_grant_projection(child);

  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', child);
  IF NOT EXISTS (SELECT 1 FROM pg_policy p
                  WHERE p.polrelid = child AND p.polname = 'org_' || child_name) THEN
    EXECUTE format(
      'CREATE POLICY %I ON %s FOR ALL '
      'USING (org_id = (auth.jwt() ->> ''org_id'')::uuid) '
      'WITH CHECK (org_id = (auth.jwt() ->> ''org_id'')::uuid)',
      'org_' || child_name, child);
  END IF;

  RETURN child;
END $$;

REVOKE EXECUTE ON FUNCTION bob.proj_ensure_partition(regclass, date)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.proj_ensure_partition(regclass, date) TO bob_feeder;

COMMENT ON FUNCTION bob.proj_ensure_partition(regclass, date) IS
  'Contract §3 (H1). Creates, grants and guards the month of one of the nine '
  'projections, idempotently. Refuses any other parent and any date that is '
  'not the first of a month. EXECUTE: bob_feeder alone.';

-- ── bob_queue_state ─────────────────────────────────────────────────────────
-- The latest snapshot of each queue of the selected channels at p_at, read back
-- one day at most. Observed when it is at most two snapshots (10 min) old; an
-- older one is not_observed with snapshot_stale and no figures, never its old
-- figures shown as now. One row per queue: no total, by construction.
CREATE FUNCTION bob.bob_queue_state(
  p_org      UUID,
  p_channels UUID[],
  p_at       TIMESTAMPTZ DEFAULT now()
) RETURNS TABLE (
  channel_id       UUID,
  queue_ref        TEXT,
  state            TEXT,
  reasons          TEXT[],
  observed_at      TIMESTAMPTZ,
  waiting          INTEGER,
  agents_logged_in INTEGER,
  agents_available INTEGER,
  agents_on_call   INTEGER
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  SELECT s.channel_id, s.queue_ref,
         CASE WHEN s.fresh THEN 'observed' ELSE 'not_observed' END,
         CASE WHEN s.fresh THEN ARRAY[]::text[] ELSE ARRAY['snapshot_stale'] END,
         s.observed_at,
         CASE WHEN s.fresh THEN s.waiting END,
         CASE WHEN s.fresh THEN s.agents_logged_in END,
         CASE WHEN s.fresh THEN s.agents_available END,
         CASE WHEN s.fresh THEN s.agents_on_call END
    FROM (SELECT DISTINCT ON (q.channel_id, q.queue_ref)
                 q.channel_id, q.queue_ref, q.observed_at, q.waiting,
                 q.agents_logged_in, q.agents_available, q.agents_on_call,
                 q.observed_at > p_at - interval '10 minutes' AS fresh
            FROM bob.proj_queue_snapshot q
           WHERE q.org_id = p_org
             AND q.channel_id = ANY (p_channels)
             AND q.observed_at <= p_at
             AND q.bucket_start > p_at - interval '1 day'
           ORDER BY q.channel_id, q.queue_ref, q.observed_at DESC) s
   ORDER BY s.channel_id, s.queue_ref;
END;

REVOKE ALL ON FUNCTION bob.bob_queue_state(UUID, UUID[], TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.bob_queue_state(UUID, UUID[], TIMESTAMPTZ)
  TO bob_app, authenticated;

COMMENT ON FUNCTION bob.bob_queue_state(UUID, UUID[], TIMESTAMPTZ) IS
  'The latest queue snapshot of each queue, per queue and never totalled. '
  'Observed up to 10 min old, else not_observed with snapshot_stale. INVOKER, '
  'under RLS. Not FR-20: the Human availability row does not read it.';

COMMIT;
