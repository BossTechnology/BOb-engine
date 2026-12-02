// The feeder's own event mapping (§8.6 says metric_id is resolved through it).
// Which business event is which kind, and which attribute values the
// projections accept. Kept apart from the feeder so the rules read as a table.

// D47: the member ref travels in attributes, never in entity_id.
export const MEMBER_REF = 'miembro.id'

// §6.2: the five ORGA states.
export const LABEL_STATES = new Set(['s0', 's1', 's2', 's3', 's4'])

// §6.1: the two failures the classifier reports itself. The third absence,
// label_missing, is never reported: the feeder writes it at seal (§4.1, C2).
export const LABEL_FAILURES = new Set(['abstained', 'classifier_down'])

// §6.1: what a close means. v1 reads `resolved` as closed without escalation.
export const CLOSE_METRIC = { resolved: 'resolved', escalated: 'escalations' }

// ── F-28, F-38 · the observed zero, written at seal (Slice 3 spec §5) ───────
// For each metric the feeder can write a zero for: the projection, the
// capability that must be declared, and the actor types that can produce it.
// The feeder reads two views and cannot see bob.cell_catalog, so it carries
// this copy; tests/slice3-cell-state.test.mjs compares it with the catalog,
// both ways. The label failures are not here: §4.1 writes their zeros, and
// F-28 does not touch them.
//
// `capability: null` means the metric has no capability of its own, only a
// precondition (abandoned, §9.2). `degenerate` metrics belong to the
// conversation: `user` only, whatever the mix says (F-38).
const ALL = ['user', 'asa', 'human', 'arep']
export const ZERO_RULES = {
  resolved:             { table: 'proj_metric_counts', capability: 'resolution',     actors: ['asa', 'human', 'arep'] },
  abandoned:            { table: 'proj_metric_counts', capability: null,             actors: ALL },
  disambiguation:       { table: 'proj_metric_counts', capability: 'disambiguation', actors: ['asa', 'human', 'arep'] },
  escalations:          { table: 'proj_metric_counts', capability: 'escalation',     actors: ['asa', 'human', 'arep'] },
  hallucinations:       { table: 'proj_metric_counts', capability: 'hallucination',  actors: ALL },
  abandoned_in_queue:   { table: 'proj_metric_counts', capability: 'queue',          actors: ['user'], degenerate: true },
  response_time:        { table: 'proj_durations',     capability: 'response_time',  actors: ALL },
  interaction_duration: { table: 'proj_durations',     capability: 'resolution',     actors: ['user'], degenerate: true },
}

// F-28 · the zero is written only for a metric the feeder counts. A zero for
// a metric with no counting path would be a zero nobody observed: an
// abandonment the feeder cannot see would still read as "observed, none".
// The reference feeder counts resolved and escalations at the close, response
// time from the turns, and interaction duration at the close. It has no idle
// detection, no disambiguation event and no queue event, so abandoned,
// disambiguation and abandoned_in_queue get no row at all and render
// not_observed. A metric joins this set in the same change that gives it a
// counting path; tests/slice3-cell-state.test.mjs sees each one counted above
// zero from the fixture, and no row for the others. 3.7 owes the same rule.
//
// abandoned_in_queue joined on 1 Dec with its counting path: the queue_abandon
// kind, which today only the Febor PBX vocabulary produces (below).
export const MEASURED = new Set(['resolved', 'escalations', 'response_time', 'interaction_duration',
  'abandoned_in_queue'])

// F-28, corrected · the closed list of metrics whose measurement has a
// precondition beyond the capability. A metric that gains one joins it in the
// same change; the guard compares it with the catalog's `precondition`.
//   ground_truth   hallucinations: no zero, ever. The feeder cannot see whether
//                  a ground truth exists (D-29) through its two views.
//   idle_bound     abandoned: no row while idle_bound_seconds is NULL (§9.2).
export const ZERO_PRECONDITIONS = {
  hallucinations: 'ground_truth',
  abandoned: 'idle_bound',
}

// The kinds of event that are an interaction's activity: a bucket that has one
// has traffic (F-28's first source of liveness).
// A queue abandonment is a customer's attempt that nobody answered: activity too.
export const TRAFFIC_KINDS = new Set(['customer_turn', 'business_turn', 'close', 'queue_abandon'])

// ── The Febor vocabulary: connector names translated before kindOf ──────────
// The connectors of the Febor box (pbx, ycloud, ycloud-atencion; Bzzz
// conectores/fuentes/*.json) write their own event names into
// bzzz.business_events, untranslated. translate() rewrites the ones in this
// table into the native event the feeder already reads; every other name,
// native or unknown, passes through untouched, and an unknown one is still
// 'other'. The mapping is semantic and proposed for review: each row says what
// it claims.
//
//   name                                  kind           what it claims
//   whatsapp.inbound_message.received     customer_turn  a customer wrote (YCloud type)
//   whatsapp.mensaje.recibido             customer_turn  the same, under the ycloud mapping's own name
//   whatsapp.message.updated  (sent)      business_turn  the business sent a message; delivered, read
//                                                        and failed are the same message again: other
//   whatsapp.estado.sent                  business_turn  the same, under the ycloud mapping's own name
//                                                        both sends human (Henry, 1 Dec); WhatsApp turns
//                                                        pair by contact (miembro.id), see THREAD_FROM
//   atencion.conversacion.resuelta        close          resolved; atencion.atiende IA -> asa, ASESOR -> human
//                                                        (actor.ref = <source_key>:atencion.asesor.id); without
//                                                        atiende: human when atencion.ultimo.asesor is present, else asa
//   pbx.llamada.contestada                close          resolved, human (actor.ref = <source_key>:pbx.agente.id);
//                                                        pbx.espera_s -> response_time (human),
//                                                        pbx.conversacion_s -> interaction_duration (user)
//   business.failed  (pbx.llamada.resultado queue_abandon  abandoned_in_queue, user: the customer called
//                     = abandonada|expirada)               and nobody answered (Henry, 1 Dec)
//   pbx.llamada.exitwithkey               queue_abandon  the customer left the queue with a key
//   pbx.llamada.exitempty                 queue_abandon  the queue ran out of agents
//
// The pbx connector emits ONE event per call (Bzzz nucleo/mapeo.py: the name
// is business.failed for abandonada and expirada, pbx.llamada.<resultado>
// otherwise), with the result in pbx.llamada.resultado either way. But the
// third party can re-send a call id with another result, so latestPbxCalls()
// (below) keeps one event per call before translate() sees it.
//
// Left out, so 'other': business.failed without a PBX abandonment result (a
// failed WhatsApp message, an unanswered conversation, the canary;
// proj_deliveries holds BOb's own outbound attempts, not those),
// pbx.llamada.busy, .failed and .desconocido (technical or unclear: a question
// for Henry), every other pbx.llamada.<resultado> and
// atencion.conversacion.<resultado>, and any WhatsApp status other than sent.
export const MAPPED_FROM = 'bob.mapped_from'

// Measurements a connector made itself, in ms, carried on a translated close
// (Henry, 1 Dec: the PBX wait is the human agent's response time, and the
// conversation length is the interaction duration). The feeder uses them in
// place of the times it cannot see. Only a positive number is a measurement:
// an empty, 0 or malformed value writes nothing (a 0 nobody measured).
export const MEASURED_RESPONSE_MS = 'bob.response_ms'
export const MEASURED_DURATION_MS = 'bob.duration_ms'
// Review of #92: more than 24 h is not a measurement (M1: 20 digits would
// overflow the BIGINT sum and roll back the tenant's run), and the check is
// made after rounding (B1: 0.0001 s is 0 ms, not a measurement).
export const MAX_MEASURED_MS = 86_400_000
export const validMs = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= MAX_MEASURED_MS ? v : undefined
const seconds = (v) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : NaN)
  return Number.isFinite(n) ? validMs(Math.round(n * 1000)) : undefined
}
// Both keys always set, so a raw bob.response_ms or bob.duration_ms from the
// connector never survives the translation (B2).
const measured = (a) => ({
  [MEASURED_RESPONSE_MS]: seconds(a['pbx.espera_s']),
  [MEASURED_DURATION_MS]: seconds(a['pbx.conversacion_s']),
})

// WhatsApp has no conversation id: ycloud correlates each event by its wamid,
// one per MESSAGE. Both collections carry miembro.id, from the customer's
// phone. A row with `thread: true` moves the correlation to that contact
// (the miembro.id itself), so an inbound and the next send to the same contact meet
// on one channel; the wamid stays in THREAD_FROM. Without miembro.id the
// event keeps its wamid and pairs with nothing. It is a contact thread, not
// an invented conversation.
export const THREAD_FROM = 'bob.correlation_from'

// Review of #92, M2: a contact thread waits at most 24 h. A send answers the
// unanswered messages of the 24 h before it, from the oldest of them; older
// ones are dropped. The answer depends only on [send - 24 h, send], which the
// feeder's default 24 h of context (DEFAULT_CONTEXT_SECONDS) always reads, so
// every rebuild of a window gives the same figure. Native turns keep their
// rule (no limit).
export const THREAD_MAX_WAIT_MS = 86_400_000

const present = (v) => v !== undefined && v !== null && v !== '' && v !== 'null'
const businessTurn = (row) => ({ event_name: 'turn',
  attributes: row.actorType ? { side: 'business', 'actor.type': row.actorType } : { side: 'business' } })

// atencion.atiende, trimmed and case-blind: IA is the AI (asa), ASESOR a human.
export const ATTENDED_BY = { IA: 'asa', ASESOR: 'human' }
export const attentionActor = (a) => {
  const v = a['atencion.atiende']
  const by = typeof v === 'string' ? ATTENDED_BY[v.trim().toUpperCase()] : undefined
  return by ?? (present(a['atencion.ultimo.asesor']) ? 'human' : 'asa')
}

export const FEBOR_VOCABULARY = [
  { name: 'whatsapp.inbound_message.received', kind: 'customer_turn', thread: true,
    to: () => ({ event_name: 'turn', attributes: { side: 'customer' } }) },
  { name: 'whatsapp.mensaje.recibido', kind: 'customer_turn', thread: true,
    to: () => ({ event_name: 'turn', attributes: { side: 'customer' } }) },
  // actorType: who sent it. Unknown for WhatsApp (the status does not say IA or
  // advisor), so null: the turn writes no response time and is counted as
  // untypedTurns. Setting 'asa' or 'human' here is the one-line decision.
  // Henry, 1 Dec, morning: "Sin atribuir por ahora" (null). Changed by Henry
  // the same afternoon: every Febor WhatsApp send is a human's.
  { name: 'whatsapp.message.updated', kind: 'business_turn', when: 'whatsapp.estado = sent', actorType: 'human',
    thread: true, to: (a, row) => a['whatsapp.estado'] === 'sent' ? businessTurn(row) : null },
  { name: 'whatsapp.estado.sent', kind: 'business_turn', actorType: 'human', thread: true,
    to: (a, row) => businessTurn(row) },
  // Who closed it: atencion.atiende (IA or ASESOR) decides (Henry, 2 Dec). In
  // Febor every close carries atencion.ultimo.asesor and atencion.asesor.id,
  // also the ones the AI closed, so the mark alone sent all of them to human.
  // Without atiende, or with another value, the earlier rule stands.
  { name: 'atencion.conversacion.resuelta', kind: 'close',
    to: (a) => attentionActor(a) === 'human'
      ? { event_name: 'conversation_close',
        attributes: { outcome: 'resolved', 'actor.type': 'human', 'actor.ref': a['atencion.asesor.id'] } }
      : { event_name: 'conversation_close', attributes: { outcome: 'resolved', 'actor.type': 'asa' } } },
  { name: 'pbx.llamada.contestada', kind: 'close',
    to: (a) => ({ event_name: 'conversation_close',
      attributes: { outcome: 'resolved', 'actor.type': 'human', 'actor.ref': a['pbx.agente.id'], ...measured(a) } }) },
]
const QUEUE_ABANDON = { event_name: 'queue_abandoned', attributes: {} }

// The native queue snapshot: the queue and four gauges. A gauge is a whole
// number from 0 to 1 000 000, as a number or its digits; anything else is
// undefined (written NULL), never 0. Every key is always set, so a raw value
// of the same name never survives the translation.
export const QUEUE = {
  ref: 'queue.ref', waiting: 'queue.waiting', loggedIn: 'queue.agents.logged_in',
  available: 'queue.agents.available', onCall: 'queue.agents.on_call',
}
const MAX_GAUGE = 1_000_000
// The CHECK of proj_queue_snapshot.queue_ref: 1 to 128 characters, counted as
// length() counts them (code points, not UTF-16 units). A longer name would fail
// the insert and, with it, the tenant's whole transaction: no snapshot instead.
const MAX_QUEUE_REF = 128
export const queueRef = (v) => {
  if (!present(v) || !(typeof v === 'string' || Number.isFinite(v))) return undefined
  const s = String(v)
  // Postgres text holds no NUL (22021): it would fail the insert the same way.
  if (s.includes('\u0000')) return undefined
  return [...s].length <= MAX_QUEUE_REF ? s : undefined
}
export const gauge = (v) => {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && /^[0-9]{1,7}$/.test(v) ? Number(v) : NaN)
  return Number.isInteger(n) && n >= 0 && n <= MAX_GAUGE ? n : undefined
}
const PBX_ABANDONED = new Set(['abandonada', 'expirada'])
FEBOR_VOCABULARY.push(
  { name: 'business.failed', kind: 'queue_abandon', when: 'pbx.llamada.resultado in (abandonada, expirada)',
    to: (a) => PBX_ABANDONED.has(a['pbx.llamada.resultado']) ? QUEUE_ABANDON : null },
  { name: 'pbx.llamada.exitwithkey', kind: 'queue_abandon', to: () => QUEUE_ABANDON },
  { name: 'pbx.llamada.exitempty', kind: 'queue_abandon', to: () => QUEUE_ABANDON },
  // PR B: one snapshot per queue every 5 min, into proj_queue_snapshot (per
  // queue, never totalled). No queue name, or one over 128 characters, no
  // snapshot.
  { name: 'pbx.cola.foto', kind: 'queue_snapshot',
    to: (a) => queueRef(a['pbx.cola']) !== undefined ? { event_name: 'queue_snapshot', attributes: {
      [QUEUE.ref]: queueRef(a['pbx.cola']),
      [QUEUE.waiting]: gauge(a['pbx.cola.en_espera']),
      [QUEUE.loggedIn]: gauge(a['pbx.agentes.con_sesion']),
      [QUEUE.available]: gauge(a['pbx.agentes.disponibles']),
      [QUEUE.onCall]: gauge(a['pbx.agentes.en_llamada']),
    } } : null },
)
const VOCABULARY = new Map(FEBOR_VOCABULARY.map((r) => [r.name, r]))

// A new event, never the one given: the raw attributes stay, the translated
// ones are added on top, and MAPPED_FROM keeps the connector's name.
export function translate(e) {
  const row = VOCABULARY.get(e.event_name)
  if (!row) return e
  const raw = e.attributes ?? {}
  const to = row.to(raw, row)
  if (!to) return e
  const attributes = { ...raw, ...to.attributes, [MAPPED_FROM]: e.event_name }
  // §7.2: a human's ref is `<source_key>:<external id>`, the namespace from
  // the event's own source_key (= channels.source_key), never typed. No id on
  // the event, no ref: it is counted as translatedWithoutRef.
  if ('actor.ref' in to.attributes) {
    const id = to.attributes['actor.ref']
    attributes['actor.ref'] = present(id) ? `${e.source_key}:${id}` : undefined
  }
  if (row.thread && present(raw[MEMBER_REF])) {
    return { ...e, event_name: to.event_name, correlation_id: raw[MEMBER_REF],
      attributes: { ...attributes, [THREAD_FROM]: e.correlation_id } }
  }
  return { ...e, event_name: to.event_name, attributes }
}

export function kindOf(e) {
  switch (e.event_name) {
    case 'turn':
      return e.attributes?.side === 'customer' ? 'customer_turn' : 'business_turn'
    case 'orga_label': return 'label'
    case 'conversation_close': return 'close'
    case 'detection': return 'detection'
    case 'delivery_attempt': return 'delivery'
    // §6.4, §5: an uptime probe emitting on a timer, the second source of
    // liveness (F-28). attributes: uptime_seconds, observed_seconds.
    case 'uptime_probe': return 'probe'
    // The feeder's own name for a customer who left the queue unanswered
    // (abandoned_in_queue, §9.2, O3). No connector sends it: translate()
    // produces it from the Febor PBX vocabulary.
    case 'queue_abandoned': return 'queue_abandon'
    // A queue's state at an instant (proj_queue_snapshot). Produced from the
    // Febor pbx.cola.foto; attributes: QUEUE.
    case 'queue_snapshot': return 'queue_snapshot'
    default: return 'other'
  }
}

// ── One PBX call, one count ─────────────────────────────────────────────────
// A Febor PBX call is identified by its correlation_id (the call's linkedid)
// on its source, and its result travels in pbx.llamada.resultado. The third
// party can re-send the same call with another result (abandonada, then
// contestada); counted as events, that call would land in abandoned_in_queue
// AND resolved. Like Bzzz alerts 23 and 24, the last result to arrive wins.
//
// A PBX call event: it carries pbx.llamada.resultado, is not one of
// NOT_A_CALL_RESULT, and has a correlation_id. Native events and the other
// Febor sources carry no such attribute and are never touched.
//
// "Last to arrive": ingested_at when both events carry it (the Vecinos truth
// store passes it through), else event_time, else the order of the input.
export const PBX_RESULT = 'pbx.llamada.resultado'
export const NOT_A_CALL_RESULT = new Set(['pbx.llamada.transcrita', 'pbx.cola.foto'])

const isPbxCall = (e) => present(e.attributes?.[PBX_RESULT]) &&
  !NOT_A_CALL_RESULT.has(e.event_name) && present(e.correlation_id)

function arrivedLater(a, b) {   // a, b: { e, i }
  if (a.e.ingested_at && b.e.ingested_at) {
    const d = Date.parse(a.e.ingested_at) - Date.parse(b.e.ingested_at)
    if (d !== 0) return d > 0
  }
  const d = Date.parse(a.e.event_time) - Date.parse(b.e.event_time)
  if (d !== 0) return d > 0
  return a.i > b.i
}

// Returns the events in their input order, without the superseded PBX call
// events, and the superseded ones apart.
export function latestPbxCalls(events) {
  const latest = new Map()
  events.forEach((e, i) => {
    if (!isPbxCall(e)) return
    const k = `${e['bzzz.tenant']}\u0000${e.source_key}\u0000${e.correlation_id}`
    const cur = latest.get(k)
    if (!cur || arrivedLater({ e, i }, cur)) latest.set(k, { e, i })
  })
  const keep = new Set([...latest.values()].map((x) => x.e))
  const kept = []; const superseded = []
  for (const e of events) (!isPbxCall(e) || keep.has(e) ? kept : superseded).push(e)
  return { events: kept, superseded }
}
