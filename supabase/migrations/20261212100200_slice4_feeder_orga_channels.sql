-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4 · the sentiment producer · the second key (BOb-46, T-6)
--
-- docs/slice-4-sentiment-producer.md §4.3, SQ-4. A source switched on needs
-- two keys: the relay's switch in relay.conf and the channel's
-- orga_conversation capability, which bob_app writes (ADR 0002, D55-a). The
-- relay reads the second key here at the start of every cycle and sends only
-- the turns of channels that hold both.
--
-- F-21's pattern, as bob.v_feeder_channel_map: a definer view, so bob_feeder
-- reads across tenants without a grant on bob.channel_capabilities. Two
-- columns and nothing else: the relay needs no more to decide. SELECT for
-- bob_feeder alone.
--
-- F-99. channel_capabilities checks org_id against the claim and channel_id
-- against bob.channels, each on its own, so tenant A can write a row naming
-- tenant B's channel. The join on (id, org_id) keeps such a row out: only a
-- channel's own organization switches on its second key.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE VIEW bob.v_feeder_orga_channels
WITH (security_invoker = false) AS
  SELECT cc.org_id,
         cc.channel_id
    FROM bob.channel_capabilities cc
    JOIN bob.channels c ON c.id = cc.channel_id AND c.org_id = cc.org_id
   WHERE cc.capability = 'orga_conversation';

COMMENT ON VIEW bob.v_feeder_orga_channels IS
  'Producer spec §4.3 (SQ-4). The second key: the channels that declare '
  'orga_conversation, as (org_id, channel_id). The relay sends a channel''s '
  'turns only when relay.conf switches it on and it appears here. Definer view '
  '(F-21): readable by bob_feeder alone, across tenants.';

REVOKE ALL ON bob.v_feeder_orga_channels
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_ai_ro, bob_evaluador;
GRANT SELECT ON bob.v_feeder_orga_channels TO bob_feeder;

COMMIT;
