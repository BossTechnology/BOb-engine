// The Febor vocabulary. The connectors of the Febor box (pbx, ycloud,
// ycloud-atencion) write their own event names into bzzz.business_events, and
// the feeder read every one of them as 'other': a correct 54-day backfill left
// every bob.proj_* table empty. event-mapping.mjs now translates them, through
// one table (FEBOR_VOCABULARY), before kindOf reads them.
//
// Pure: project() over synthetic events with the shape of Febor's, no database.
// Every value is invented.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { project } from '../feeder/reference-feeder.mjs'
import { translate, kindOf, FEBOR_VOCABULARY, MAPPED_FROM, THREAD_FROM, QUEUE } from '../feeder/event-mapping.mjs'

const FROM = '2026-11-18T00:00:00.000Z'
const TO = '2026-11-18T01:00:00.000Z'
const WATERMARK = new Date('2026-11-19T00:00:00.000Z')   // everything sealed
const at = (min) => new Date(Date.parse(FROM) + min * 60_000).toISOString()

const ORG = 'org-febor'
const chan = (key) => ({
  org_id: ORG, tenant_slug: 'febor', source_key: key, channel_id: `ch-${key}`,
  capabilities: ['resolution', 'response_time', 'orga_conversation'],
  lag_seconds: 0, idle_bound_seconds: null, actor_types: ['asa', 'human'],
})
const ADVISOR = 'h:asesor-demo'
const AGENT = 'agente-07'
const maps = {
  channelByKey: new Map(['ycloud', 'ycloud-atencion', 'pbx'].map((k) => [`febor\u0000${k}`, chan(k)])),
  actorRows: new Map([
    // §7.2: a human ref is `<source_key>:<external id>`, the namespace from the channel.
    [`${ORG}\u0000ycloud-atencion:${ADVISOR}`, [{ actor_id: 'actor-advisor', actor_type: 'human', valid_from: null }]],
    [`${ORG}\u0000pbx:${AGENT}`, [{ actor_id: 'actor-agent', actor_type: 'human', valid_from: null }]],
  ]),
}

let n = 0
const ev = (source, name, attributes, min = 1) => ({
  event_time: at(min), 'bzzz.tenant': 'febor', source_key: source,
  correlation_id: `corr-${++n}`, event_name: name, attributes,
})

// Synthetic Febor events, one per name of the table.
const INBOUND = ev('ycloud', 'whatsapp.inbound_message.received',
  { 'miembro.id': 'm:demo-1', 'whatsapp.mensaje.tipo': 'text' })
const INBOUND_ES = ev('ycloud', 'whatsapp.mensaje.recibido', { 'miembro.id': 'm:demo-1' })
const SENT = ev('ycloud', 'whatsapp.message.updated', { 'whatsapp.estado': 'sent' })
const SENT_ES = ev('ycloud', 'whatsapp.estado.sent', { 'whatsapp.estado': 'sent' })
const CLOSED_BY_ADVISOR = ev('ycloud-atencion', 'atencion.conversacion.resuelta', {
  'atencion.resultado': 'resuelta', 'atencion.asesor.id': ADVISOR,
  'atencion.ultimo.cliente': '2026-11-18 00:01:00', 'atencion.ultimo.asesor': '2026-11-18 00:02:00',
  'atencion.cierre': '1795046520',
}, 3)
const CLOSED_BY_ASA = ev('ycloud-atencion', 'atencion.conversacion.resuelta', {
  'atencion.resultado': 'resuelta', 'atencion.ultimo.cliente': '2026-11-18 00:01:00',
  'atencion.ultimo.ia': '2026-11-18 00:02:00', 'atencion.cierre': '1795046520',
}, 4)
const ANSWERED = ev('pbx', 'pbx.llamada.contestada',
  { 'pbx.llamada.resultado': 'contestada', 'pbx.agente.id': AGENT, 'pbx.cola': 'servicio' }, 5)

const rowsOf = (events) => {
  const out = project(events, maps, WATERMARK, { from: FROM, to: TO })
  return { counts: out.counts, t: out.tenants.find((t) => t.orgId === ORG) }
}
const counted = (t, metric) => (t?.proj_metric_counts ?? []).filter((r) => r.metric_id === metric && r.event_count > 0)

describe('the translation table', () => {
  test('is a table: every entry names its kind, and the reviewer can read it', () => {
    assert.ok(Array.isArray(FEBOR_VOCABULARY) && FEBOR_VOCABULARY.length > 0)
    for (const row of FEBOR_VOCABULARY) {
      assert.equal(typeof row.name, 'string')
      assert.ok(['customer_turn', 'business_turn', 'close', 'queue_abandon', 'queue_snapshot'].includes(row.kind), row.name)
    }
  })

  test('each Febor name becomes the kind of the table', () => {
    assert.equal(kindOf(translate(INBOUND)), 'customer_turn')
    assert.equal(kindOf(translate(INBOUND_ES)), 'customer_turn')
    assert.equal(kindOf(translate(SENT)), 'business_turn')
    assert.equal(kindOf(translate(SENT_ES)), 'business_turn')
    assert.equal(kindOf(translate(CLOSED_BY_ADVISOR)), 'close')
    assert.equal(kindOf(translate(ANSWERED)), 'close')
  })

  test('a status other than sent stays other: delivered and read do not count twice', () => {
    for (const s of ['delivered', 'read', 'failed']) {
      assert.equal(kindOf(translate(ev('ycloud', 'whatsapp.message.updated', { 'whatsapp.estado': s }))), 'other', s)
      assert.equal(kindOf(translate(ev('ycloud', `whatsapp.estado.${s}`, { 'whatsapp.estado': s }))), 'other', s)
    }
    assert.equal(kindOf(translate(ev('ycloud', 'whatsapp.message.updated', {}))), 'other')
  })

  test('stays other: business.failed with no abandoned result, pbx.cola.foto with no queue, results the table leaves out, unknown names', () => {
    for (const name of ['business.failed', 'pbx.cola.foto', 'pbx.llamada.abandonada', 'pbx.llamada.expirada',
      'pbx.llamada.transcrita', 'atencion.conversacion.sin_respuesta', 'atencion.conversacion.abierta',
      'whatsapp.something.new', 'no.such.event']) {
      assert.equal(kindOf(translate(ev('pbx', name, {}))), 'other', name)
    }
  })

  test('the native BOb events pass through untouched', () => {
    for (const e of [
      ev('x', 'turn', { side: 'customer' }), ev('x', 'turn', { side: 'business', 'actor.ref': 'a' }),
      ev('x', 'conversation_close', { outcome: 'escalated', 'actor.type': 'asa' }),
      ev('x', 'orga_label', { turn_id: 't' }), ev('x', 'uptime_probe', { uptime_seconds: 1 }),
    ]) {
      assert.equal(translate(e), e)
    }
  })

  test('a close is resolved; the actor is human with an advisor, asa without', () => {
    const human = translate(CLOSED_BY_ADVISOR).attributes
    assert.equal(human.outcome, 'resolved')
    assert.equal(human['actor.type'], 'human')
    assert.equal(human['actor.ref'], `${CLOSED_BY_ADVISOR.source_key}:${ADVISOR}`)
    const asa = translate(CLOSED_BY_ASA).attributes
    assert.equal(asa.outcome, 'resolved')
    assert.equal(asa['actor.type'], 'asa')
    const call = translate(ANSWERED).attributes
    assert.equal(call.outcome, 'resolved')
    assert.equal(call['actor.type'], 'human')
    assert.equal(call['actor.ref'], `${ANSWERED.source_key}:${AGENT}`)
  })

  test('the translated event keeps the raw attributes and says where it came from', () => {
    const t = translate(INBOUND)
    assert.equal(t.attributes['miembro.id'], 'm:demo-1')
    assert.equal(t.attributes[MAPPED_FROM], 'whatsapp.inbound_message.received')
    assert.equal(INBOUND.event_name, 'whatsapp.inbound_message.received', 'the input is not mutated')
    assert.equal(INBOUND.attributes[MAPPED_FROM], undefined)
  })
})

describe('the projections each name fills', () => {
  test('an inbound WhatsApp message is a customer turn: proj_metric_counts, and liveness', () => {
    for (const e of [INBOUND, INBOUND_ES]) {
      const { t } = rowsOf([e])
      assert.ok(t, e.event_name)
      assert.ok(t.proj_metric_counts.some((r) => r.channel_id === 'ch-ycloud'), e.event_name)
      // orga_conversation: the turn is counted as the denominator of the label failures.
      assert.ok(t.proj_metric_counts.some((r) => r.metric_id === 'label_missing' && r.event_count === 1))
    }
  })

  test('a sent status is a business turn: liveness, and the observed zero at seal', () => {
    for (const e of [SENT, SENT_ES]) {
      const { t } = rowsOf([e])
      assert.ok(t, e.event_name)
      assert.ok(t.proj_metric_counts.some((r) => r.metric_id === 'resolved' && r.event_count === 0))
      assert.ok(t.proj_durations.some((r) => r.measure === 'response_time' && r.n === 0))
    }
  })

  test('a resolved attention is a close: resolved counted, and the advisor credited', () => {
    const { t, counts } = rowsOf([CLOSED_BY_ADVISOR])
    const r = counted(t, 'resolved')
    assert.equal(r.length, 1)
    assert.equal(r[0].actor_type, 'human')
    assert.equal(r[0].channel_id, 'ch-ycloud-atencion')
    assert.ok(t.proj_actor_metrics.some((a) => a.actor_id === 'actor-advisor' && a.metric_id === 'resolved'))
    assert.equal(counts.routeB, 0)
  })

  // Febor's real shape (2 Dec): every close carries the advisor's id and both
  // last-reply marks, the AI's closes too. atencion.atiende says who closed it.
  const febor = (atiende, min) => ev('ycloud-atencion', 'atencion.conversacion.resuelta', {
    ...(atiende === undefined ? {} : { 'atencion.atiende': atiende }),
    'atencion.resultado': 'resuelta', 'atencion.asesor.id': ADVISOR,
    'atencion.ultimo.ia': '2026-11-18 00:01:30', 'atencion.ultimo.asesor': '2026-11-18 00:02:00',
  }, min)

  test('atencion.atiende decides: IA is asa with no ref, ASESOR is the advisor', () => {
    const ia = translate(febor('IA', 6)).attributes
    assert.equal(ia['actor.type'], 'asa')
    assert.equal(ia['actor.ref'], undefined)
    const asesor = translate(febor('ASESOR', 7)).attributes
    assert.equal(asesor['actor.type'], 'human')
    assert.equal(asesor['actor.ref'], `${CLOSED_BY_ADVISOR.source_key}:${ADVISOR}`)
    for (const v of [' ia ', 'Ia']) assert.equal(translate(febor(v, 8)).attributes['actor.type'], 'asa', v)
    assert.equal(translate(febor(' asesor', 8)).attributes['actor.type'], 'human')
  })

  test('ASESOR without the advisor mark is still the advisor', () => {
    const e = ev('ycloud-atencion', 'atencion.conversacion.resuelta',
      { 'atencion.atiende': 'ASESOR', 'atencion.asesor.id': ADVISOR }, 10)
    assert.equal(translate(e).attributes['actor.type'], 'human')
    assert.equal(translate(e).attributes['actor.ref'], `${CLOSED_BY_ADVISOR.source_key}:${ADVISOR}`)
  })

  test('without atencion.atiende, or with another value, the advisor mark still decides', () => {
    for (const v of [undefined, '', 'OTRO', 42]) {
      assert.equal(translate(febor(v, 9)).attributes['actor.type'], 'human', String(v))
    }
  })

  test('24 closed by the AI and 6 by an advisor count as 24 asa and 6 human', () => {
    const events = [...Array(24)].map((_, i) => febor('IA', 2 + i)).concat([...Array(6)].map((_, i) => febor('ASESOR', 30 + i)))
    const { t } = rowsOf(events)
    const sum = (type) => counted(t, 'resolved').filter((r) => r.actor_type === type).reduce((s, r) => s + r.event_count, 0)
    assert.equal(sum('asa'), 24)
    assert.equal(sum('human'), 6)
    assert.ok(!t.proj_actor_metrics.some((a) => a.metric_id === 'resolved' && a.actor_id !== 'actor-advisor'))
  })

  test('closed by the assistant: resolved under asa', () => {
    const { t } = rowsOf([CLOSED_BY_ASA])
    const r = counted(t, 'resolved')
    assert.equal(r.length, 1)
    assert.equal(r[0].actor_type, 'asa')
  })

  test('an answered call is a close: resolved under human, the agent credited', () => {
    const { t } = rowsOf([ANSWERED])
    const r = counted(t, 'resolved')
    assert.equal(r.length, 1)
    assert.equal(r[0].actor_type, 'human')
    assert.equal(r[0].channel_id, 'ch-pbx')
    assert.ok(t.proj_actor_metrics.some((a) => a.actor_id === 'actor-agent' && a.metric_id === 'resolved'))
  })

  test('a translated close that is the first event of its conversation writes no 0 ms duration', () => {
    for (const e of [CLOSED_BY_ADVISOR, ANSWERED]) {
      const { t } = rowsOf([e])
      assert.ok(!t.proj_durations.some((r) => r.measure === 'interaction_duration' && r.n > 0), e.event_name)
    }
  })

  test('fills no projection: an unknown name, business.failed with no abandoned result, a bare pbx.llamada.abandonada, a snapshot on a channel without queue', () => {
    for (const name of ['no.such.event', 'business.failed', 'pbx.cola.foto', 'pbx.llamada.abandonada']) {
      const { t } = rowsOf([ev('pbx', name, { 'pbx.cola': 'servicio' })])
      for (const [table, rows] of Object.entries(t ?? {})) {
        if (table === 'orgId') continue
        assert.deepEqual(rows, [], `${name} wrote ${table}`)
      }
    }
  })

  test('delivered and read write nothing either', () => {
    const { t } = rowsOf([ev('ycloud', 'whatsapp.message.updated', { 'whatsapp.estado': 'delivered' }),
      ev('ycloud', 'whatsapp.message.updated', { 'whatsapp.estado': 'read' })])
    for (const [table, rows] of Object.entries(t ?? {})) {
      if (table === 'orgId') continue
      assert.deepEqual(rows, [], table)
    }
  })
})

// Review of #89: a translated business turn carries no actor type, and the
// column proj_durations.actor_type is NOT NULL. A null there fails the whole
// pass's insert, so the feeder writes no response time for it and counts it.
describe('a translated turn without an actor type', () => {
  const sameConv = (sent) => {
    const c = `corr-conv-${++n}`
    return [
      { ...ev('ycloud', 'whatsapp.inbound_message.received', { 'miembro.id': 'm:demo-2' }, 1), correlation_id: c },
      { ...sent, event_time: at(2), correlation_id: c, attributes: { ...sent.attributes, 'miembro.id': 'm:demo-2' } },
    ]
  }

  test('an inbound and a sent in one conversation write no row with a null actor type', () => {
    // The mechanism stays for a row whose actorType is null (Henry set it to
    // human on 1 Dec; this checks the guard, not the decision).
    const rows = FEBOR_VOCABULARY.filter((r) => 'actorType' in r)
    const saved = rows.map((r) => r.actorType)
    for (const r of rows) r.actorType = null
    try {
    for (const s of [SENT, SENT_ES]) {
      const { t, counts } = rowsOf(sameConv(s))
      for (const table of ['proj_metric_counts', 'proj_durations']) {
        for (const r of t[table]) assert.ok(r.actor_type !== undefined && r.actor_type !== null, `${table}: ${JSON.stringify(r)}`)
      }
      assert.ok(!t.proj_durations.some((r) => r.measure === 'response_time' && r.n > 0))
      assert.equal(counts.untypedTurns, 1)
    }
    } finally {
      rows.forEach((r, i) => { r.actorType = saved[i] })
    }
  })

  test('the table carries actorType: set it, and the response time is written under it', () => {
    const row = FEBOR_VOCABULARY.find((r) => r.name === 'whatsapp.estado.sent')
    assert.ok('actorType' in row, 'actorType is a parameter of the row')
    const saved = row.actorType
    row.actorType = 'asa'
    try {
      const { t, counts } = rowsOf(sameConv(SENT_ES))
      const rt = t.proj_durations.filter((r) => r.measure === 'response_time' && r.n > 0)
      assert.equal(rt.length, 1)
      assert.equal(rt[0].actor_type, 'asa')
      assert.equal(rt[0].sum_ms, 60_000)
      assert.equal(counts.untypedTurns, 0)
    } finally {
      row.actorType = saved
    }
  })
})

// A translated event that brought no actor ref is not an unresolved ref: it
// is counted apart, and the route B alarm keeps its meaning.
describe('a translated event without an actor ref', () => {
  test('does not count in route B, but in its own count', () => {
    const { counts } = rowsOf([SENT, CLOSED_BY_ASA,
      ev('pbx', 'pbx.llamada.contestada', { 'pbx.llamada.resultado': 'contestada' }, 6)])
    assert.equal(counts.routeB, 0)
    assert.equal(counts.translatedWithoutRef, 3)
  })

  test('a translated ref that BOb does not map still counts in route B', () => {
    const { counts } = rowsOf([ev('pbx', 'pbx.llamada.contestada', { 'pbx.agente.id': 'agente-desconocido' }, 6)])
    assert.equal(counts.routeB, 1)
    assert.equal(counts.translatedWithoutRef, 0)
  })
})

// The PBX abandonments (Henry, 1 Dec). The pbx connector emits ONE event per
// call (Bzzz conectores/nucleo/mapeo.py, _nombre): business.failed when the
// result is abandonada or expirada, pbx.llamada.<resultado> otherwise. The
// result travels in pbx.llamada.resultado either way. So a call is never
// counted twice, and business.failed of other sources (ycloud, the canary,
// ycloud-atencion) carries no pbx result and stays other.
describe('the PBX abandonments, into abandoned_in_queue', () => {
  const call = (name, resultado, min = 7) => ev('pbx', name,
    { 'pbx.llamada.resultado': resultado, 'pbx.cola': 'servicio', 'pbx.central.id': 'central-demo' }, min)
  const ABANDONED = [
    call('business.failed', 'abandonada'), call('business.failed', 'expirada'),
    call('pbx.llamada.exitwithkey', 'exitwithkey'), call('pbx.llamada.exitempty', 'exitempty'),
  ]
  const queueRows = (t) => (t?.proj_metric_counts ?? []).filter((r) => r.metric_id === 'abandoned_in_queue')

  test('each abandonment is the queue_abandon kind', () => {
    for (const e of ABANDONED) assert.equal(kindOf(translate(e)), 'queue_abandon', e.event_name)
  })

  test('each writes abandoned_in_queue, actor user, count 1, on the pbx channel', () => {
    for (const e of ABANDONED) {
      const { t } = rowsOf([e])
      const r = queueRows(t).filter((x) => x.event_count > 0)
      assert.equal(r.length, 1, e.event_name)
      assert.equal(r[0].actor_type, 'user')
      assert.equal(r[0].event_count, 1)
      assert.equal(r[0].channel_id, 'ch-pbx')
    }
  })

  test('four calls in one bucket count four, once each', () => {
    const { t } = rowsOf(ABANDONED)
    const r = queueRows(t).filter((x) => x.event_count > 0)
    assert.equal(r.length, 1)
    assert.equal(r[0].event_count, 4)
  })

  test('an abandonment is traffic: the bucket is live, and the other measured metrics get their zero', () => {
    const { t } = rowsOf([ABANDONED[0]])
    assert.ok(t.proj_metric_counts.some((r) => r.metric_id === 'resolved' && r.event_count === 0))
  })

  test('busy, failed and desconocido stay other, and write nothing', () => {
    for (const [name, res] of [['pbx.llamada.busy', 'busy'], ['pbx.llamada.failed', 'failed'],
      ['pbx.llamada.desconocido', 'desconocido']]) {
      const e = call(name, res)
      assert.equal(kindOf(translate(e)), 'other', name)
      const { t } = rowsOf([e])
      for (const [table, rows] of Object.entries(t ?? {})) {
        if (table === 'orgId') continue
        assert.deepEqual(rows, [], `${name} wrote ${table}`)
      }
    }
  })

  test('business.failed from another source, or with another result, stays other', () => {
    for (const e of [
      ev('ycloud', 'business.failed', { 'whatsapp.estado': 'failed', 'whatsapp.error.codigo': '131026' }),
      ev('ycloud-atencion', 'business.failed', { 'atencion.resultado': 'sin_respuesta' }),
      ev('pbx', 'business.failed', { 'canario': 'si' }),
      call('business.failed', 'otra_cosa'),
    ]) {
      assert.equal(kindOf(translate(e)), 'other', JSON.stringify(e.attributes))
    }
  })

  test('a native event named queue_abandoned is not something the connectors send: the table is the only way in', () => {
    // The native vocabulary keeps its meaning: no BOb native name changed.
    for (const name of ['turn', 'conversation_close', 'orga_label', 'detection', 'delivery_attempt', 'uptime_probe']) {
      assert.notEqual(kindOf({ event_name: name, attributes: { side: 'customer' } }), 'queue_abandon')
    }
  })
})

// One call, one count (Henry, 1 Dec). The third party behind the pbx connector
// can re-send a call id with another result. Like Bzzz alerts 23 and 24, the
// last result to arrive wins: the feeder keeps one PBX call event per
// (tenant, source_key, correlation_id) and reports the others as
// supersededCalls. Native events and the other sources are not touched.
describe('a PBX call re-sent with another result', () => {
  const callId = () => `linkedid-demo-${++n}`
  const pbx = (id, name, resultado, min, extra = {}) => ({
    ...ev('pbx', name, { 'pbx.llamada.resultado': resultado, 'pbx.agente.id': AGENT, 'pbx.cola': 'servicio' }, min),
    correlation_id: id, ...extra,
  })
  const queueCount = (t) => counted(t, 'abandoned_in_queue').reduce((s, r) => s + r.event_count, 0)
  const resolvedCount = (t) => counted(t, 'resolved').reduce((s, r) => s + r.event_count, 0)

  test('abandonada then contestada on one id counts once, as the later one', () => {
    const id = callId()
    const { t, counts } = rowsOf([pbx(id, 'business.failed', 'abandonada', 7), pbx(id, 'pbx.llamada.contestada', 'contestada', 9)])
    assert.equal(queueCount(t), 0)
    assert.equal(resolvedCount(t), 1)
    assert.equal(counts.supersededCalls, 1)
  })

  test('ingested_at decides over event_time when the store gives it', () => {
    const id = callId()
    const { t, counts } = rowsOf([
      pbx(id, 'pbx.llamada.contestada', 'contestada', 9, { ingested_at: at(10) }),
      pbx(id, 'business.failed', 'abandonada', 7, { ingested_at: at(20) }),
    ])
    assert.equal(queueCount(t), 1)
    assert.equal(resolvedCount(t), 0)
    assert.equal(counts.supersededCalls, 1)
  })

  test('the same event_time and no ingested_at: the later in input order wins', () => {
    const id = callId()
    const { t } = rowsOf([pbx(id, 'pbx.llamada.contestada', 'contestada', 8), pbx(id, 'business.failed', 'abandonada', 8)])
    assert.equal(queueCount(t), 1)
    assert.equal(resolvedCount(t), 0)
  })

  test('two different ids each count once', () => {
    const { t, counts } = rowsOf([pbx(callId(), 'business.failed', 'abandonada', 7),
      pbx(callId(), 'pbx.llamada.contestada', 'contestada', 9)])
    assert.equal(queueCount(t), 1)
    assert.equal(resolvedCount(t), 1)
    assert.equal(counts.supersededCalls, 0)
  })

  test('the transcription and the queue snapshot are not call results and are never dropped', () => {
    const id = callId()
    const events = [pbx(id, 'pbx.llamada.contestada', 'contestada', 7),
      pbx(id, 'pbx.llamada.transcrita', 'contestada', 9), pbx(id, 'pbx.cola.foto', 'contestada', 9)]
    const { t, counts } = rowsOf(events)
    assert.equal(resolvedCount(t), 1)
    assert.equal(counts.supersededCalls, 0)
  })

  test('native events with a repeated correlation_id are not deduplicated', () => {
    const c = `corr-native-${++n}`
    const close = (min) => ({ event_time: at(min), 'bzzz.tenant': 'febor', source_key: 'pbx', correlation_id: c,
      event_name: 'conversation_close', attributes: { outcome: 'resolved', 'actor.type': 'human', 'actor.ref': AGENT } })
    const { t, counts } = rowsOf([close(7), close(9)])
    assert.equal(resolvedCount(t), 2)
    assert.equal(counts.supersededCalls, 0)
  })

  test('the same id on another source is another call', () => {
    const id = callId()
    const other = { ...pbx(id, 'pbx.llamada.contestada', 'contestada', 9), source_key: 'ycloud' }
    const { t, counts } = rowsOf([pbx(id, 'business.failed', 'abandonada', 7), other])
    assert.equal(queueCount(t), 1)
    assert.equal(resolvedCount(t), 1)
    assert.equal(counts.supersededCalls, 0)
  })
})

// F-112 (Henry, 16 Dec). YCloud sends one close per conversation, but a re-sent
// close of the same conversation is still counted: Sesiones = Resueltos does
// not change. The feeder reports each close after the first of the same
// (channel, correlation_id) as repeatedCloses, so it can be watched.
describe('a ycloud-atencion close repeated for the same conversation', () => {
  const convId = () => `conv-demo-${++n}`
  const close = (id, min, extra = {}) => ({
    ...ev('ycloud-atencion', 'atencion.conversacion.resuelta', { 'atencion.atiende': 'IA' }, min),
    correlation_id: id, ...extra,
  })
  const resolvedCount = (t) => counted(t, 'resolved').reduce((s, r) => s + r.event_count, 0)

  test('a second close of one conversation is reported, and still counted', () => {
    const id = convId()
    const { t, counts } = rowsOf([close(id, 7), close(id, 9)])
    assert.equal(counts.repeatedCloses, 1)
    assert.equal(resolvedCount(t), 2)
  })

  test('three closes of one conversation are two repeats; different ones are none', () => {
    const id = convId()
    assert.equal(rowsOf([close(id, 5), close(id, 6), close(id, 7)]).counts.repeatedCloses, 2)
    assert.equal(rowsOf([close(convId(), 5), close(convId(), 6)]).counts.repeatedCloses, 0)
  })

  test('the earliest close is the first, whatever the input order', () => {
    const id = convId()
    const late = close(id, 30)
    const early = close(id, 3)
    assert.equal(rowsOf([late, early]).counts.repeatedCloses, 1)
  })

  test('a first close before the window counts the repeat inside it once; a repeat outside the window is not reported', () => {
    const id = convId()
    const before = { ...close(id, 0), event_time: new Date(Date.parse(FROM) - 3_600_000).toISOString() }
    assert.equal(rowsOf([before, close(id, 10)]).counts.repeatedCloses, 1)
    const after = { ...close(id, 0), event_time: TO }
    assert.equal(rowsOf([close(id, 10), after]).counts.repeatedCloses, 0)
  })

  test('the same id on another channel, a close without id, PBX calls and native closes are not repeats', () => {
    const id = convId()
    const other = { ...close(id, 9), source_key: 'ycloud' }
    assert.equal(rowsOf([close(id, 7), other]).counts.repeatedCloses, 0)
    assert.equal(rowsOf([close('', 7), close('', 9)]).counts.repeatedCloses, 0)
    const pbx = (m) => ({ ...ev('pbx', 'pbx.llamada.contestada',
      { 'pbx.llamada.resultado': 'contestada', 'pbx.agente.id': AGENT }, m), correlation_id: id })
    assert.equal(rowsOf([pbx(7), pbx(9)]).counts.repeatedCloses, 0)
    const native = (m) => ({ event_time: at(m), 'bzzz.tenant': 'febor', source_key: 'ycloud-atencion',
      correlation_id: id, event_name: 'conversation_close', attributes: { outcome: 'resolved', 'actor.type': 'asa' } })
    assert.equal(rowsOf([native(7), native(9)]).counts.repeatedCloses, 0)
  })
})

// Henry's decisions of 1 Dec: the PBX wait is the human agent's response time
// and the conversation length is the interaction duration; every Febor
// WhatsApp send is a human's. Units, from Bzzz conectores/fuentes/pbx.json and
// altas/pbx.md: pbx.espera_s and pbx.conversacion_s are seconds (integers, a
// decimal is accepted). An empty or 0 value is not a measurement.
describe('the PBX wait and conversation, measured by the connector', () => {
  const answered = (attrs, min = 8) => ev('pbx', 'pbx.llamada.contestada',
    { 'pbx.llamada.resultado': 'contestada', 'pbx.agente.id': AGENT, ...attrs }, min)
  const dur = (t, measure) => t.proj_durations.filter((r) => r.measure === measure && r.n > 0)

  test('espera_s is the response time, human; conversacion_s the interaction duration, user', () => {
    const { t } = rowsOf([answered({ 'pbx.espera_s': '22', 'pbx.conversacion_s': '320' })])
    const rt = dur(t, 'response_time')
    assert.equal(rt.length, 1)
    assert.deepEqual([rt[0].actor_type, rt[0].n, rt[0].sum_ms, rt[0].channel_id], ['human', 1, 22_000, 'ch-pbx'])
    const id = dur(t, 'interaction_duration')
    assert.equal(id.length, 1)
    assert.deepEqual([id[0].actor_type, id[0].n, id[0].sum_ms], ['user', 1, 320_000])
  })

  test('a decimal number of seconds is read as such', () => {
    const { t } = rowsOf([answered({ 'pbx.espera_s': '22.5', 'pbx.conversacion_s': '1.25' })])
    assert.equal(dur(t, 'response_time')[0].sum_ms, 22_500)
    assert.equal(dur(t, 'interaction_duration')[0].sum_ms, 1_250)
  })

  test('an empty, missing, 0 or malformed value writes nothing measured', () => {
    for (const v of [undefined, '', '0', '0.0', 'null', 'abc', '-3']) {
      const attrs = v === undefined ? {} : { 'pbx.espera_s': v, 'pbx.conversacion_s': v }
      const { t } = rowsOf([answered(attrs)])
      assert.deepEqual(dur(t, 'response_time'), [], String(v))
      assert.deepEqual(dur(t, 'interaction_duration'), [], String(v))
    }
  })

  test('an abandoned call has a wait but no response: no response time', () => {
    const { t } = rowsOf([ev('pbx', 'business.failed',
      { 'pbx.llamada.resultado': 'abandonada', 'pbx.espera_s': '40', 'pbx.conversacion_s': '0' }, 8)])
    assert.deepEqual(dur(t, 'response_time'), [])
    assert.deepEqual(dur(t, 'interaction_duration'), [])
  })

  test('without the response_time capability, the wait is not written', () => {
    const saved = maps.channelByKey.get('febor\u0000pbx')
    maps.channelByKey.set('febor\u0000pbx', { ...saved, capabilities: ['resolution'] })
    try {
      const { t } = rowsOf([answered({ 'pbx.espera_s': '22', 'pbx.conversacion_s': '320' })])
      assert.deepEqual(dur(t, 'response_time'), [])
      assert.equal(dur(t, 'interaction_duration').length, 1)
    } finally {
      maps.channelByKey.set('febor\u0000pbx', saved)
    }
  })
})

// WhatsApp: ycloud correlates every event by its wamid, one id per MESSAGE
// (Bzzz conectores/fuentes/ycloud.json, "correlacion": "wamid"), and has no
// conversation id. Both collections carry miembro.id, from the customer's
// phone (`from` inbound, `to` on a status). The thread is that contact on
// that channel: the feeder pairs an inbound and the next send to the same
// contact. It invents no conversation; without miembro.id nothing pairs.
describe('WhatsApp sends are human, paired with the customer by contact', () => {
  const inbound = (member, min, extra = {}) => ev('ycloud', 'whatsapp.inbound_message.received',
    member ? { 'miembro.id': member, ...extra } : extra, min)
  const sent = (member, min, name = 'whatsapp.estado.sent') => ev('ycloud', name,
    member ? { 'whatsapp.estado': 'sent', 'miembro.id': member } : { 'whatsapp.estado': 'sent' }, min)
  const rt = (t) => t.proj_durations.filter((r) => r.measure === 'response_time' && r.n > 0)

  test('a send is a human business turn', () => {
    for (const e of [sent('m:c1', 2), sent('m:c1', 2, 'whatsapp.message.updated')]) {
      assert.equal(translate(e).attributes['actor.type'], 'human', e.event_name)
    }
  })

  test('an inbound and the next send to the same contact: one response time, human', () => {
    const { t, counts } = rowsOf([inbound('m:c1', 1), sent('m:c1', 3)])
    const r = rt(t)
    assert.equal(r.length, 1)
    assert.deepEqual([r[0].actor_type, r[0].n, r[0].sum_ms, r[0].channel_id], ['human', 1, 120_000, 'ch-ycloud'])
    assert.equal(counts.untypedTurns, 0)
  })

  test('the oldest unanswered message is the start; a second send answers nothing', () => {
    const { t } = rowsOf([inbound('m:c1', 1), inbound('m:c1', 2), sent('m:c1', 4), sent('m:c1', 5)])
    const r = rt(t)
    assert.equal(r.length, 1)
    assert.deepEqual([r[0].n, r[0].sum_ms], [1, 180_000])
  })

  // Review of #92 (B3): one base correlation for both events, so that without
  // the contact thread they WOULD pair, and the test proves the thread.
  const same = (events) => events.map((e) => ({ ...e, correlation_id: 'wamid-shared' }))

  test('two contacts do not answer each other, even on one base correlation', () => {
    const { t } = rowsOf(same([inbound('m:c1', 1), sent('m:c2', 2)]))
    assert.deepEqual(rt(t), [])
  })

  test('the same contact pairs across two different wamids', () => {
    const { t } = rowsOf([{ ...inbound('m:c1', 1), correlation_id: 'wamid-a' },
      { ...sent('m:c1', 3), correlation_id: 'wamid-b' }])
    assert.equal(rt(t).length, 1)
  })

  test('a send with no inbound before it (a campaign) is no response', () => {
    const { t } = rowsOf([sent('m:c1', 2)])
    assert.deepEqual(rt(t), [])
  })

  test('without miembro.id nothing pairs: each message keeps its own wamid', () => {
    // A shared WABA id and distinct wamids: nothing else may stand in for the contact.
    const a = { ...inbound(null, 1, { 'whatsapp.waba.id': 'waba-demo' }), correlation_id: 'wamid-a' }
    const b = { ...sent(null, 2), correlation_id: 'wamid-b' }
    b.attributes = { ...b.attributes, 'whatsapp.waba.id': 'waba-demo' }
    assert.equal(translate(a).correlation_id, 'wamid-a')
    assert.equal(translate(b).correlation_id, 'wamid-b')
    assert.equal(translate(a).attributes[THREAD_FROM], undefined)
    const { t } = rowsOf([a, b])
    assert.deepEqual(rt(t), [])
  })

  test('the thread replaces the correlation, and the wamid is kept', () => {
    const e = inbound('m:c1', 1)
    const tr = translate(e)
    assert.equal(tr.correlation_id, 'm:c1')
    assert.equal(tr.attributes[THREAD_FROM], e.correlation_id)
  })

  test('delivered and read still write nothing', () => {
    const { t } = rowsOf([inbound('m:c1', 1),
      ev('ycloud', 'whatsapp.message.updated', { 'whatsapp.estado': 'delivered', 'miembro.id': 'm:c1' }, 2)])
    assert.deepEqual(rt(t), [])
  })
})

// Review of #92: M1, B1, B2. A measurement is a positive number of ms after
// rounding, at most 24 h; anything else is not written. The feeder accepts a
// measured value only on a translated event, and only a finite positive one.
describe('the measured times are bounded and validated', () => {
  const answered = (attrs) => ev('pbx', 'pbx.llamada.contestada',
    { 'pbx.llamada.resultado': 'contestada', 'pbx.agente.id': AGENT, ...attrs }, 8)
  const dur = (t, m) => t.proj_durations.filter((r) => r.measure === m && r.n > 0)

  test('M1 · more than 24 h is not a measurement; 20 digits never reach the sum', () => {
    for (const v of ['99999999999999999999', '86401', '86400.6']) {
      const { t } = rowsOf([answered({ 'pbx.espera_s': v, 'pbx.conversacion_s': v })])
      assert.deepEqual(dur(t, 'response_time'), [], v)
      assert.deepEqual(dur(t, 'interaction_duration'), [], v)
    }
    const { t } = rowsOf([answered({ 'pbx.espera_s': '86400', 'pbx.conversacion_s': '86400' })])
    assert.equal(dur(t, 'response_time')[0].sum_ms, 86_400_000)
    assert.equal(dur(t, 'interaction_duration')[0].sum_ms, 86_400_000)
  })

  test('B1 · a value that rounds to 0 ms is not written', () => {
    const { t } = rowsOf([answered({ 'pbx.espera_s': '0.0001', 'pbx.conversacion_s': '0.0004' })])
    assert.deepEqual(dur(t, 'response_time'), [])
    assert.deepEqual(dur(t, 'interaction_duration'), [])
  })

  test('B2 · a raw bob.response_ms or bob.duration_ms from the connector is never used', () => {
    for (const bad of ['5000', 'abc', '1e30', 5000, -1]) {
      // On a translated close without its own measurement...
      const { t } = rowsOf([answered({ 'bob.response_ms': bad, 'bob.duration_ms': bad })])
      assert.deepEqual(dur(t, 'response_time'), [], `translated ${bad}`)
      assert.deepEqual(dur(t, 'interaction_duration'), [], `translated ${bad}`)
      // ...and on a native close.
      const native = ev('pbx', 'conversation_close',
        { outcome: 'resolved', 'actor.type': 'human', 'bob.response_ms': bad, 'bob.duration_ms': bad }, 8)
      const n2 = rowsOf([native]).t
      assert.deepEqual(dur(n2, 'response_time'), [], `native ${bad}`)
      assert.ok(!dur(n2, 'interaction_duration').some((r) => r.sum_ms !== 0 && r.sum_ms === Number(bad)), `native ${bad}`)
    }
  })
})

// Review of #92, M2: the contact thread waits at most 24 h. A send answers
// the unanswered messages of the 24 h before it, from the oldest of them;
// older ones are dropped. So a response depends only on [send - 24 h, send],
// which the feeder's 24 h of context always reads: the same window gives the
// same answer on every rebuild.
describe('the contact thread waits at most 24 h, whatever the window', () => {
  const H = 60
  const inbound = (member, min) => ev('ycloud', 'whatsapp.inbound_message.received', { 'miembro.id': member }, min)
  const sent = (member, min) => ev('ycloud', 'whatsapp.estado.sent', { 'whatsapp.estado': 'sent', 'miembro.id': member }, min)
  const rt = (t) => t.proj_durations.filter((r) => r.measure === 'response_time' && r.n > 0)

  test('a message 25 h old is not answered by today\'s send', () => {
    const { t } = rowsOf([inbound('m:c9', -25 * H), sent('m:c9', 5)])
    assert.deepEqual(rt(t), [])
  })

  test('the wait starts at the oldest message of the last 24 h, not at an older one', () => {
    const withOld = rowsOf([inbound('m:c9', -30 * H), inbound('m:c9', -10 * H), sent('m:c9', 5)]).t
    const withoutOld = rowsOf([inbound('m:c9', -10 * H), sent('m:c9', 5)]).t
    assert.equal(rt(withOld).length, 1)
    assert.equal(rt(withOld)[0].sum_ms, (10 * H + 5) * 60_000)
    assert.deepEqual(rt(withOld), rt(withoutOld), 'what lies before send - 24 h changes nothing')
  })

  test('an unanswered thank-you yesterday does not inflate today\'s answer', () => {
    const { t } = rowsOf([inbound('m:c9', -25 * H), inbound('m:c9', 10), sent('m:c9', 20)])
    const r = rt(t)
    assert.equal(r.length, 1)
    assert.equal(r[0].sum_ms, 10 * 60_000)
  })

  test('exactly 24 h still pairs', () => {
    const { t } = rowsOf([inbound('m:c9', -24 * H + 5), sent('m:c9', 5)])
    assert.equal(rt(t)[0].sum_ms, 24 * H * 60_000)
  })

  test('the native turn keeps its rule: no 24 h limit', () => {
    const c = 'native-conv'
    const { t } = rowsOf([
      { ...ev('ycloud', 'turn', { side: 'customer' }, -30 * H), correlation_id: c },
      { ...ev('ycloud', 'turn', { side: 'business', 'actor.type': 'human' }, 5), correlation_id: c }])
    assert.equal(rt(t).length, 1)
  })
})

// PR A · agents. §7.2: an agent's ref is `<source_key>:<external id>`, the
// namespace discovered from the event's source_key (= channels.source_key),
// never typed. The translation built a bare id, which no registered agent
// could ever match. The agent itself is registered in the box (bob_app):
// bob.actors (human) and bob.actor_external_refs with that ref.
describe('agent refs follow §7.2: <source_key>:<external id>', () => {
  const call = (agent, source = 'pbx') => ev(source, 'pbx.llamada.contestada',
    { 'pbx.llamada.resultado': 'contestada', ...(agent === undefined ? {} : { 'pbx.agente.id': agent }) }, 9)

  test('the namespace is the event\'s own source_key, whatever it is called', () => {
    assert.equal(translate(call('agente-07')).attributes['actor.ref'], 'pbx:agente-07')
    assert.equal(translate(call('1001', 'pbx-febor')).attributes['actor.ref'], 'pbx-febor:1001')
  })

  test('a registered agent gets handled and resolved in proj_actor_metrics', () => {
    const { t, counts } = rowsOf([call(AGENT)])
    const mine = t.proj_actor_metrics.filter((a) => a.actor_id === 'actor-agent')
    assert.deepEqual(mine.map((a) => a.metric_id).sort(), ['handled', 'resolved'])
    for (const a of mine) assert.deepEqual([a.actor_type, a.identity_rung_at_interaction, a.event_count], ['human', 'not_applicable', 1])
    assert.equal(counts.routeB, 0)
  })

  test('an unregistered agent is route B, and the call still counts under human', () => {
    const { t, counts } = rowsOf([call('agente-99')])
    assert.equal(counts.routeB, 1)
    assert.deepEqual(t.proj_actor_metrics.filter((a) => a.metric_id === 'resolved'), [])
    assert.ok(t.proj_metric_counts.some((r) => r.metric_id === 'resolved' && r.actor_type === 'human' && r.event_count === 1))
  })

  test('no agent on the call: no ref, no prefix, counted apart', () => {
    for (const v of [undefined, '', 'null']) {
      const tr = translate(call(v))
      assert.equal(tr.attributes['actor.ref'], undefined, String(v))
    }
    assert.equal(rowsOf([call(undefined)]).counts.translatedWithoutRef, 1)
  })

  test('the advisor of an attention follows the same rule', () => {
    const e = ev('ycloud-atencion', 'atencion.conversacion.resuelta',
      { 'atencion.asesor.id': 'h:abc', 'atencion.ultimo.asesor': '2026-11-18 00:02:00' }, 9)
    assert.equal(translate(e).attributes['actor.ref'], 'ycloud-atencion:h:abc')
  })
})

// ── PR B · the queue snapshot (pbx.cola.foto), into proj_queue_snapshot ──────
// One snapshot every 5 min per queue: who waits and how many agents are logged
// in, free or on a call. It lands per queue and per bucket, never summed across
// queues (the FR-20 defect: one agent in two queues would count twice), on a
// channel that declares `queue`. Every value is invented.
describe('pbx.cola.foto, into proj_queue_snapshot', () => {
  const queueMaps = {
    channelByKey: new Map([['febor\u0000pbx', { ...chan('pbx'), capabilities: ['queue'] }]]),
    actorRows: new Map(),
  }
  const foto = (queue, min, over = {}) => ev('pbx', 'pbx.cola.foto', {
    'pbx.central.id': 'central-demo', 'pbx.cola': queue,
    'pbx.cola.en_espera': '3', 'pbx.agentes.con_sesion': '6',
    'pbx.agentes.disponibles': '2', 'pbx.agentes.en_llamada': '4', ...over,
  }, min)
  const snap = (events, m = queueMaps) =>
    project(events, m, WATERMARK, { from: FROM, to: TO }).tenants.find((t) => t.orgId === ORG)?.proj_queue_snapshot ?? []

  test('translates to the native queue_snapshot kind, and is not a call', () => {
    const e = translate(foto('servicio', 1))
    assert.equal(kindOf(e), 'queue_snapshot')
    assert.equal(e.attributes[MAPPED_FROM], 'pbx.cola.foto')
    assert.ok(FEBOR_VOCABULARY.some((r) => r.name === 'pbx.cola.foto' && r.kind === 'queue_snapshot'))
  })

  test('one row per queue and bucket, with the four figures and the instant', () => {
    const rows = snap([foto('servicio', 6)])
    assert.equal(rows.length, 1)
    assert.deepEqual(rows[0], {
      channel_id: 'ch-pbx', queue_ref: 'servicio', bucket_start: at(5), observed_at: at(6),
      waiting: 3, agents_logged_in: 6, agents_available: 2, agents_on_call: 4, sealed: true,
    })
  })

  test('two queues at one instant are two rows, never a total', () => {
    const rows = snap([foto('servicio', 6), foto('ventas', 6, { 'pbx.agentes.disponibles': '5' })])
    assert.deepEqual(rows.map((r) => [r.queue_ref, r.agents_available]).sort(), [['servicio', 2], ['ventas', 5]])
  })

  test('two snapshots of one queue in a bucket: the later one stands', () => {
    const rows = snap([foto('servicio', 7, { 'pbx.cola.en_espera': '9' }), foto('servicio', 6)])
    assert.equal(rows.length, 1)
    assert.deepEqual([rows[0].observed_at, rows[0].waiting], [at(7), 9])
  })

  test('a channel that does not declare queue writes nothing', () => {
    assert.deepEqual(snap([foto('servicio', 6)], maps), [])
  })

  test('a figure that is not a whole number >= 0 is absent (NULL), never 0', () => {
    for (const bad of ['', '-1', '1.5', 'x', null, undefined, '99999999999']) {
      const [r] = snap([foto('servicio', 6, { 'pbx.agentes.disponibles': bad })])
      assert.equal(r.agents_available, null, `${bad}`)
      assert.equal(r.waiting, 3)
    }
    const [zero] = snap([foto('servicio', 6, { 'pbx.cola.en_espera': '0' })])
    assert.equal(zero.waiting, 0)
  })

  test('without a queue name there is no row', () => {
    assert.deepEqual(snap([foto('', 6), foto(null, 6)]), [])
  })

  // The CHECK on queue_ref is length 1 to 128. A longer name would fail the
  // insert, and with it the whole transaction of the tenant: the snapshot is
  // dropped here instead. The limit counts characters, as length() does.
  test('a queue name longer than 128 characters is dropped, 128 is kept', () => {
    assert.deepEqual(snap([foto('c'.repeat(129), 6)]), [])
    assert.equal(kindOf(translate(foto('c'.repeat(129), 6))), 'other')
    assert.deepEqual(snap([foto('c'.repeat(128), 6)]).map((r) => r.queue_ref.length), [128])
    assert.deepEqual(snap([foto('ñ'.repeat(128), 6)]).map((r) => r.queue_ref), ['ñ'.repeat(128)])
    assert.deepEqual(snap([foto('\u{1F4DE}'.repeat(128), 6)]).map((r) => [...r.queue_ref].length), [128])
  })

  // Postgres text holds no NUL (22021): a name with one would fail the insert
  // and the tenant's whole transaction. JSON can carry it, so it is dropped here.
  test('a queue name with a NUL character is dropped, translated or native', () => {
    for (const name of ['servicio\u0000', '\u0000', 'ser\u0000vicio']) {
      assert.deepEqual(snap([foto(name, 6)]), [], JSON.stringify(name))
      assert.equal(kindOf(translate(foto(name, 6))), 'other', JSON.stringify(name))
      assert.deepEqual(snap([ev('pbx', 'queue_snapshot', { [QUEUE.ref]: name, [QUEUE.waiting]: 3 }, 6)]), [],
        `native ${JSON.stringify(name)}`)
    }
    assert.deepEqual(snap([foto('servicio', 6)]).map((r) => r.queue_ref), ['servicio'])
  })

  // A connector can also send the native name with no translation in between:
  // the feeder holds it to the same limits before it writes.
  test('a native queue_snapshot is held to the same limits: no ref or over 128 dropped, a bad figure NULL', () => {
    const native = (ref, over = {}) => ({ ...ev('pbx', 'queue_snapshot', {
      [QUEUE.ref]: ref, [QUEUE.waiting]: 3, [QUEUE.available]: 2, ...over }, 6) })
    assert.deepEqual(snap([native('c'.repeat(129)), native(''), native(undefined), native({ x: 1 })]), [])
    const [r] = snap([native('servicio', { [QUEUE.waiting]: -1, [QUEUE.available]: '2' })])
    assert.deepEqual([r.queue_ref, r.waiting, r.agents_available], ['servicio', null, 2])
  })

  test('it writes no other projection, and gives no liveness', () => {
    const t = project([foto('servicio', 6)], queueMaps, WATERMARK, { from: FROM, to: TO }).tenants[0]
    for (const k of ['proj_metric_counts', 'proj_durations', 'proj_channel_health', 'proj_actor_metrics']) {
      assert.deepEqual(t[k], [], k)
    }
  })
})
