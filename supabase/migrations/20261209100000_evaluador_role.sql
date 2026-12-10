BEGIN;
-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · bob_evaluador, the role the timer runs bob_evaluate as (ADR 0004).
--
-- Slice 5 §9 left open who runs bob.bob_evaluate. ADR 0004 (7 Dec) answers: a
-- systemd timer on the box (scripts/caja/bob-evaluar.timer), every 60 s, as a
-- role of its own. Henry, 9 Dec:
--   - the role is bob_evaluador: NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
--     NOCREATEROLE NOREPLICATION, CONNECTION LIMIT 1. On a box the alta of Bzzz
--     creates it (bob.conf, ROLES=…); in CI, supabase/provision/alta-ci.sql;
--   - it holds USAGE on schema bob and EXECUTE on bob.bob_evaluate(uuid), and
--     nothing else: no table, no other function (bob_evaluate_at moves the
--     clock), no membership, no default privilege. bob_evaluate is SECURITY
--     DEFINER, so the timer never holds the owner's credential (P5 §3.4);
--   - P5 §6.3 «three roles, no more» becomes four, the fourth bounded so.
--     Guarded by scripts/box-checks.mjs (bobRolesFindings, evaluadorFindings),
--     which the box check runs too.
--
-- Fail closed. Where the role is missing and whoever runs this may create
-- roles (CI and a local stack, as postgres), it is created. On a box resto
-- runs this as bob_migrador, which is NOCREATEROLE: if the alta did not create
-- the role, this raises and nothing is granted or recorded. A role that exists
-- with an attribute it must not have also raises: nothing is granted to it.
--
-- resto, not the install chain (install-chain.sha256 is frozen and signed).
-- To undo: REVOKE EXECUTE ON FUNCTION bob.bob_evaluate(uuid) FROM
-- bob_evaluador; REVOKE USAGE ON SCHEMA bob FROM bob_evaluador; and, where this
-- created it, DROP ROLE bob_evaluador.
-- contract-amendments.md, «bob_evaluador: el cuarto rol (ADR 0004)».
-- ════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE r pg_roles;
BEGIN
  SELECT * INTO r FROM pg_roles WHERE rolname = 'bob_evaluador';
  IF NOT FOUND THEN
    IF NOT (SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = current_user) THEN
      RAISE EXCEPTION 'bob_evaluador does not exist, and % cannot create it: on a box the alta creates it (bob.conf, ROLES=…). Nothing granted', current_user
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    CREATE ROLE bob_evaluador NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 1;
    -- Only where it is created here: COMMENT ON ROLE needs CREATEROLE.
    COMMENT ON ROLE bob_evaluador IS 'The timer that runs bob.bob_evaluate(org) every 60 s (ADR 0004). USAGE on bob and EXECUTE on bob.bob_evaluate(uuid), nothing else.';
  ELSIF r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication THEN
    RAISE EXCEPTION 'bob_evaluador exists with an attribute it must not have (SUPERUSER, BYPASSRLS, CREATEDB, CREATEROLE or REPLICATION): nothing granted'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA bob TO bob_evaluador;
GRANT EXECUTE ON FUNCTION bob.bob_evaluate(uuid) TO bob_evaluador;
COMMIT;
