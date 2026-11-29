-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 4b · Migration 3 of 3 · three capabilities (P6 a, F-70)
--
-- Spec: docs/slice-4b-topics.md §8, P6 a. A channel declares whether it can
-- produce conversation topics, turn topics and terms, so that voice reads
-- «not configured» by declaration and never by its channel type (Relevo task
-- 10). Contract change, §9.1: proposed under 0.6, accepted by Henry on 29 Nov,
-- not by Federico (Documentation/contract-amendments.md, Slice 4b).
--
-- Only the CHECK: no metric of bob.cell_catalog requires these yet, and its
-- source column does not admit the topic projections, which wait for D55.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE bob.channel_capabilities
  DROP CONSTRAINT channel_capabilities_capability_check;
ALTER TABLE bob.channel_capabilities
  ADD CONSTRAINT channel_capabilities_capability_check CHECK (capability IN (
    'orga_conversation', 'meca_rum', 'response_time', 'resolution',
    'coherence', 'hallucination', 'health_latency', 'health_errors',
    'health_uptime', 'health_disconnects',
    'disambiguation', 'escalation', 'queue',
    'coverage_records',
    'topics_conversation', 'topics_turn', 'terms'));

COMMIT;
