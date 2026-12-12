-- BOb-39 · BObee in the base: bob.ai_org() and the seal.
-- docs/bobee-inference.md §6.1 (BQ-2, F-80). Built off: nothing here gives
-- bob_ai_ro a login; that is the provisioning step of §6.3, another card's.
--
-- WHY. bob.bob_ai_cell_state() read its tenant from auth.jwt(), which prefers
-- the singular claim (request.jwt.claim) and accepts a plural claim left on the
-- session by an earlier transaction. A pooled connection that kept one, or a
-- singular that was set, would read another tenant. The base now defends
-- itself instead of trusting the service to set the claim right.
--
-- THE SEAL. bob.ai_tx_seal() names the transaction in progress: its start
-- (transaction_timestamp(), as epoch seconds, so TimeZone and DateStyle do not
-- change the text) and the backend's pid. The service calls it inside its own
-- transaction and puts it in the claim as bob_tx (§5). A claim sealed by
-- another transaction carries that transaction's seal and is refused.
--
-- bob.ai_org() returns the plural claim's org_id only when the singular claim
-- is empty or unset, the plural claim carries bob_tx, and bob_tx is this
-- transaction's seal. Otherwise NULL: no rows, never an error the model could
-- read. A malformed org_id is NULL too; a claim that is not JSON at all raises,
-- as it would in auth.jwt(), and no one but the service writes it.
--
-- WHAT THE SEAL DOES NOT COVER. Whoever holds bob_ai_ro's password can set a
-- sealed claim for any tenant: the base cannot know who wrote the claim. The
-- seal closes what can happen without bad faith, a session claim left on a
-- pooled connection and a singular left set (§6, BI-1, BS-1).
--
-- PRIVILEGES. bob.ai_org() is a definer, and only its owner executes it: the
-- definer functions behind the v_ai_* views, owned by the same owner, call it.
-- bob.ai_tx_seal() runs as its caller and bob_ai_ro executes it, to seal the
-- claim. Both live in `bob` with BEGIN ATOMIC bodies, so the bob-alone restore
-- creates them from the dump and pg_depend records what they read (F-47).

BEGIN;

CREATE FUNCTION bob.ai_tx_seal()
RETURNS TEXT
LANGUAGE sql STABLE
SET search_path = bob, pg_catalog
BEGIN ATOMIC
  SELECT extract(epoch FROM transaction_timestamp())::text || '/' || pg_backend_pid()::text;
END;

COMMENT ON FUNCTION bob.ai_tx_seal() IS
  'docs/bobee-inference.md §6.1. The seal of the transaction in progress: its '
  'start and the backend pid, as text. The service puts it in the claim as '
  'bob_tx; bob.ai_org() refuses any other. EXECUTE: bob_ai_ro.';

CREATE FUNCTION bob.ai_org()
RETURNS UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = bob, pg_catalog
BEGIN ATOMIC
  WITH c AS (
    SELECT nullif(current_setting('request.jwt.claim', true), '') AS singular,
           nullif(current_setting('request.jwt.claims', true), '')::jsonb AS plural
  )
  SELECT CASE
           WHEN c.singular IS NOT NULL THEN NULL
           WHEN (c.plural ->> 'bob_tx') IS DISTINCT FROM bob.ai_tx_seal() THEN NULL
           WHEN (c.plural ->> 'org_id')
                  ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
             THEN (c.plural ->> 'org_id')::uuid
         END
    FROM c;
END;

COMMENT ON FUNCTION bob.ai_org() IS
  'docs/bobee-inference.md §6.1 (BQ-2, F-80). The tenant of a BObee read: the '
  'plural claim''s org_id, only when the singular claim is empty and bob_tx is '
  'this transaction''s seal (bob.ai_tx_seal()). Otherwise NULL. Definer; '
  'EXECUTE for its owner alone, through the functions behind the v_ai_* views.';

-- Postgres hands EXECUTE on a new function to PUBLIC. Taken back from every
-- role by name, so a default added later does not widen it, then given.
REVOKE ALL ON FUNCTION bob.ai_org(), bob.ai_tx_seal()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;

GRANT EXECUTE ON FUNCTION bob.ai_tx_seal() TO bob_ai_ro;

COMMIT;
