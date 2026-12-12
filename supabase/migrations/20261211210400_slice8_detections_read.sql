-- ════════════════════════════════════════════════════════════════════════════
-- BOb v1 · Slice 8 phase 1 · Migration 5 of 6 · Flink's detections, shown
--
-- Spec: docs/slice-8-anomalies-autobotz.md §6 (A6). Contract §6.7.
--
-- Named rules are BOb's and alert through the cycle; unnamed patterns are
-- Flink's and arrive in proj_detections. In phase 1 a detection is shown, not
-- evaluated: no alert_log row, no response, no intention. Nothing in the
-- detector reads proj_detections (a guard reads pg_depend).
--
-- bob_detections(org, channels[], from, to) returns the detections of the
-- frame with source = 'flink', beside the cycle's alerts. One with channel_id
-- NULL is organization-wide and is returned under any channel filter.
--
-- ABSENT IS NOT "NONE". With no evidence that the source was live up to the
-- frame's end, it returns one row with reason detections_source_absent, not
-- an empty set a screen would paint as "no anomalies". Today the only
-- evidence is a detection row's own source_watermark at or past the frame's
-- end, so a connected but quiet Flink reads as absent until it emits. Closing
-- that needs a liveness signal from Federico's side (a per-tenant run row, as
-- member_refs_runs is for refs); it goes to him with the amendment.
--
-- BOb writes acted_upon nowhere in phase 1. SQL-standard body, invoker, under
-- RLS, in `bob` (F-51).
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_detections(
  p_org      uuid,
  p_channels uuid[],
  p_from     timestamptz,
  p_to       timestamptz
) RETURNS TABLE (
  org_id            uuid,
  source            text,
  detection_id      text,
  channel_id        uuid,
  detection         text,
  detected_at       timestamptz,
  confidence        numeric,
  infra_evidence    jsonb,
  business_evidence jsonb,
  correlation_id    text,
  source_watermark  timestamptz,
  reasons           text[]
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, pg_temp
BEGIN ATOMIC
  SELECT d.org_id, 'flink', d.detection_id, d.channel_id, d.detection, d.detected_at,
         d.confidence, d.infra_evidence, d.business_evidence, d.correlation_id,
         d.source_watermark, ARRAY[]::text[]
    FROM bob.proj_detections d
   WHERE d.org_id = p_org
     AND d.detected_at >= p_from AND d.detected_at < p_to
     AND (d.channel_id IS NULL OR d.channel_id = ANY (p_channels))
  UNION ALL
  SELECT p_org, 'flink', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
         (SELECT max(w.source_watermark) FROM bob.proj_detections w WHERE w.org_id = p_org),
         ARRAY['detections_source_absent']
   WHERE NOT EXISTS (SELECT 1 FROM bob.proj_detections w
                      WHERE w.org_id = p_org AND w.source_watermark >= p_to);
END;

COMMENT ON FUNCTION bob.bob_detections(uuid, uuid[], timestamptz, timestamptz) IS
  'Slice 8 spec §6. Flink''s detections of the frame, shown and never evaluated '
  '(source = flink). With no detection watermark at or past the frame''s end, one '
  'row with detections_source_absent: absent is not "none".';

REVOKE ALL ON FUNCTION bob.bob_detections(uuid, uuid[], timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;
GRANT EXECUTE ON FUNCTION bob.bob_detections(uuid, uuid[], timestamptz, timestamptz)
  TO bob_app, authenticated;

COMMIT;
