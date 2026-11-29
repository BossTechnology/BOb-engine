-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4 · D55 · Migration 1 of 2 · bob.sentiment_switch (D55-a)
--
-- Spec: docs/slice-4-sentiment.md §9, D55-a, the option «to change it»: the
-- switch is a per-channel row that bob_cell_state reads for its reason. D55 is
-- signed (Henry, Relevo task 14): the `sentimiento` switch is turned on only with the
-- customer's written acceptance, and the signature turns nothing on.
--
-- So the switch is OFF unless a row here says on. A channel with no row, or
-- with switched_on = false, reads ORGA and its three label failures as
-- not_configured, reason sentiment_switch_off (next migration). switched_on
-- = true needs acceptance_ref: where the written acceptance is kept (a
-- document reference, never the text, a name, an email or a phone).
--
-- The switch is what a person turned on. The auto-off when the bench has not
-- been re-run for the model in use is not this row: the relay stops labelling,
-- and its turns count as classifier_down on a cell that stays observed (D55-b),
-- where a Slice 5 threshold sees it the same day. The bench, the model and the
-- role address for the provider's notices live with the relay, not here.
--
-- A tenant table under RLS on org_id, found by the tenancy suite with no new
-- code. bob_app reads and writes its own organization's rows (SELECT, INSERT,
-- UPDATE, DELETE: a deleted row is a switch off, the default); authenticated
-- reads them. No TRUNCATE, no other role, nothing to anon or PUBLIC.
-- channel_id is checked against org_id where it is read: a row naming another
-- organization's channel turns nothing on.
--
-- Schema bob only, nothing in public (F-51): on a box this is pushed by
-- bob_migrador in `resto`. No SECURITY DEFINER.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE bob.sentiment_switch (
  org_id         UUID NOT NULL REFERENCES bob.organizations (id) ON DELETE CASCADE,
  channel_id     UUID NOT NULL REFERENCES bob.channels (id) ON DELETE CASCADE,
  switched_on    BOOLEAN NOT NULL DEFAULT false,
  acceptance_ref TEXT,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, channel_id),
  CONSTRAINT sentiment_switch_on_needs_acceptance
    CHECK (NOT switched_on OR (acceptance_ref IS NOT NULL AND btrim(acceptance_ref) <> ''))
);

COMMENT ON TABLE bob.sentiment_switch IS
  'D55-a (Slice 4 spec §9). The sentimiento switch, per channel. Off unless a '
  'row says on: no row, or switched_on = false, makes the ORGA cell and its '
  'label failures not_configured with reason sentiment_switch_off. The auto-off '
  'of a stale bench is not this row: it is classifier_down (D55-b).';
COMMENT ON COLUMN bob.sentiment_switch.acceptance_ref IS
  'Where the customer''s written acceptance is kept: a reference, never the '
  'text, a name, an email or a phone. Required to switch on.';

ALTER TABLE bob.sentiment_switch ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org_sentiment_switch" ON bob.sentiment_switch FOR ALL
  TO authenticated, bob_app
  USING      (org_id = (auth.jwt() ->> 'org_id')::uuid)
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid);

REVOKE ALL ON bob.sentiment_switch
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT SELECT ON bob.sentiment_switch TO bob_app, authenticated;
GRANT INSERT, UPDATE, DELETE ON bob.sentiment_switch TO bob_app;

-- updated_at says when the switch last moved, whoever moved it.
CREATE FUNCTION bob.sentiment_switch_touch() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- F-58: a trigger function is executed by the trigger, never by a role.
REVOKE ALL ON FUNCTION bob.sentiment_switch_touch()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

CREATE TRIGGER sentiment_switch_touch BEFORE UPDATE ON bob.sentiment_switch
  FOR EACH ROW EXECUTE FUNCTION bob.sentiment_switch_touch();

COMMIT;
