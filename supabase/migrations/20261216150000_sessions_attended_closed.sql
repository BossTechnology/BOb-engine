-- ════════════════════════════════════════════════════════════════════════════
-- BOb-50 · M5 · Sessions in a period: conversations attended and closed (F-110)
--
-- Spec: docs/sesiones.md. Decision (Henry, 16 Dec, option B): the dashboard's
-- Sesiones for Hoy, Semana and Mes is the number of conversations attended
-- and closed in the period, «Atendidas y cerradas». A session is a
-- conversation a person or an ASA attended, never the queue; it counts once
-- even if two attended it; ARep is not counted apart. «Ahora» has no source
-- and is not answered here (no snapshot of open conversations exists).
--
-- The source today: one close per conversation. Febor's ycloud-atencion sends
-- atencion.conversacion.resuelta once per conversation, with atencion.atiende
-- (IA or ASESOR); a PBX call answered is pbx.llamada.contestada, one per call
-- (latestPbxCalls). The feeder turns each into conversation_close, outcome
-- resolved, and counts it as `resolved` for the closing actor type, in the
-- bucket of the close (proj_metric_counts).
--
-- What is counted: `resolved`, summed over every actor type that can produce
-- it (human, asa, arep) and over the channels and buckets of the period.
-- Each close is one row increment for exactly one actor type, so a
-- conversation counts once whoever closed it. `escalations` is NOT counted:
-- by the contract (§6.1) an ASA that hands off records an `escalations` and
-- the human who closes records a `resolved`, so adding both would count one
-- conversation twice. A queue abandonment is not a close and never counts.
--
-- How it is read: this is bob_cell_row_total's row for `resolved`, nothing
-- restated. Absent is not zero (D-14): a period with no observed cell has no
-- value and says why; coverage says «n of m channels». A foreign
-- organization is refused (22023) by the row total. An empty selection is
-- not_applicable, no_channels_selected (R7).
--
-- In `bob`, invoker under RLS, BEGIN ATOMIC; EXECUTE for bob_app and
-- authenticated, as bob_cell_row_total.
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

CREATE FUNCTION bob.bob_sessions(
  p_org      UUID,
  p_channels UUID[],
  p_from     TIMESTAMPTZ,
  p_to       TIMESTAMPTZ
) RETURNS TABLE (
  org_id      UUID,
  state       TEXT,
  reasons     TEXT[],
  value       NUMERIC,
  provisional BOOLEAN,
  coverage    JSONB
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = bob, public
BEGIN ATOMIC
  SELECT t.org_id, t.state, t.reasons, t.value, t.provisional, t.coverage
    FROM bob.bob_cell_row_total(p_org, p_channels, p_from, p_to) t
   WHERE t.metric = 'resolved';
END;

COMMENT ON FUNCTION bob.bob_sessions(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ) IS
  'BOb-50 M5 (F-110). Sesiones for a period: conversations attended and closed '
  'in [from, to), option B. The row total of resolved over actor types and '
  'channels; escalations are not added (one conversation, one session). Absent '
  'is not zero. No answer for «Ahora». Invoker, under RLS.';

-- Postgres hands EXECUTE on a new function to PUBLIC. Taken back, then given,
-- as bob_cell_row_total's.
REVOKE ALL ON FUNCTION bob.bob_sessions(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, bob_app, bob_feeder, bob_ai_ro, bob_evaluador;
GRANT EXECUTE ON FUNCTION bob.bob_sessions(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)
  TO bob_app, authenticated;

COMMIT;
