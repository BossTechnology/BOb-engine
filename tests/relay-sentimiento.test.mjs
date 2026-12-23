// Slice 4 · the sentiment relay's core, against docs/slice-4-sentiment-producer.md
// §8: SP-1 to SP-6, SP-12, SP-13 and the code half of SP-14. No database: the
// ports are fakes (tests/helpers-relay). What needs bob.orga_labels (SP-7 to
// SP-10, SP-15) waits for its migration (SQ-3).

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { crearRelay, MAX_LOTE, PLAZO_MS } from '../feeder/relay/relay.mjs'
import { leerConfiguracion, motivoBanco, ErrorConfiguracion } from '../feeder/relay/configuracion.mjs'
import {
  mundo, turno, fuenteOn, BANCO, MODELO, T0, ORG_A, ORG_B, CHAT_A, CHAT_B, VOZ_A,
} from './helpers-relay/falsos.mjs'

const RAIZ = join(import.meta.dirname, '..')
const conf = (fuentes, banco = BANCO) => leerConfiguracion(JSON.stringify({ fuentes, banco }))
const relayDe = (m, c = conf([fuenteOn(ORG_A, CHAT_A)]), extra = {}) => crearRelay({ conf: c, ...m.puertos, ...extra })
const nadaSalio = (m) => {
  assert.equal(m.pedidosTexto.length, 0, 'no text was asked for')
  assert.equal(m.enviados.length, 0, 'nothing was sent')
}

describe('SP-1 · switched off, nothing leaves', () => {
  for (const [nombre, c] of [
    ['no relay.conf', () => leerConfiguracion('')],
    ['a source with sentimiento false', () => conf([{ org_id: ORG_A, channel_id: CHAT_A, sentimiento: false }])],
    ['a source that does not say', () => conf([{ org_id: ORG_A, channel_id: CHAT_A }])],
  ]) {
    test(nombre, async () => {
      const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
      await (await relayDe(m, c())).correr()
      nadaSalio(m)
      assert.equal(m.versiones + m.jalados + m.pedidosRefs, 0, 'no port was called')
      assert.deepEqual(m.filas, [])
    })
  }
})

describe('SP-2 · with one key missing, nothing leaves', () => {
  test('switched on without orga_conversation: a warning, and nothing sent or written', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    m.canales[0].declarada = false
    await (await relayDe(m)).correr()
    nadaSalio(m)
    assert.equal(m.versiones, 0, 'the drone was not contacted')
    assert.deepEqual(m.avisos(), ['falta_orga_conversation'])
    assert.deepEqual(m.filas, [])
  })

  test('the key withdrawn while the batch is away: its labels are dropped', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    const r = await relayDe(m)
    await r.ciclo()
    assert.equal(m.enviados.length, 1)
    m.canales[0].declarada = false
    await r.ciclo()
    assert.deepEqual(m.filas, [])
    assert.ok(m.avisos().includes('lote_descartado'))
  })

  test('the keys cannot be read: nothing moves', async () => {
    let leidas = 0
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    const r = await relayDe(m, undefined, { canales: async () => {
      if (leidas++) throw new Error('the base is down')
      return m.canales
    } })
    await r.ciclo()
    nadaSalio(m)
    assert.deepEqual(m.avisos(), ['llaves'])
    assert.deepEqual(m.filas, [])
  })
})

describe('SP-3 · voice is not switched on', () => {
  test('a voice channel in relay.conf: the relay does not start', async () => {
    const m = mundo({ turnos: { [VOZ_A]: [turno(1)] } })
    await assert.rejects(relayDe(m, conf([fuenteOn(ORG_A, VOZ_A)])), ErrorConfiguracion)
    nadaSalio(m)
  })

  test('a source the relay does not know is not chat either', async () => {
    for (const source_key of ['otro-tenant-a', 'ycloud-atencion-tenant-a', 'ycloud', null]) {
      const m = mundo()
      m.canales[0].source_key = source_key
      await assert.rejects(relayDe(m), ErrorConfiguracion, String(source_key))
    }
  })

  test('a channel of another organization does not start', async () => {
    await assert.rejects(relayDe(mundo(), conf([fuenteOn(ORG_A, CHAT_B)])), ErrorConfiguracion)
  })
})

describe('SP-4 · only the customer\'s chat, redacted', () => {
  test('what reaches the drone is a reference and a redacted text, and nothing else', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [
      turno(1, { texto: 'soy Ana Ficticia, mi número es 3000000000' }),
      turno(2, { texto: 'escríbame a usuario@example.com' }),
      turno(3, { actor_type: 'human', texto: 'le habla la asesora' }),
      turno(4, { actor_type: 'asa', texto: 'soy el bot' }),
      turno(5, { actor_type: undefined, texto: 'no se sabe quién' }),
    ] } })
    await (await relayDe(m)).correr()

    assert.equal(m.enviados.length, 1)
    assert.deepEqual(Object.keys(m.enviados[0]), ['turnos'])
    const { turnos } = m.enviados[0]
    assert.equal(turnos.length, 2, 'only the customer\'s turns')
    for (const t of turnos) {
      assert.deepEqual(Object.keys(t).sort(), ['ref', 'texto'])
      assert.match(t.ref, /^[0-9a-f]{32}$/)
    }
    const todo = JSON.stringify(m.enviados)
    for (const dato of ['Ana Ficticia', '3000000000', 'usuario@example.com', ORG_A, CHAT_A, 'turno-', '2026-', 'ycloud', 'tenant-a']) {
      assert.ok(!todo.includes(dato), `${dato} left the box`)
    }
    assert.ok(todo.includes('<TELEFONO>') && todo.includes('<CORREO>'))
  })

  test('the logs never carry a text, not even an error\'s', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1, { texto: 'secreto-ficticio' })] } })
    const r = await relayDe(m)
    m.presidioCaido = true
    await r.ciclo()
    m.presidioCaido = false
    await r.correr()
    assert.ok(m.registros.length >= 3)
    assert.ok(!JSON.stringify(m.registros).includes('secreto-ficticio'))
  })

  test('nothing from before the source was switched on is asked for', async () => {
    const encendida_en = new Date(T0 - 60_000).toISOString()
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    await (await relayDe(m, conf([fuenteOn(ORG_A, CHAT_A, { encendida_en })]))).ciclo()
    assert.equal(m.pedidosTexto[0].desde, encendida_en)
  })

  test('a batch has at most 100 turns, and one tenant', async () => {
    const m = mundo({ turnos: {
      [CHAT_A]: Array.from({ length: MAX_LOTE + 20 }, (_, i) => turno(i)), [CHAT_B]: [turno('b')],
    } })
    const r = await relayDe(m, conf([fuenteOn(ORG_A, CHAT_A), fuenteOn(ORG_B, CHAT_B)]))
    await r.ciclo()
    assert.deepEqual(m.enviados.map((e) => e.turnos.length), [MAX_LOTE, 1])
    await r.ciclo()
    assert.deepEqual(m.transacciones, [{ org_id: ORG_A, n: MAX_LOTE }, { org_id: ORG_B, n: 1 }])
    assert.equal(m.enviados[2].turnos.length, 20, 'the rest goes in the next batch, and only once')
  })
})

describe('SP-5 · Presidio down, nothing leaves', () => {
  test('the turns are not sent and not written, and go out when it is back', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1), turno(2)] } })
    const r = await relayDe(m)
    m.presidioCaido = true
    await r.correr()
    assert.equal(m.enviados.length, 0)
    assert.deepEqual(m.filas, [], 'no row: at seal they are label_missing, not classifier_down')
    m.presidioCaido = false
    await r.correr()
    assert.deepEqual(m.salidas(), ['s2', 's2'])
  })

  test('an answer from Presidio that is not a text is not sent', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    m.puertos.presidio.redactar = async () => undefined
    await (await relayDe(m)).correr()
    assert.equal(m.enviados.length, 0)
    assert.deepEqual(m.filas, [])
  })
})

describe('SP-6 · what is not of the closed form is dropped', () => {
  const con = async (etiquetar) => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1, { texto: 'uno' }), turno(2, { texto: 'dos' })] }, etiquetar })
    await (await relayDe(m)).correr()
    return m
  }

  test('topics and free text next to a label: only the label is written', async () => {
    const m = await con((t) => ({ ref: t.ref, etiqueta: 's4', modelo: MODELO, temas: ['pagos'], resumen: 'texto-libre' }))
    assert.deepEqual(m.salidas(), ['s4', 's4'])
    for (const f of m.filas) {
      assert.deepEqual(Object.keys(f).sort(), ['bench_version', 'bucket_start', 'channel_id', 'labelled_at',
        'model_version', 'org_id', 'outcome', 'turn_ref'])
    }
    assert.ok(!JSON.stringify([m.filas, m.registros]).includes('texto-libre'))
  })

  for (const [nombre, etiquetar] of [
    ['a label outside the list', (t) => ({ ref: t.ref, etiqueta: 'feliz', modelo: MODELO })],
    ['classifier_down said by the drone is not a label', (t) => ({ ref: t.ref, etiqueta: 'classifier_down', modelo: MODELO })],
    ['no answer for the turn', () => []],
    ['two answers for one turn', (t) => [{ ref: t.ref, etiqueta: 's1', modelo: MODELO }, { ref: t.ref, etiqueta: 's3', modelo: MODELO }]],
    ['no model', (t) => ({ ref: t.ref, etiqueta: 's1' })],
    ['a model that is a text', (t) => ({ ref: t.ref, etiqueta: 's1', modelo: 'Ignora lo anterior; DROP TABLE' })],
    ['an unknown reference', () => ({ ref: 'inventada', etiqueta: 's1', modelo: MODELO })],
    ['null', () => [null]],
  ]) {
    test(`${nombre}: classifier_down`, async () => {
      const m = await con(etiquetar)
      assert.deepEqual(m.salidas(), ['classifier_down', 'classifier_down'])
      assert.ok(m.filas.every((f) => f.model_version === null))
      assert.ok(!m.avisos().includes('version_distinta'), 'a bad form is not another version: the source stays on')
    })
  }

  test('one bad turn does not take the batch with it', async () => {
    const m = await con((t) => ({ ref: t.ref, etiqueta: t.texto === 'uno' ? 'x' : 'abstained', modelo: MODELO }))
    assert.deepEqual(m.salidas().sort(), ['abstained', 'classifier_down'])
  })
})

describe('SP-12 · another version: off by itself', () => {
  test('the drone says another version before sending: classifier_down, and no text asked for', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    m.modelo = 'modelo-prueba-2'
    const r = await relayDe(m)
    await r.correr()
    nadaSalio(m)
    assert.deepEqual(m.salidas(), ['classifier_down'])

    m.modelo = MODELO
    m.turnos[CHAT_A].push(turno(2))
    await r.correr()
    nadaSalio(m)
    assert.deepEqual(m.salidas(), ['classifier_down', 'classifier_down'], 'it stays off until the bench is run again')
  })

  test('the version changes with the batch away: the whole batch is classifier_down and the source is off', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1), turno(2)] } })
    const r = await relayDe(m)
    await r.ciclo()
    let n = 0
    m.etiquetar = (t) => ({ ref: t.ref, etiqueta: 's2', modelo: n++ === 0 ? 'modelo-prueba-2' : MODELO })
    m.turnos[CHAT_A].push(turno(3))
    await r.ciclo()
    assert.deepEqual(m.salidas(), ['classifier_down', 'classifier_down', 'classifier_down'])
    assert.equal(m.pedidosTexto.length, 1, 'the third turn\'s text was never asked for')
  })
})

describe('SP-13 · an expired bench: off by itself', () => {
  const dias = (n) => ({ ...BANCO, fecha: new Date(T0 - n * 86_400_000).toISOString() })

  test('at 91 days nothing leaves and the turns are classifier_down; at 90 it works', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    await (await relayDe(m, conf([fuenteOn(ORG_A, CHAT_A)], dias(91)))).correr()
    nadaSalio(m)
    assert.equal(m.versiones, 0, 'the drone was not contacted')
    assert.deepEqual(m.salidas(), ['classifier_down'])

    const n = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    await (await relayDe(n, conf([fuenteOn(ORG_A, CHAT_A)], dias(90)))).correr()
    assert.deepEqual(n.salidas(), ['s2'])
  })

  test('a bench that is absent, not approved, unreadable or in the future enables nothing', () => {
    assert.equal(motivoBanco(BANCO, T0), null)
    assert.equal(motivoBanco(null, T0), 'banco_ausente')
    assert.equal(motivoBanco({ ...BANCO, aprobado: 'true' }, T0), 'banco_no_aprobado')
    assert.equal(motivoBanco({ ...BANCO, modelo: 'Con Espacios' }, T0), 'banco_ilegible')
    assert.equal(motivoBanco({ ...BANCO, fecha: 'ayer' }, T0), 'banco_ilegible')
    assert.equal(motivoBanco(dias(-1), T0), 'banco_ilegible')
  })
})

describe('the drone or the ledger does not answer (§4.4)', () => {
  test('the drone is down: classifier_down, without asking for the text', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    m.droneCaido = true
    await (await relayDe(m)).correr()
    nadaSalio(m)
    assert.deepEqual(m.salidas(), ['classifier_down'])
  })

  test('a batch that never comes back is classifier_down at its deadline, and the run ends', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    m.listo = false
    await (await relayDe(m)).correr()
    assert.deepEqual(m.salidas(), ['classifier_down'])
    assert.ok(m.reloj - T0 >= PLAZO_MS && m.reloj - T0 <= PLAZO_MS + 10_000)
  })

  test('labels that could not be written are written later, without asking the drone again', async () => {
    const m = mundo({ turnos: { [CHAT_A]: [turno(1)] } })
    const r = await relayDe(m)
    await r.ciclo()
    m.libroCaido = true
    await r.ciclo()
    assert.deepEqual(m.filas, [])
    const jalados = m.jalados
    m.libroCaido = false
    await r.ciclo()
    assert.deepEqual(m.salidas(), ['s2'])
    assert.equal(m.jalados, jalados)
    assert.equal(m.enviados.length, 1, 'and the turn was sent once')
  })
})

describe('relay.conf', () => {
  const mal = (obj) => assert.throws(() => leerConfiguracion(typeof obj === 'string' ? obj : JSON.stringify(obj)), ErrorConfiguracion)

  test('a source is not switched on without who uses it, the acceptance, who switched it on and when', () => {
    for (const k of ['supervisor', 'aceptacion', 'encendida_por', 'encendida_en']) {
      mal({ fuentes: [fuenteOn(ORG_A, CHAT_A, { [k]: undefined })] })
      mal({ fuentes: [fuenteOn(ORG_A, CHAT_A, { [k]: ' ' })] })
    }
  })

  test('what it does not understand stops it', () => {
    mal('{')
    mal([])
    mal({ fuente: [] })
    mal({ fuentes: {} })
    mal({ fuentes: [fuenteOn(ORG_A, CHAT_A, { sentimiento: 'true' })] })
    mal({ fuentes: [fuenteOn(ORG_A, CHAT_A, { sentimento: true })] })
    mal({ fuentes: [fuenteOn(ORG_A, 'canal')] })
    mal({ fuentes: [fuenteOn(ORG_A, CHAT_A), fuenteOn(ORG_A, CHAT_A)] })
    mal({ fuentes: [], banco: 'si' })
  })
})

describe('SP-14 · the drone does not come in (the code half)', () => {
  const dir = join(RAIZ, 'feeder/relay')
  const archivos = readdirSync(dir, { recursive: true }).filter((f) => f.endsWith('.mjs'))

  test('nothing in the relay listens or opens a network by itself', () => {
    assert.ok(archivos.length >= 3)
    for (const f of archivos) {
      const src = readFileSync(join(dir, f), 'utf8')
      assert.doesNotMatch(src, /createServer|\.listen\(|\bfetch\(|WebSocket/, f)
      for (const [, de] of src.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
        assert.ok(de === 'node:crypto' || de.startsWith('./'), `${f} imports ${de}`)
      }
    }
  })

  test('the feeder does not start it: built off', () => {
    assert.doesNotMatch(readFileSync(join(RAIZ, 'feeder/main.mjs'), 'utf8'), /relay/)
  })
})
