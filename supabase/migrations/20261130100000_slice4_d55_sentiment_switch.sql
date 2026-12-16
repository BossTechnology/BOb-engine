-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4 · D55 · Migration 1 of 2 · bob.sentiment_switch (D55-a)
--
-- Spec: docs/slice-4-sentiment.md §9, D55-a, the option «to change it»: the
-- switch is a per-channel row that bob_cell_state reads for its reason. D55 is
-- signed (Henry, Relevo task 14): the `sentimiento` switch is turned on only with
-- the customer's written acceptance, and the signature turns nothing on.
--
-- So the switch is OFF unless a row here says on. A channel with no row, or
-- with switched_on = false, reads ORGA and its three label failures as
-- not_configured, reason sentiment_switch_off (next migration).
--
-- Turning it on (review of #84, M2):
--   - only an admin: bob_app writes under its organization's claim AND the
--     claim's app_role = 'admin', the role the access-token hook copies from
--     bob.users.role (20260829120000). A viewer's claim, or a claim with no
--     app_role, writes nothing;
--   - who and when: changed_by is the claim's `sub` and changed_at the time,
--     both stamped by the trigger, never taken from the statement. On needs a
--     changed_by (CHECK): a write with no person behind it cannot switch on;
--   - acceptance_ref is where the written acceptance is kept (a document
--     reference, never the text, a name, an email or a phone), at least 8
--     characters once trimmed, and required to switch on.
-- Turning it off is always allowed to an admin, by UPDATE or DELETE: off is the
-- default. A DELETE leaves no record of who; an UPDATE does.
--
-- The channel must be the row's organization's (review of #84, Low 5). The
-- foreign key is on bob.channels(id), as everywhere in `bob`, so on its own it
-- would answer «no such channel» for an id that does not exist and accept or
-- refuse otherwise: a way to probe another organization's channel ids. The
-- trigger checks (org_id, channel_id) first and refuses both cases with the
-- same SQLSTATE and the same words. No constraint is added to bob.channels.
--
-- Who reads what (review of #84, Low 6): authenticated reads only org_id,
-- channel_id, switched_on and changed_at, which bob_cell_state needs, as
-- column grants. acceptance_ref and changed_by are bob_app's, the role
-- bob-web's server runs as.
--
-- Not yet the relay's (review of #84, M1, pendiente de confirmación de
-- Henry): today this row only hides labels. The relay that sends text to the
-- provider does not exist in this repository and reads nothing here; when it
-- is built it MUST read this row and send nothing for a channel that is off,
-- so the switch has one owner.
--
-- The auto-off when the bench has not been re-run for the model in use is not
-- this row: its turns count as classifier_down on a cell that stays observed
-- (D55-b), where a Slice 5 threshold sees it the same day.
--
-- Schema bob only, nothing in public (F-51): on a box this is pushed by
-- bob_migrador in `resto`. No SECURITY DEFINER. Nothing to anon or PUBLIC.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE bob.sentiment_switch (
  org_id         UUID NOT NULL REFERENCES bob.organizations (id) ON DELETE CASCADE,
  channel_id     UUID NOT NULL REFERENCES bob.channels (id) ON DELETE CASCADE,
  switched_on    BOOLEAN NOT NULL DEFAULT false,
  acceptance_ref TEXT,
  changed_by     UUID,
  changed_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, channel_id),
  CONSTRAINT sentiment_switch_acceptance_ref_length
    CHECK (acceptance_ref IS NULL OR length(btrim(acceptance_ref)) >= 8),
  CONSTRAINT sentiment_switch_on_needs_acceptance
    CHECK (NOT switched_on OR acceptance_ref IS NOT NULL),
  CONSTRAINT sentiment_switch_on_needs_who
    CHECK (NOT switched_on OR changed_by IS NOT NULL)
);

COMMENT ON TABLE bob.sentiment_switch IS
  'D55-a (Slice 4 spec §9, §14). The sentimiento switch, per channel. Off unless '
  'a row says on: no row, or switched_on = false, makes the ORGA cell and its '
  'label failures not_configured with reason sentiment_switch_off. Written by an '
  'admin only. The auto-off of a stale bench is not this row: it is '
  'classifier_down (D55-b). The future relay must read it (M1, pending Henry).';
COMMENT ON COLUMN bob.sentiment_switch.acceptance_ref IS
  'Where the customer''s written acceptance is kept: a reference of 8 characters '
  'or more, never the text, a name, an email or a phone. Required to switch on.';
COMMENT ON COLUMN bob.sentiment_switch.changed_by IS
  'The sub of the claim that last wrote the row, stamped by the trigger.';

ALTER TABLE bob.sentiment_switch ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org_sentiment_switch_read" ON bob.sentiment_switch FOR SELECT
  TO authenticated, bob_app
  USING (org_id = (auth.jwt() ->> 'org_id')::uuid);

CREATE POLICY "admin_sentiment_switch_insert" ON bob.sentiment_switch FOR INSERT
  TO bob_app
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid
              AND (auth.jwt() ->> 'app_role') = 'admin');

CREATE POLICY "admin_sentiment_switch_update" ON bob.sentiment_switch FOR UPDATE
  TO bob_app
  USING      (org_id = (auth.jwt() ->> 'org_id')::uuid
              AND (auth.jwt() ->> 'app_role') = 'admin')
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid
              AND (auth.jwt() ->> 'app_role') = 'admin');

CREATE POLICY "admin_sentiment_switch_delete" ON bob.sentiment_switch FOR DELETE
  TO bob_app
  USING (org_id = (auth.jwt() ->> 'org_id')::uuid
         AND (auth.jwt() ->> 'app_role') = 'admin');

REVOKE ALL ON bob.sentiment_switch
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON bob.sentiment_switch TO bob_app;
GRANT SELECT (org_id, channel_id, switched_on, changed_at) ON bob.sentiment_switch TO authenticated;

-- The channel is the row's organization's; who and when.
CREATE FUNCTION bob.sentiment_switch_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM bob.channels c
                  WHERE c.id = NEW.channel_id AND c.org_id = NEW.org_id) THEN
    RAISE EXCEPTION 'sentiment_switch: the channel is not a channel of this organization'
      USING ERRCODE = '23503';
  END IF;
  -- The claim as auth.jwt() reads it, without calling it: a function body is
  -- resolved as the caller, and bob_app holds no USAGE on schema auth (a
  -- policy's auth.jwt() is bound when the policy is created, so it needs none).
  NEW.changed_by := nullif(
    coalesce(nullif(current_setting('request.jwt.claim', true), ''),
             current_setting('request.jwt.claims', true))::jsonb ->> 'sub', '')::uuid;
  NEW.changed_at := now();
  RETURN NEW;
END $$;

-- F-58: a trigger function is executed by the trigger, never by a role.
REVOKE ALL ON FUNCTION bob.sentiment_switch_stamp()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

CREATE TRIGGER sentiment_switch_stamp BEFORE INSERT OR UPDATE ON bob.sentiment_switch
  FOR EACH ROW EXECUTE FUNCTION bob.sentiment_switch_stamp();

COMMIT;
