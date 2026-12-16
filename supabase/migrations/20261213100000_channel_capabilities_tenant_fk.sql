-- ════════════════════════════════════════════════════════════════════════════
-- F-99 · bob.channel_capabilities ties the channel to its organization.
--
-- The table had single-column foreign keys to organizations and to channels,
-- and its policy compares org_id with the claim and nothing else. So bob_app
-- under tenant A's claim could write (A, a channel of B, 'orga_conversation'),
-- and v_feeder_channel_map, which matches capabilities by channel_id alone,
-- published A's declaration as B's channel's.
--
-- The fix is the composite key 20261121140000 already gave member_refs_seen:
-- (channel_id, org_id) references bob.channels (id, org_id). A foreign key
-- binds every role, owner and migrations included; a policy binds only the
-- roles RLS applies to.
--
-- Existing rows. A crossed row already in the table is not deleted: the
-- migration stops and names it, and the operator decides what it was.
--
-- v_feeder_channel_map matches by (channel_id, org_id) too. With the key in
-- place it changes no result; it says what the view relies on.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── Existing crossed rows: fail, do not delete ──────────────────────────────
DO $$
DECLARE
  n       int;
  example record;
BEGIN
  SELECT count(*) INTO n
    FROM bob.channel_capabilities cc
    JOIN bob.channels c ON c.id = cc.channel_id
   WHERE c.org_id <> cc.org_id;

  IF n > 0 THEN
    SELECT cc.org_id, cc.channel_id, c.org_id AS channel_org, cc.capability
      INTO example
      FROM bob.channel_capabilities cc
      JOIN bob.channels c ON c.id = cc.channel_id
     WHERE c.org_id <> cc.org_id
     ORDER BY cc.org_id, cc.channel_id, cc.capability
     LIMIT 1;

    RAISE EXCEPTION 'F-99: bob.channel_capabilities holds % row(s) declaring a capability on another organization''s channel', n
      USING DETAIL = format('First: org_id %s, channel_id %s (channel of org %s), capability %s.',
                            example.org_id, example.channel_id, example.channel_org, example.capability),
            HINT = 'Nothing was changed. Decide what each row was, delete or correct it, and run the migration again.';
  END IF;
END $$;

-- ── The composite key ───────────────────────────────────────────────────────
ALTER TABLE bob.channel_capabilities
  DROP CONSTRAINT channel_capabilities_channel_id_fkey;

ALTER TABLE bob.channel_capabilities
  ADD CONSTRAINT channel_capabilities_channel_id_org_id_fkey
  FOREIGN KEY (channel_id, org_id) REFERENCES bob.channels (id, org_id) ON DELETE CASCADE;

-- ── v_feeder_channel_map matches the pair ───────────────────────────────────
CREATE OR REPLACE VIEW bob.v_feeder_channel_map
WITH (security_invoker = false) AS
  SELECT c.id AS channel_id,
         c.org_id,
         o.slug AS tenant_slug,
         c.source_key,
         c.lag_seconds,
         c.adapter_kind,
         c.idle_bound_seconds,
         ARRAY(SELECT cc.capability FROM bob.channel_capabilities cc
                WHERE cc.channel_id = c.id AND cc.org_id = c.org_id
                ORDER BY cc.capability) AS capabilities,
         ARRAY(SELECT m.actor_type FROM bob.channel_actor_mix m
                WHERE m.channel_id = c.id AND m.present
                ORDER BY m.actor_type) AS actor_types
    FROM bob.channels c
    JOIN bob.organizations o ON o.id = c.org_id;

-- CREATE OR REPLACE keeps the grants; restated so the file says who reads it.
REVOKE ALL ON bob.v_feeder_channel_map
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_ai_ro;
GRANT SELECT ON bob.v_feeder_channel_map TO bob_feeder;

COMMIT;
