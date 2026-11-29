-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4b · Migration 1 of 3 · the topic registry
--
-- Spec: docs/slice-4b-topics.md §5, §6 (topic_config), §7, with Henry's answers
-- of 29 Nov (P1 a, P2 a, P3 b, P4 c, P5 a, P6 a, P7 a, P8 a, P9 a, P10 a,
-- P11 a, P12 a). The part that does not wait for D55 (§11): no projection here.
--
--   bob.topic_label_norm  the fold, IMMUTABLE, without unaccent (P7 a).
--   bob.topics            the registry: proposed, registered, retired. Never
--                         DELETE; a topic is retired. organizations does not
--                         cascade here (P12 a: the offboarding does it).
--   bob.topic_aliases     one active alias per organization; none equal to
--                         another topic's label, and the other way round.
--   bob.topic_config      the cap of proposed topics (P10 a: NULL is not
--                         declared) and the term minimum (P11 a).
--
-- The version of the term list (§7) is the sum of list_changes over an
-- organization's topics and aliases, bob.topic_term_list_version(org). Each
-- row's list_changes is moved by one, by an invoker trigger, whenever the row
-- enters or leaves the drone's list: a topic into or out of registered, an
-- alias created, retired or changing exact. No role writes it, the owner
-- included. The spec put the counter in topic_config behind a definer
-- trigger; P2 a allows one definer in this slice and it is
-- topic_register_proposed, so the version is derived instead. It moves by one
-- per change, as §7 asks.
--
-- Every function here runs as its caller. Trigger functions are executed by
-- their trigger and by no role (F-58). Schema bob only (F-51): applied as
-- bob_migrador in the resto.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

-- ── P7 a · the fold ─────────────────────────────────────────────────────────
-- The accented letters, upper and lower case, to their base letter; then lower
-- case; then runs of ASCII whitespace to one space, trimmed. ñ is a letter of
-- its own and only changes case. The map is translated before lower(), so the
-- fold of these letters does not depend on the database's locale. The
-- feeder's copy is feeder/terms.mjs, compared with this one on a shared list.
CREATE FUNCTION bob.topic_label_norm(label text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = pg_catalog
RETURN pg_catalog.btrim(
  pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.translate(label,
      'áàâäãåéèêëíìîïóòôöõúùûüçýÿÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÇÝÑ',
      'aaaaaaeeeeiiiiooooouuuucyyaaaaaaeeeeiiiiooooouuuucyñ')),
    '[' || pg_catalog.chr(32) || pg_catalog.chr(9) || pg_catalog.chr(10)
        || pg_catalog.chr(11) || pg_catalog.chr(12) || pg_catalog.chr(13) || ']+',
    ' ', 'g'),
  ' ');

-- Executed by whoever writes a label: bob_app, and the owner through the
-- definer. Not PUBLIC.
REVOKE ALL ON FUNCTION bob.topic_label_norm(text)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.topic_label_norm(text) TO bob_app;

COMMENT ON FUNCTION bob.topic_label_norm(text) IS
  'Slice 4b §5.1, P7 a. Folds case, accents and spaces, nothing else; no unaccent. '
  'The drone and the feeder fold the same way (feeder/terms.mjs).';

-- ── §5.1 · topics ───────────────────────────────────────────────────────────
CREATE TABLE bob.topics (
  org_id        UUID        NOT NULL REFERENCES bob.organizations (id),
  id            UUID        NOT NULL DEFAULT gen_random_uuid(),
  label         TEXT        NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  label_norm    TEXT        GENERATED ALWAYS AS (bob.topic_label_norm(label)) STORED,
  state         TEXT        NOT NULL DEFAULT 'proposed'
                CHECK (state IN ('proposed', 'registered', 'retired')),
  origin        TEXT        NOT NULL CHECK (origin IN ('drone', 'person')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  registered_at TIMESTAMPTZ,
  registered_by UUID,
  retired_at    TIMESTAMPTZ,
  retired_by    UUID,
  list_changes  BIGINT      NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, label_norm),
  CHECK (length(label_norm) >= 1)
);

COMMENT ON TABLE bob.topics IS
  'Slice 4b §5. The topic registry, per organization. proposed: written by '
  'bob.topic_register_proposed (the drone''s label, redacted, P9 a), counted, no '
  'threshold. registered: signed by a person. retired: new mentions are refused. '
  'Never deleted by a running role; the offboarding is bob.topic_registry_offboard.';
COMMENT ON COLUMN bob.topics.list_changes IS
  'How many times this topic entered or left the drone''s list (registered). '
  'Set by the trigger only. Summed by bob.topic_term_list_version.';

-- ── §5.3 · topic_aliases ────────────────────────────────────────────────────
CREATE TABLE bob.topic_aliases (
  org_id       UUID        NOT NULL,
  id           BIGINT      GENERATED ALWAYS AS IDENTITY,
  topic_id     UUID        NOT NULL,
  alias        TEXT        NOT NULL CHECK (length(alias) BETWEEN 1 AND 120),
  alias_norm   TEXT        GENERATED ALWAYS AS (bob.topic_label_norm(alias)) STORED,
  exact        BOOLEAN     NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  retired_at   TIMESTAMPTZ,
  list_changes BIGINT      NOT NULL DEFAULT 0,
  FOREIGN KEY (org_id, topic_id) REFERENCES bob.topics (org_id, id),
  PRIMARY KEY (org_id, id),
  CHECK (length(alias_norm) >= 1)
);
CREATE UNIQUE INDEX topic_aliases_active
  ON bob.topic_aliases (org_id, alias_norm) WHERE retired_at IS NULL;

COMMENT ON TABLE bob.topic_aliases IS
  'Slice 4b §5.3. exact has no default: whoever adds an alias says it. One active '
  'alias per organization; a retired one may be added again. An alias never '
  'equals another topic''s label.';

-- ── §6 · topic_config ───────────────────────────────────────────────────────
-- P11 a: term_min_count is the one place the term minimum is set. Henry gave
-- the value on 29 Nov: 5. It is this column's default, so a row written without
-- it carries 5. An organization with no row has no minimum declared, and then
-- no term is written (feeder/terms.mjs). A different value for one
-- organization is an UPDATE of its row; a different value for all is a
-- migration that changes this default.
CREATE TABLE bob.topic_config (
  org_id         UUID        PRIMARY KEY REFERENCES bob.organizations (id),
  proposed_cap   INTEGER     CHECK (proposed_cap IS NULL OR proposed_cap >= 0),
  term_min_count INTEGER     DEFAULT 5
                 CHECK (term_min_count IS NULL OR term_min_count >= 1),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE bob.topic_config IS
  'Slice 4b §6. One row per organization at most. proposed_cap NULL, or no row: '
  'not declared, every new proposed topic is refused (P10 a); 0 is a cap.';
COMMENT ON COLUMN bob.topic_config.term_min_count IS
  'P11 a. The least count a term needs to be written, per bucket. Default 5 '
  '(Henry, 29 Nov). NULL, or no row: not declared, no term is written.';

-- ── RLS and grants ──────────────────────────────────────────────────────────
ALTER TABLE bob.topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE bob.topic_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE bob.topic_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "org_topics" ON bob.topics FOR ALL TO authenticated, bob_app
  USING      (org_id = (auth.jwt() ->> 'org_id')::uuid)
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid);
CREATE POLICY "org_topic_aliases" ON bob.topic_aliases FOR ALL TO authenticated, bob_app
  USING      (org_id = (auth.jwt() ->> 'org_id')::uuid)
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid);
CREATE POLICY "org_topic_config" ON bob.topic_config FOR ALL TO authenticated, bob_app
  USING      (org_id = (auth.jwt() ->> 'org_id')::uuid)
  WITH CHECK (org_id = (auth.jwt() ->> 'org_id')::uuid);

REVOKE ALL ON bob.topics, bob.topic_aliases, bob.topic_config
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT SELECT ON bob.topics, bob.topic_aliases, bob.topic_config TO bob_app, authenticated;
-- By column: the stamps, the generated keys and list_changes are the trigger's.
GRANT INSERT (org_id, label, origin, state) ON bob.topics TO bob_app;
GRANT UPDATE (state) ON bob.topics TO bob_app;
GRANT INSERT (org_id, topic_id, alias, exact) ON bob.topic_aliases TO bob_app;
GRANT UPDATE (exact, retired_at) ON bob.topic_aliases TO bob_app;
GRANT INSERT (org_id, proposed_cap, term_min_count) ON bob.topic_config TO bob_app;
GRANT UPDATE (proposed_cap, term_min_count) ON bob.topic_config TO bob_app;

-- ── Triggers ────────────────────────────────────────────────────────────────
-- §5.2 transitions, §5.3 collisions, §7 list_changes. One lock per
-- organization, the one topic_register_proposed takes, so that a label and
-- an alias written at once cannot both pass the collision check.
CREATE FUNCTION bob.topics_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  norm text := bob.topic_label_norm(NEW.label);
  owner_name name;
  -- The claim's subject, for the stamps; NULL when there is none.
  sub text := coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'sub';
  who uuid := CASE WHEN sub ~ '^[0-9a-fA-F-]{36}$' THEN sub::uuid END;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('bob.topics'), hashtext(NEW.org_id::text));
  IF TG_OP = 'INSERT' THEN
    IF NEW.list_changes <> 0 THEN
      RAISE EXCEPTION 'topics: list_changes is set by the trigger' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.state = 'retired' THEN
      RAISE EXCEPTION 'topics: a topic is not born retired' USING ERRCODE = 'check_violation';
    END IF;
    -- A person registers; only the function proposes, as the owner (P2 a).
    IF (NEW.state = 'proposed') <> (NEW.origin = 'drone') THEN
      RAISE EXCEPTION 'topics: a drone label is proposed and a person''s is registered'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT pg_get_userbyid(c.relowner) INTO owner_name FROM pg_class c WHERE c.oid = TG_RELID;
    IF NEW.state = 'proposed' AND current_user <> owner_name THEN
      RAISE EXCEPTION 'topics: a proposed topic is written by bob.topic_register_proposed alone'
        USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM bob.topic_aliases a
                WHERE a.org_id = NEW.org_id AND a.alias_norm = norm AND a.retired_at IS NULL) THEN
      RAISE EXCEPTION 'topics: % is an active alias of another topic', norm USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := now();
    NEW.registered_at := CASE WHEN NEW.state = 'registered' THEN now() END;
    NEW.registered_by := CASE WHEN NEW.state = 'registered' THEN who END;
    NEW.retired_at := NULL;
    NEW.retired_by := NULL;
    NEW.list_changes := CASE WHEN NEW.state = 'registered' THEN 1 ELSE 0 END;
    RETURN NEW;
  END IF;

  IF NEW.list_changes IS DISTINCT FROM OLD.list_changes THEN
    RAISE EXCEPTION 'topics: list_changes is set by the trigger' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.label IS DISTINCT FROM OLD.label OR NEW.org_id IS DISTINCT FROM OLD.org_id
     OR NEW.id IS DISTINCT FROM OLD.id OR NEW.origin IS DISTINCT FROM OLD.origin THEN
    RAISE EXCEPTION 'topics: the label, the origin and the keys do not change; register another topic and retire this one'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_at := OLD.created_at;
  NEW.registered_at := OLD.registered_at;
  NEW.registered_by := OLD.registered_by;
  NEW.retired_at := OLD.retired_at;
  NEW.retired_by := OLD.retired_by;
  IF NEW.state = OLD.state THEN
    RETURN NEW;
  END IF;
  IF NEW.state = 'proposed' THEN
    RAISE EXCEPTION 'topics: nothing goes back to proposed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.state = 'registered' THEN
    NEW.registered_at := now();
    NEW.registered_by := who;
    NEW.retired_at := NULL;
    NEW.retired_by := NULL;
    NEW.list_changes := OLD.list_changes + 1;
  ELSE
    NEW.retired_at := now();
    NEW.retired_by := who;
    NEW.list_changes := OLD.list_changes + CASE WHEN OLD.state = 'registered' THEN 1 ELSE 0 END;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION bob.topic_aliases_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  norm text := bob.topic_label_norm(NEW.alias);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('bob.topics'), hashtext(NEW.org_id::text));
  IF TG_OP = 'INSERT' THEN
    IF NEW.list_changes <> 0 THEN
      RAISE EXCEPTION 'topic_aliases: list_changes is set by the trigger' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.retired_at IS NOT NULL THEN
      RAISE EXCEPTION 'topic_aliases: an alias is not born retired' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM bob.topics t
                WHERE t.org_id = NEW.org_id AND t.label_norm = norm AND t.id <> NEW.topic_id) THEN
      RAISE EXCEPTION 'topic_aliases: % is the label of another topic', norm USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := now();
    NEW.list_changes := 1;
    RETURN NEW;
  END IF;

  IF NEW.list_changes IS DISTINCT FROM OLD.list_changes THEN
    RAISE EXCEPTION 'topic_aliases: list_changes is set by the trigger' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.alias IS DISTINCT FROM OLD.alias OR NEW.topic_id IS DISTINCT FROM OLD.topic_id
     OR NEW.org_id IS DISTINCT FROM OLD.org_id OR NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'topic_aliases: the alias and its topic do not change; retire it and add another'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    RAISE EXCEPTION 'topic_aliases: a retired alias stays retired; add it again'
      USING ERRCODE = 'check_violation';
  END IF;
  NEW.created_at := OLD.created_at;
  IF OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN
    NEW.retired_at := now();
  END IF;
  NEW.list_changes := OLD.list_changes
    + CASE WHEN NEW.exact IS DISTINCT FROM OLD.exact THEN 1 ELSE 0 END
    + CASE WHEN OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN 1 ELSE 0 END;
  RETURN NEW;
END $$;

CREATE FUNCTION bob.topic_config_touch() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

REVOKE ALL ON FUNCTION bob.topics_guard(), bob.topic_aliases_guard(), bob.topic_config_touch()
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

CREATE TRIGGER topics_guard BEFORE INSERT OR UPDATE ON bob.topics
  FOR EACH ROW EXECUTE FUNCTION bob.topics_guard();
CREATE TRIGGER topic_aliases_guard BEFORE INSERT OR UPDATE ON bob.topic_aliases
  FOR EACH ROW EXECUTE FUNCTION bob.topic_aliases_guard();
CREATE TRIGGER topic_config_touch BEFORE INSERT OR UPDATE ON bob.topic_config
  FOR EACH ROW EXECUTE FUNCTION bob.topic_config_touch();

-- ── §7 · the version of the term list ───────────────────────────────────────
-- Invoker, under RLS: an organization reads its own version; another's reads 0.
CREATE FUNCTION bob.topic_term_list_version(p_org uuid) RETURNS bigint
LANGUAGE sql STABLE
SET search_path = pg_catalog
BEGIN ATOMIC
  SELECT coalesce((SELECT sum(t.list_changes) FROM bob.topics t WHERE t.org_id = p_org), 0)
       + coalesce((SELECT sum(a.list_changes) FROM bob.topic_aliases a WHERE a.org_id = p_org), 0);
END;

REVOKE ALL ON FUNCTION bob.topic_term_list_version(uuid)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.topic_term_list_version(uuid) TO bob_app, authenticated;

COMMENT ON FUNCTION bob.topic_term_list_version(uuid) IS
  'Slice 4b §7. The version of the organization''s term list: one more with each '
  'topic entering or leaving registered and each alias created, retired or '
  'changing exact. Stamped by the drone on what it counted (D55).';

COMMIT;
