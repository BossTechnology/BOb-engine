-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 8 phase 1 · Migration 6 of 6 · Only non-mutative actions leave
-- the outbox (AutoBotz phase 1)
--
-- Spec: docs/slice-8-anomalies-autobotz.md §7 (A7, A8, A9, A12), ADR 0004. An
-- intention for a binding with mutative = false may be drained to a
-- transmitter; one for a mutative binding is written awaiting_approval and
-- waits for a person. Closes F-73: since Slice 6 the drain never looked at
-- mutative.
--
--   1. outbound_queue.mutative: the ruling the intention was admitted under,
--      set by admission from the binding, never by the writer. Added DEFAULT
--      true and the default dropped, so every intention that existed before
--      counts as mutative. A backfill by UPDATE is refused by the transition,
--      and false would launder F-73's rows.
--   2. Admission writes a mutative binding's intention awaiting_approval.
--   3. The transition refuses queued -> drained when the intention or its
--      binding is mutative, or the binding is disabled or its verification is
--      not 'ok'; mutative joins the columns that never change.
--   4. bob.bob_outbox_drain returns only intentions that pass those tests. The
--      one in public is left as it is: it cannot be replaced from here, and
--      the transition makes it raise on any intention it may not drain (F-85).
--   5. The ruling is not the application's: bob_app and authenticated lose
--      UPDATE on autobotz.mutative, a change of mutative sends the binding back
--      to unverified (RS-32), and only the owner records a verification.
--
-- Consumer impact: a mutative binding without requires_approval now writes
-- awaiting_approval (F-73); the transmitter calls bob.bob_outbox_drain; the
-- Verify button in Bob-New stops working until it goes through the operator.
--
-- In schema bob, not public (F-51), pushed by bob_migrador. Two REVOKEs touch
-- grants made by the install chain's owner (F-86): on a box the owner makes
-- them first, in the alta (supabase/provision/alta-ci.sql in CI). The checks
-- below raise if they were not made, so the migration fails closed.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── 1 · the ruling on the intention ────────────────────────────────────────
ALTER TABLE bob.outbound_queue ADD COLUMN mutative boolean NOT NULL DEFAULT true;
ALTER TABLE bob.outbound_queue ALTER COLUMN mutative DROP DEFAULT;

COMMENT ON COLUMN bob.outbound_queue.mutative IS
  'The binding''s mutative at admission, set by admission and never changed. '
  'On rows written before 20261211210500 (drained and suppressed included) '
  'true means unknown, treated as mutative.';

-- F-73's rows: written queued for a mutative binding before this migration.
-- They stay, since an intention is immutable and nothing deletes one, and
-- nothing drains them now.
DO $$
DECLARE stuck text;
BEGIN
  SELECT string_agg(format('%s (binding %s, %s)', q.id, q.autobotz_id, q.created_at),
                    ', ' ORDER BY q.created_at)
    INTO stuck
    FROM bob.outbound_queue q JOIN bob.autobotz b ON b.id = q.autobotz_id
   WHERE q.state = 'queued' AND b.mutative;
  IF stuck IS NOT NULL THEN
    RAISE NOTICE 'Intentions written queued for a mutative binding before phase 1, '
      'which will not be drained: %', stuck;
  END IF;
END $$;

-- ── 5 · the ruling on the binding is not the application's ────────────────
REVOKE UPDATE (mutative) ON bob.autobotz FROM bob_app, authenticated;

-- >>> mutative-grant
DO $$
DECLARE holders text;
BEGIN
  SELECT string_agg(r, ', ' ORDER BY r) INTO holders
    FROM unnest(ARRAY['bob_app', 'authenticated']) r
   WHERE has_column_privilege(r, 'bob.autobotz', 'mutative', 'UPDATE');
  IF holders IS NOT NULL THEN
    RAISE EXCEPTION 'Still able to UPDATE bob.autobotz.mutative: %. The grant was made '
      'by another grantor, who must revoke it', holders;
  END IF;
END $$;
-- <<< mutative-grant

-- Every holder but the owner, discovered from the function's ACL. The
-- function is found where it is: in public where the install chain left it
-- (lab-02, model-01), in bob where 20261121195000 moved it (Febor's B6, a box
-- installed from the empty base). BOb-49, F-101.
DO $$
DECLARE
  f regprocedure := coalesce(
    to_regprocedure('public.bob_autobotz_record_verification(uuid,boolean,text)'),
    to_regprocedure('bob.bob_autobotz_record_verification(uuid,boolean,text)'));
  r record;
BEGIN
  IF f IS NULL THEN
    RAISE EXCEPTION 'bob_autobotz_record_verification(uuid, boolean, text) is in neither public nor bob';
  END IF;
  FOR r IN
    SELECT DISTINCT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE quote_ident(g.rolname) END AS who
      FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      LEFT JOIN pg_roles g ON g.oid = a.grantee
     WHERE p.oid = f
       AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %s', f, r.who);
  END LOOP;
END $$;

-- >>> record-verification
DO $$
DECLARE
  f regprocedure := coalesce(
    to_regprocedure('public.bob_autobotz_record_verification(uuid,boolean,text)'),
    to_regprocedure('bob.bob_autobotz_record_verification(uuid,boolean,text)'));
  holders text;
BEGIN
  IF f IS NULL THEN
    RAISE EXCEPTION 'bob_autobotz_record_verification(uuid, boolean, text) is in neither public nor bob';
  END IF;
  SELECT string_agg(coalesce(g.rolname, 'PUBLIC'), ', ' ORDER BY coalesce(g.rolname, 'PUBLIC')) INTO holders
    FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    LEFT JOIN pg_roles g ON g.oid = a.grantee
   WHERE p.oid = f
     AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE';
  IF holders IS NOT NULL THEN
    RAISE EXCEPTION 'Still able to execute %: %. '
      'Verifying is the owner''s (A12); the grant must be revoked by its grantor', f, holders;
  END IF;
END $$;
-- <<< record-verification

-- RS-32, with mutative: a binding whose ruling changes is no longer verified.
CREATE FUNCTION bob.bob_autobotz_invalidate_on_change()
RETURNS trigger LANGUAGE plpgsql
SET search_path = bob, public
AS $$
BEGIN
  IF (NEW.type, NEW.provider, NEW.reference, NEW.binding, NEW.mutative)
     IS DISTINCT FROM (OLD.type, OLD.provider, OLD.reference, OLD.binding, OLD.mutative) THEN
    NEW.verify_state := 'unverified';
    NEW.verified_at  := NULL;
    NEW.verify_msg   := 'The binding changed, so its verification no longer applies';
  END IF;
  RETURN NEW;
END $$;

REVOKE EXECUTE ON FUNCTION bob.bob_autobotz_invalidate_on_change()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;

DROP TRIGGER trg_autobotz_invalidate_on_change ON bob.autobotz;
CREATE TRIGGER trg_autobotz_invalidate_on_change
  BEFORE UPDATE ON bob.autobotz
  FOR EACH ROW EXECUTE FUNCTION bob.bob_autobotz_invalidate_on_change();

-- ── 2 · admission ──────────────────────────────────────────────────────────
-- Slice 5's, with the ruling recorded and a mutative binding sent to approval.
CREATE OR REPLACE FUNCTION bob.bob_outbox_admit()
RETURNS trigger LANGUAGE plpgsql
SET search_path = bob, public
AS $$
DECLARE
  r bob.response_rules;
  b bob.autobotz;
  n bigint;
  v text;
  why text;
BEGIN
  IF NEW.state IS DISTINCT FROM 'queued' OR NEW.drained_at IS NOT NULL
     OR NEW.suppressed_reason IS NOT NULL THEN
    RAISE EXCEPTION 'An intention is written queued. BOb decides whether it waits for '
      'approval or is suppressed, and only the drain marks one drained'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_at := clock_timestamp();

  SELECT * INTO r FROM bob.response_rules
   WHERE id = NEW.response_rule_id AND org_id = NEW.org_id;
  IF NOT FOUND OR r.type <> 'action' THEN
    RAISE EXCEPTION 'An intention comes from an Action response of its own organization; '
      '% is not one', NEW.response_rule_id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.autobotz_id IS NULL THEN
    NEW.autobotz_id := r.autobotz_id;
  ELSIF NEW.autobotz_id <> r.autobotz_id THEN
    RAISE EXCEPTION 'The intention names AutoBotz binding %, but its Action response '
      'attaches %', NEW.autobotz_id, r.autobotz_id USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO b FROM bob.autobotz
   WHERE id = NEW.autobotz_id AND org_id = NEW.org_id FOR UPDATE;
  IF b.mutative AND b.rate_limit_per_hour IS NULL AND b.invocation_cap_daily IS NULL THEN
    RAISE EXCEPTION 'AutoBotz binding % changes the real world and declares no limit',
      b.id USING ERRCODE = 'check_violation';
  END IF;

  -- The ruling it is admitted under, whatever the writer said.
  NEW.mutative := b.mutative;

  -- From here on, a refusal is a row with its reason, in this order.
  IF NOT b.enabled THEN
    why := 'binding_disabled';
  END IF;

  IF why IS NULL THEN
    v := public.bob_autobotz_state(b.verify_state, b.verified_at, clock_timestamp());
    IF v IS DISTINCT FROM 'ok' THEN
      why := 'binding_' || coalesce(v, 'unverified');
    END IF;
  END IF;

  IF why IS NULL AND b.rate_limit_per_hour IS NOT NULL THEN
    SELECT count(*) INTO n FROM bob.outbound_queue
     WHERE autobotz_id = b.id AND state <> 'suppressed'
       AND created_at > clock_timestamp() - interval '1 hour';
    IF n >= b.rate_limit_per_hour THEN why := 'rate_limit_per_hour'; END IF;
  END IF;
  IF why IS NULL AND b.invocation_cap_daily IS NOT NULL THEN
    SELECT count(*) INTO n FROM bob.outbound_queue
     WHERE autobotz_id = b.id AND state <> 'suppressed'
       AND created_at > clock_timestamp() - interval '24 hours';
    IF n >= b.invocation_cap_daily THEN why := 'invocation_cap_daily'; END IF;
  END IF;
  IF why IS NULL AND b.concurrency_limit IS NOT NULL THEN
    SELECT count(*) INTO n FROM bob.outbound_queue
     WHERE autobotz_id = b.id AND state = 'queued';
    IF n >= b.concurrency_limit THEN why := 'concurrency_limit'; END IF;
  END IF;

  IF why IS NOT NULL THEN
    NEW.state := 'suppressed';
    NEW.suppressed_reason := why;
  ELSIF b.mutative OR b.requires_approval THEN
    NEW.state := 'awaiting_approval';
  END IF;
  RETURN NEW;
END $$;

-- ── 3 · the transition, the one place that cannot be bypassed ─────────────
CREATE FUNCTION bob.bob_outbox_transition()
RETURNS trigger LANGUAGE plpgsql
SET search_path = bob, public
AS $$
DECLARE b bob.autobotz;
BEGIN
  IF OLD.state = 'queued' AND NEW.state = 'drained'
     AND (NEW.id, NEW.org_id, NEW.response_rule_id, NEW.autobotz_id, NEW.alert_log_id,
          NEW.idempotency_key, NEW.correlation_id, NEW.created_at, NEW.mutative)
         IS NOT DISTINCT FROM
         (OLD.id, OLD.org_id, OLD.response_rule_id, OLD.autobotz_id, OLD.alert_log_id,
          OLD.idempotency_key, OLD.correlation_id, OLD.created_at, OLD.mutative) THEN
    IF OLD.mutative THEN
      RAISE EXCEPTION 'Intention % was admitted for a mutative binding, and waits for a person',
        OLD.id USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO b FROM bob.autobotz WHERE id = OLD.autobotz_id AND org_id = OLD.org_id;
    IF NOT FOUND OR b.mutative OR NOT b.enabled
       OR public.bob_autobotz_state(b.verify_state, b.verified_at, clock_timestamp())
          IS DISTINCT FROM 'ok' THEN
      RAISE EXCEPTION 'Intention % cannot be drained: its binding is now mutative, disabled, '
        'or not verified and fresh', OLD.id USING ERRCODE = 'check_violation';
    END IF;
    NEW.drained_at := clock_timestamp();
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'An intention moves once, from queued to drained, and is otherwise '
    'immutable. It is %, and was asked to become %', OLD.state, NEW.state
    USING ERRCODE = 'check_violation';
END $$;

REVOKE EXECUTE ON FUNCTION bob.bob_outbox_transition()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;

DROP TRIGGER trg_outbox_transition ON bob.outbound_queue;
CREATE TRIGGER trg_outbox_transition
  BEFORE UPDATE ON bob.outbound_queue
  FOR EACH ROW EXECUTE FUNCTION bob.bob_outbox_transition();

-- ── 4 · the drain (A8, A9) ─────────────────────────────────────────────────
-- What the transition would refuse stays queued and is not returned. Runs as
-- bob_app under one organization's claim, as in Slice 6.
CREATE FUNCTION bob.bob_outbox_drain(p_limit integer DEFAULT 100)
RETURNS SETOF bob.outbound_queue LANGUAGE sql
SET search_path = bob, public
AS $$
  UPDATE bob.outbound_queue q
     SET state = 'drained'
   WHERE q.id IN (SELECT o.id
                    FROM bob.outbound_queue o
                    JOIN bob.autobotz b ON b.id = o.autobotz_id AND b.org_id = o.org_id
                   WHERE o.state = 'queued' AND NOT o.mutative
                     AND NOT b.mutative AND b.enabled
                     AND public.bob_autobotz_state(b.verify_state, b.verified_at,
                                                   clock_timestamp()) = 'ok'
                   ORDER BY o.created_at, o.id
                   LIMIT p_limit
                   FOR UPDATE OF o SKIP LOCKED)
  RETURNING q.*
$$;

COMMENT ON FUNCTION bob.bob_outbox_drain(integer) IS
  'The outbox drain since Slice 8 phase 1: queued intentions admitted non-mutative, '
  'whose binding is still non-mutative, enabled, verified and fresh. The rest stay '
  'queued. Replaces public.bob_outbox_drain (F-85).';

REVOKE EXECUTE ON FUNCTION bob.bob_outbox_drain(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION bob.bob_outbox_drain(integer) TO bob_app;

COMMIT;
