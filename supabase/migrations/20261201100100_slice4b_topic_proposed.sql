-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4b · Migration 2 of 3 · proposing a topic, and the rejection row
--
-- Spec: docs/slice-4b-topics.md §6, P2 a, P8 a, P10 a, P12 a.
--
--   bob.topic_rejections         what the cap (or a retired topic) refused: a
--                                row with its reason, never an error (D-31,
--                                F-49). One row per label and reason.
--   bob.topic_register_proposed  the one SECURITY DEFINER of this slice (P2 a,
--                                F-65). EXECUTE: bob_feeder alone. Owned by
--                                whoever applies the file: bob_migrador on a
--                                box, as the hand-over leaves everything in bob.
--                                search_path is empty: every name is qualified.
--   bob.topic_rejections_prune   P12 a: rejections last seen 13 months ago go.
--                                Not run by anything until the P5 timer exists.
--   bob.topic_registry_offboard  P12 a: one organization's registry, config and
--                                rejections go.
-- The prune and the offboarding run as their caller and no role but the owner
-- may execute them, so they run as the owner: no running role gains DELETE.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE bob.topic_rejections (
  org_id        UUID        NOT NULL REFERENCES bob.organizations (id),
  id            BIGINT      GENERATED ALWAYS AS IDENTITY,
  label_norm    TEXT        NOT NULL,
  reason        TEXT        NOT NULL CHECK (reason IN
                ('cap_reached', 'cap_not_declared', 'topic_retired', 'alias_collision',
                 'label_invalid')),
  cap           INTEGER,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_count    BIGINT      NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, label_norm, reason)
);

COMMENT ON TABLE bob.topic_rejections IS
  'Slice 4b §6. A proposed label the function refused, with its reason. cap is the '
  'cap that decided (cap_reached), NULL otherwise. seen_count counts calls, not '
  'mentions: a rebuild calls again (P8 a). Count rows, never sum seen_count. '
  'Written by bob.topic_register_proposed alone; label_norm is redacted text (P9 a).';

ALTER TABLE bob.topic_rejections ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org_topic_rejections" ON bob.topic_rejections FOR SELECT TO authenticated, bob_app
  USING (org_id = (auth.jwt() ->> 'org_id')::uuid);

REVOKE ALL ON bob.topic_rejections
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT SELECT ON bob.topic_rejections TO bob_app, authenticated;

-- ── §6 · the auto-registration ──────────────────────────────────────────────
-- Returns the topic's id, or NULL with a rejection row; never an error for a
-- label (§6: one bad label must not abort the tenant's batch, nor every rebuild
-- after it). A label that is empty or longer than 120 characters once folded is
-- the row label_invalid, its label_norm cut to 120. The label is stored with
-- its whitespace collapsed, so its length is the folded length. The only error
-- is another organization than the claim's (F-22).
CREATE FUNCTION bob.topic_register_proposed(p_org uuid, p_label text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  claim_org text := coalesce(
    nullif(pg_catalog.current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'org_id';
  norm      text;
  found_id  uuid;
  found_st  text;
  the_cap   integer;
  proposed  bigint;
  why       text;
  clean     text;
BEGIN
  IF p_org IS NULL OR claim_org IS NULL OR claim_org <> p_org::text THEN
    RAISE EXCEPTION 'topic_register_proposed: the organization is not the one of the claim'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  norm := bob.topic_label_norm(p_label);
  clean := pg_catalog.btrim(pg_catalog.regexp_replace(p_label,
    '[' || pg_catalog.chr(32) || pg_catalog.chr(9) || pg_catalog.chr(10)
        || pg_catalog.chr(11) || pg_catalog.chr(12) || pg_catalog.chr(13) || ']+', ' ', 'g'), ' ');
  IF norm IS NULL OR pg_catalog.length(norm) < 1 OR pg_catalog.length(norm) > 120 THEN
    why := 'label_invalid';
  END IF;

  -- One registration per organization at a time, so two runs cannot pass the cap.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('bob.topics'), pg_catalog.hashtext(p_org::text));

  -- A known label or an active alias resolves; a retired one is refused.
  IF why IS NULL THEN
  SELECT t.id, t.state INTO found_id, found_st
    FROM bob.topics t WHERE t.org_id = p_org AND t.label_norm = norm;
  IF found_id IS NOT NULL THEN
    IF found_st <> 'retired' THEN RETURN found_id; END IF;
    why := 'topic_retired';
  ELSE
    SELECT a.topic_id, t.state INTO found_id, found_st
      FROM bob.topic_aliases a
      JOIN bob.topics t ON t.org_id = a.org_id AND t.id = a.topic_id
     WHERE a.org_id = p_org AND a.alias_norm = norm AND a.retired_at IS NULL;
    IF found_id IS NOT NULL THEN
      IF found_st <> 'retired' THEN RETURN found_id; END IF;
      why := 'alias_collision';
    END IF;
  END IF;
  END IF;

  IF why IS NULL THEN
    SELECT c.proposed_cap INTO the_cap FROM bob.topic_config c WHERE c.org_id = p_org;
    IF the_cap IS NULL THEN
      why := 'cap_not_declared';
    ELSE
      SELECT pg_catalog.count(*) INTO proposed
        FROM bob.topics t WHERE t.org_id = p_org AND t.state = 'proposed';
      IF proposed >= the_cap THEN
        why := 'cap_reached';
      ELSE
        INSERT INTO bob.topics (org_id, label, state, origin)
        VALUES (p_org, clean, 'proposed', 'drone')
        ON CONFLICT (org_id, label_norm) DO NOTHING
        RETURNING id INTO found_id;
        IF found_id IS NULL THEN
          SELECT t.id INTO found_id FROM bob.topics t WHERE t.org_id = p_org AND t.label_norm = norm;
        END IF;
        RETURN found_id;
      END IF;
    END IF;
  END IF;

  INSERT INTO bob.topic_rejections AS r (org_id, label_norm, reason, cap)
  VALUES (p_org, pg_catalog.left(coalesce(norm, ''), 120), why, CASE WHEN why = 'cap_reached' THEN the_cap END)
  ON CONFLICT (org_id, label_norm, reason) DO UPDATE
     SET seen_count = r.seen_count + 1, last_seen_at = pg_catalog.now(), cap = EXCLUDED.cap;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION bob.topic_register_proposed(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;
GRANT EXECUTE ON FUNCTION bob.topic_register_proposed(uuid, text) TO bob_feeder;

COMMENT ON FUNCTION bob.topic_register_proposed(uuid, text) IS
  'Slice 4b §6, P2 a. The feeder resolves a drone label to a topic_id: the same id '
  'for a known label or an active alias, a new proposed topic under the cap, or '
  'NULL and a rejection row. Never an error for the cap. SECURITY DEFINER, '
  'search_path empty, EXECUTE bob_feeder alone, held to the caller''s claim.';

-- ── P12 a · retention and offboarding ───────────────────────────────────────
CREATE FUNCTION bob.topic_rejections_prune() RETURNS bigint
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE n bigint;
BEGIN
  DELETE FROM bob.topic_rejections WHERE last_seen_at < now() - interval '13 months';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- The projections that will reference topics (D55) hold no cascade either; when
-- they come, their rows for the organization go before these.
CREATE FUNCTION bob.topic_registry_offboard(p_org uuid) RETURNS void
LANGUAGE sql
SET search_path = pg_catalog
BEGIN ATOMIC
  DELETE FROM bob.topic_aliases WHERE org_id = p_org;
  DELETE FROM bob.topic_rejections WHERE org_id = p_org;
  DELETE FROM bob.topics WHERE org_id = p_org;
  DELETE FROM bob.topic_config WHERE org_id = p_org;
END;

REVOKE ALL ON FUNCTION bob.topic_rejections_prune(), bob.topic_registry_offboard(uuid)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro;

COMMENT ON FUNCTION bob.topic_rejections_prune() IS
  'Slice 4b P12 a. Rejections last seen more than 13 months ago. Run by the owner; '
  'nothing schedules it until the P5 timer exists.';
COMMENT ON FUNCTION bob.topic_registry_offboard(uuid) IS
  'Slice 4b P12 a. Removes one organization''s topics, aliases, config and '
  'rejections. Run by the owner; no running role holds DELETE here.';

COMMIT;
