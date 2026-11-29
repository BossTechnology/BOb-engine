-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4 · Migration 1 of 3 · bob.sentiment_config (U1, F-61)
--
-- Spec: docs/slice-4-sentiment.md §6. Henry decided U1 on 27 Nov: the
-- mechanical weight is one number per organization, here. NULL means no blend:
-- ORGA and MECA are shown apart. A weight of 0 is a weight (all ORGA); NULL is
-- the absence of one. The weight is read when the panel runs and is never
-- stored on a reading, so changing it re-renders history and rewrites no
-- proj_sentiment row (contract §6.2).
--
-- A tenant table under RLS on org_id, found by the tenancy suite with no new
-- code. bob_app reads, inserts and updates its own organization's row and
-- nothing else: no DELETE and no TRUNCATE (F-50 and F-58 are the lesson), and
-- no TRIGGER, REFERENCES or MAINTAIN. authenticated reads it. No other role
-- touches it. The row goes with its organization (ON DELETE CASCADE, as the
-- owner).
--
-- Schema bob only, nothing in public (F-51): on a box every migration outside
-- the install chain is pushed by bob_migrador, which holds no CREATE on public.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE bob.sentiment_config (
  org_id            UUID PRIMARY KEY REFERENCES bob.organizations (id) ON DELETE CASCADE,
  mechanical_weight NUMERIC CHECK (mechanical_weight IS NULL
                                   OR mechanical_weight BETWEEN 0 AND 1),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE bob.sentiment_config IS
  'Slice 4 spec §6 (U1, F-61). One row per organization at most. '
  'mechanical_weight is the weight of MECA in the read-time blend of ORGA and '
  'MECA, 0 to 1. NULL, or no row, means no blend. Read by bob_sentiment_panel '
  'when it runs; never copied onto a reading.';
COMMENT ON COLUMN bob.sentiment_config.mechanical_weight IS
  'NULL: no blend. 0: all ORGA. 1: all MECA. Proposed for contract 0.6 (F-61), not accepted by Federico.';

ALTER TABLE bob.sentiment_config ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org_sentiment_config" ON bob.sentiment_config FOR ALL
  TO authenticated, bob_app
  USING      (org_id = (auth.jwt() ->> 'org_id')::uuid)
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid);

REVOKE ALL ON bob.sentiment_config
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT SELECT ON bob.sentiment_config TO bob_app, authenticated;
GRANT INSERT, UPDATE ON bob.sentiment_config TO bob_app;

-- updated_at says when the weight last moved, whoever moved it.
CREATE FUNCTION bob.sentiment_config_touch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- F-58: a trigger function is executed by the trigger, never by a role. Nobody
-- but the owner holds EXECUTE on it (PUBLIC is the default grant).
REVOKE ALL ON FUNCTION bob.sentiment_config_touch()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

CREATE TRIGGER sentiment_config_touch BEFORE UPDATE ON bob.sentiment_config
  FOR EACH ROW EXECUTE FUNCTION bob.sentiment_config_touch();

COMMIT;
