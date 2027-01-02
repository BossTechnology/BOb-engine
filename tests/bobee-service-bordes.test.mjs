// BObee · the edges of the inference service, against docs/bobee-inference.md
// §8.2: BS-4, BS-5, BS-6 and BS-9, and the contract with bob-web. No database:
// the core's isolation is measured in tests/bobee-service.test.mjs. GoTrue,
// Presidio and the drone are servers on loopback (tests/helpers-inferencia).

import { test, describe, before, after, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { makeCertificates } from './helpers/vecinos-falso.mjs'
import {
  vecinoHttp, vecinoDrone, gotrueSano, presidioSano, droneSano, poolFalso, token,
  ORG_A, ORG_B, CANAL_A, USUARIO, MODELO,
} from './helpers-inferencia/vecinos.mjs'
import { crearServicio } from '../inferencia/servicio.mjs'
import { crearServidor, celdasDe, MAX_CUERPO, MAX_EN_CURSO } from '../inferencia/servidor.mjs'
import { crearVerificador } from '../inferencia/bordes/gotrue.mjs'
import { crearPresidio, tapar } from '../inferencia/bordes/presidio.mjs'
import { crearDrone, MAX_RESPUESTA } from '../inferencia/bordes/drone.mjs'
import { crearInterruptor, leerConfiguracion, ErrorConfiguracion } from '../inferencia/bordes/interruptor.mjs'
import { leerEntorno, montar } from '../inferencia/main.mjs'

const DIA = 86_400_000
const hace = (dias) => new Date(Date.now() - dias * DIA).toISOString()
const banco = (extra = {}) => ({ modelo: MODELO, version: 'banco-1', fecha: hace(10), aprobado: true, ...extra })
const orgOn = (extra = {}) => ({ org_id: ORG_A, bobee: true, aceptacion: 'ACTA-DEMO-1', encendida_por: 'Persona Demo', encendida_en: hace(5), ...extra })
const PREGUNTA = 'Soy usuario@example.com 😀 cédula 12.345.678, llámame al 3001234567, ¿cuántos resueltos hay?'
const SEMBRADOS = ['usuario@example.com', '12.345.678', '3001234567']

let certs, gotrue, presidio, drone
const abiertos = []

before(async () => {
  certs = makeCertificates()
  gotrue = await vecinoHttp(gotrueSano)
  presidio = await vecinoHttp(presidioSano)
  drone = await vecinoDrone(certs, droneSano())
})
after(async () => {
  await Promise.all([gotrue, presidio, drone].map((v) => v.cerrar()))
  certs.remove()
})
beforeEach(() => {
  Object.assign(gotrue, { responder: gotrueSano, conexiones: 0, pedidos: [] })
  Object.assign(presidio, { responder: presidioSano, conexiones: 0, pedidos: [] })
  Object.assign(drone, { responder: droneSano(), conexiones: 0, pedidos: [] })
})
afterEach(async () => { for (const c of abiertos.splice(0)) await c() })

const clienteDrone = (extra = {}) => {
  const d = crearDrone({ url: drone.url, ca: certs.ca, ...certs.client, comprobarModelo: () => {}, plazoMs: 2_000, pausaMs: 5, ...extra })
  abiertos.push(async () => d.cerrar())
  return d
}

// The whole service behind its door, asked as bob-web asks it.
async function levantar({ conf = { organizaciones: [orgOn()], banco: banco() }, org = ORG_A, pool = poolFalso(), plazoDrone = 2_000 } = {}) {
  const lineas = []
  const registrar = (e) => lineas.push(JSON.stringify(e))
  const interruptor = crearInterruptor(leerConfiguracion(JSON.stringify(conf)), { registrar })
  const servidor = crearServidor(crearServicio({
    pool, registrar, encendido: interruptor.encendido,
    verificarToken: crearVerificador({ url: gotrue.url, orgDeLaCaja: org }),
    presidio: crearPresidio({ url: presidio.url, plazoMs: 1_000 }),
    drone: clienteDrone({ comprobarModelo: interruptor.comprobarModelo, plazoMs: plazoDrone }),
  }))
  return { ...await abrir(servidor), lineas, pool }
}
async function abrir(servidor) {
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok))
  abiertos.push(() => new Promise((ok) => { servidor.closeAllConnections(); servidor.close(ok) }))
  const url = `http://127.0.0.1:${servidor.address().port}`
  const preguntar = async (question = PREGUNTA, { jwt = token(), extra = {} } = {}) => {
    const r = await fetch(`${url}/preguntar`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) },
      body: JSON.stringify({ question, ...extra }),
    })
    return { http: r.status, ...(await r.json()) }
  }
  return { url, preguntar }
}

describe('BS-4 · Presidio goes before anything leaves', () => {
  test('the drone gets the question without the personal data sown in it', async () => {
    const s = await levantar()
    assert.equal((await s.preguntar()).status, 'answered')
    assert.equal(drone.pedidos.length, 2)
    const salio = JSON.stringify(drone.pedidos)
    for (const d of [...SEMBRADOS, ORG_A, CANAL_A, USUARIO, 'firma-de-prueba']) assert.ok(!salio.includes(d), `${d} left the box`)
    for (const p of drone.pedidos) {
      assert.equal(p.cuerpo.pregunta, 'Soy <EMAIL_ADDRESS> 😀 cédula <CO_CEDULA>, llámame al <PHONE_NUMBER>, ¿cuántos resueltos hay?')
    }
  })

  for (const [nombre, responder] of [
    ['an error', () => [500, {}]], ['no JSON', () => [200, '<html>']], ['no list', () => [200, { entities: [] }]],
    ['a redirect', () => [302, '', { location: 'http://127.0.0.1:1/' }]],
    ['a finding outside the text', () => [200, [{ entity_type: 'PERSON', start: 0, end: 9999 }]]],
    ['no answer', () => null],
  ]) {
    test(`Presidio gives ${nombre}: unavailable, and the drone gets no connection`, async () => {
      presidio.responder = responder
      const s = await levantar()
      assert.deepEqual(await s.preguntar(), { http: 200, status: 'unavailable' })
      assert.equal(drone.conexiones, 0)
    })
  }

  test('overlapping findings leave nothing between them', () => {
    const f = (entity_type, start, end) => ({ entity_type, start, end })
    assert.equal(tapar('abcdefghij', [f('B', 4, 8), f('A', 2, 6)]), 'ab<A>ij')
    assert.equal(tapar('abcdefghij', [f('A', 0, 10), f('B', 3, 4)]), '<A>')
    assert.equal(tapar('abcd', [f('A', 0, 2), f('B', 2, 4)]), '<A><B>')
    assert.equal(tapar('sin nada', []), 'sin nada')
    assert.throws(() => tapar('abc', [f('texto libre', 0, 1)]))
  })
})

describe('BS-5 · switched off, nothing leaves', () => {
  for (const [nombre, conf] of [
    ['an empty configuration', {}],
    ['the organization says false', { organizaciones: [orgOn({ bobee: false })], banco: banco() }],
    ['another organization is on', { organizaciones: [orgOn({ org_id: ORG_B })], banco: banco() }],
    ['no bench', { organizaciones: [orgOn()] }],
    ['a bench of 91 days', { organizaciones: [orgOn()], banco: banco({ fecha: hace(91) }) }],
    ['a bench not approved', { organizaciones: [orgOn()], banco: banco({ aprobado: false }) }],
  ]) {
    test(`${nombre}: unavailable, no connection to Presidio or the drone, no query`, async () => {
      const s = await levantar({ conf })
      assert.deepEqual(await s.preguntar(), { http: 200, status: 'unavailable' })
      assert.equal(presidio.conexiones + drone.conexiones, 0)
      assert.deepEqual(s.pool.orgs, [])
    })
  }
})

describe('BS-6 · what comes back goes through Presidio', () => {
  test('personal data in the drone\'s answer reaches bob-web redacted', async () => {
    drone.responder = droneSano({ texto: 'Escriba a usuario@example.com o al 3001234567.' })
    const r = await (await levantar()).preguntar()
    assert.equal(r.answer, 'Escriba a <EMAIL_ADDRESS> o al <PHONE_NUMBER>.')
  })
})

describe('BS-9 · another version of the model: off until the bench is run again', () => {
  test('said while choosing: unavailable, no query of the plan, and off from then on', async () => {
    drone.responder = droneSano({ modelo: 'modelo-prueba-2' })
    const s = await levantar()
    assert.equal((await s.preguntar()).status, 'unavailable')
    assert.equal(drone.pedidos.length, 1, 'the counts never left')
    drone.responder = droneSano()
    assert.equal((await s.preguntar()).status, 'unavailable')
    assert.equal(drone.pedidos.length, 1, 'the drone is not asked again')
    assert.ok(s.lineas.some((l) => l.includes('version_distinta')))
  })

  test('said while writing the answer: the answer is not given', async () => {
    drone.responder = (p) => droneSano({ modelo: p.ruta.endsWith('/elegir') ? MODELO : 'modelo-prueba-2' })(p)
    assert.equal((await (await levantar()).preguntar()).status, 'unavailable')
  })

  test('an answer that does not say its model is not trusted', async () => {
    drone.responder = () => [200, { plan: { consulta: 'resumen_hoy', parametros: {} } }]
    assert.equal((await (await levantar()).preguntar()).status, 'unavailable')
  })
})

describe('GoTrue · who asks (BQ-4, F-116)', () => {
  const org = async (jwt, caja) => (await crearVerificador({ url: gotrue.url, orgDeLaCaja: caja, plazoMs: 500 })(jwt)).org_id

  test('the organization is the token\'s; without one, the box\'s; and they must agree', async () => {
    assert.equal(await org(token({ org_id: ORG_B }), null), ORG_B)
    assert.equal(await org(token(), ORG_A), ORG_A)
    assert.equal(await org(token({ org_id: ORG_A }), ORG_A), ORG_A)
    await assert.rejects(org(token({ org_id: ORG_B }), ORG_A))
    await assert.rejects(org(token({ org_id: 'x' }), ORG_A))
    await assert.rejects(org(token(), null))
  })

  test('a token GoTrue refuses, or no answer from it, is nobody', async () => {
    const falso = token().replace('firma-de-prueba', 'otra')
    await assert.rejects(org(falso, ORG_A))
    for (const responder of [() => [500, {}], () => [200, {}], () => [302, '', { location: '/user' }], () => null]) {
      gotrue.responder = responder
      await assert.rejects(org(token(), ORG_A))
    }
  })

  test('what is not a JWT is not even sent', async () => {
    for (const t of ['', 'a.b', 'a.b.c\r\nx: y', `${'a'.repeat(9_000)}.b.c`, null]) await assert.rejects(org(t, ORG_A))
    assert.equal(gotrue.conexiones, 0)
  })

  test('an org_id in the body of the request changes nothing', async () => {
    const s = await levantar()
    await s.preguntar(PREGUNTA, { extra: { org_id: ORG_B } })
    assert.deepEqual([...new Set(s.pool.orgs)], [ORG_A])
  })
})

describe('the drone, over mutual TLS', () => {
  const pedido = { pregunta: 'x', catalogo: {}, canales: [] }

  test('without the box\'s certificate, or with another CA, there is no conversation', async () => {
    await assert.rejects(clienteDrone({ ...certs.intruder }).elegir(pedido))
    await assert.rejects(clienteDrone({ ca: certs.intruder.cert }).elegir(pedido))
    assert.equal(drone.pedidos.length, 0)
    assert.throws(() => clienteDrone({ url: gotrue.url }), /https/)
    assert.throws(() => clienteDrone({ cert: undefined }))
    assert.throws(() => clienteDrone({ comprobarModelo: undefined }))
  })

  test('a drone still working is asked again, on the box\'s own connection', async () => {
    let n = 0
    drone.responder = ({ metodo, ruta }) => {
      if (metodo === 'POST') return [202, { trabajo: 'trabajo-1' }]
      assert.equal(ruta, '/v1/trabajos/trabajo-1')
      return ++n < 3 ? [202, { trabajo: 'trabajo-1' }] : [200, { modelo: MODELO, plan: { a: 1 } }]
    }
    assert.deepEqual(await clienteDrone().elegir(pedido), { a: 1 })
    assert.equal(n, 3)
  })

  test('one that never finishes, never answers or names a path as its job ends at the deadline or before', async () => {
    const t0 = performance.now()
    drone.responder = () => [202, { trabajo: 't' }]
    await assert.rejects(clienteDrone({ plazoMs: 150 }).elegir(pedido))
    drone.responder = () => null
    await assert.rejects(clienteDrone({ plazoMs: 150 }).elegir(pedido))
    drone.responder = () => [202, { trabajo: '../../otra' }]
    await assert.rejects(clienteDrone().elegir(pedido))
    assert.ok(performance.now() - t0 < 1_500)
    assert.ok(drone.pedidos.every((p) => !p.ruta.includes('otra')))
  })

  test('an answer over the limit is cut before it is parsed; an error or a redirect is no plan', async () => {
    for (const responder of [
      () => [200, JSON.stringify({ modelo: MODELO, plan: 'x'.repeat(MAX_RESPUESTA) })],
      () => [500, { modelo: MODELO, plan: {} }], () => [307, '', { location: gotrue.url }], () => [200, 'null'],
    ]) {
      drone.responder = responder
      await assert.rejects(clienteDrone().elegir(pedido))
    }
    assert.equal(gotrue.conexiones, 0, 'no redirect was followed')
  })
})

describe('the door, as bob-web reads it', () => {
  test('an answer, with its cells and the real channel', async () => {
    drone.responder = droneSano({ plan: { consulta: 'estado_metrica', parametros: { metric: 'resolved', actor_type: 'human' } } })
    const pool = poolFalso([
      { channel_id: CANAL_A, hora: '2026-12-31 08:00', state: 'observed', valor: '12', segundos_promedio: null, provisional: true,
        estados: [{ state: 'not_observed', reasons: ['no_liveness'], celdas: 3 }, { state: 'observed', reasons: [], celdas: 8 },
          { state: 'observed', reasons: ['lag_not_declared'], celdas: 1 }] },
      { channel_id: CANAL_A, hora: '2026-12-31 09:00', state: 'not_observed', valor: null, segundos_promedio: null, provisional: false,
        estados: [{ state: 'not_observed', reasons: null, celdas: 12 }] },
    ])
    assert.deepEqual(await (await levantar({ pool })).preguntar(), {
      http: 200, status: 'answered', answer: 'Hoy hubo 12.', cells: [
        { metric: 'resolved', actor_type: 'human', channel_id: CANAL_A, state: 'observed', reasons: ['lag_not_declared'], value: 12, mean_seconds: null },
        { metric: 'resolved', actor_type: 'human', channel_id: CANAL_A, state: 'not_observed', reasons: [], value: null, mean_seconds: null },
      ],
    })
  })

  test('the cells of the other queries: a count of cells is not a figure', () => {
    const canales = { 'canal-1': CANAL_A }
    assert.deepEqual(celdasDe({ consulta: 'canales', parametros: {}, canales, filas: [{ channel_id: CANAL_A }] }), [])
    assert.deepEqual(celdasDe({ consulta: 'celdas_por_estado', parametros: { state: 'pending' }, canales, filas: [{ channel_id: CANAL_A, metric: 'resolved', celdas: 7 }] }),
      [{ metric: 'resolved', actor_type: null, channel_id: CANAL_A, state: 'pending', reasons: [], value: null, mean_seconds: null }])
    assert.deepEqual(celdasDe({ consulta: 'resumen_hoy', parametros: { canal: 'canal-1' }, canales, filas: [{ metric: 'resolved', actor_type: 'asa', state: 'observed', celdas: 2, valor: '0' }] }),
      [{ metric: 'resolved', actor_type: 'asa', channel_id: CANAL_A, state: 'observed', reasons: [], value: 0, mean_seconds: null }])
    // The sum over no observed cell is NULL in the base: absent, not zero.
    assert.equal(celdasDe({ consulta: 'resumen_hoy', parametros: {}, canales, filas: [{ metric: 'resolved', actor_type: 'asa', state: 'not_observed', celdas: 2, valor: null }] })[0].value, null)
  })

  test('a duration gives its samples in value and its time in mean_seconds (F-124)', () => {
    const canales = { 'canal-1': CANAL_A }
    const celda = (fila, consulta = 'estado_metrica') => celdasDe({ consulta, parametros: { metric: 'response_time', actor_type: 'human' }, canales, filas: [fila] })[0]
    const fila = { channel_id: CANAL_A, hora: '2026-12-31 08:00', state: 'observed', estados: [], valor: '10', segundos_promedio: '19.0', provisional: false }
    for (const consulta of ['estado_metrica', 'resumen_hoy']) {
      const c = celda(fila, consulta)
      assert.deepEqual([c.value, c.mean_seconds], [10, 19], consulta)
    }
    // No sample: no time. A mean of zero seconds is a figure.
    assert.equal(celda({ ...fila, valor: '0', segundos_promedio: null }).mean_seconds, null)
    assert.equal(celda({ ...fila, segundos_promedio: '0.0' }).mean_seconds, 0)
  })

  test('a plan outside the catalog is rejected with a fixed text', async () => {
    drone.responder = droneSano({ plan: { consulta: 'DROP TABLE', parametros: {} } })
    const r = await (await levantar()).preguntar()
    assert.equal(r.status, 'rejected')
    assert.ok(!r.message.includes('DROP'))
  })

  test('no token is 401; another path, method or body gives nothing', async () => {
    const s = await levantar()
    assert.deepEqual(await s.preguntar(PREGUNTA, { jwt: null }), { http: 401, status: 'unauthorized' })
    const est = async (ruta, init) => (await fetch(s.url + ruta, init)).status
    assert.equal(await est('/salud'), 200)
    assert.equal(await est('/otra'), 404)
    assert.equal(await est('/preguntar'), 405)
    assert.equal(await est('/preguntar', { method: 'POST', body: '{' }), 400)
    assert.equal(await est('/preguntar', { method: 'POST', body: JSON.stringify({ question: 'x'.repeat(MAX_CUERPO) }) }), 400)
    assert.equal(drone.conexiones, 0)
  })

  test('past the queue, unavailable at once', async () => {
    let soltar
    const freno = new Promise((ok) => { soltar = ok })
    const s = await abrir(crearServidor({ preguntar: async () => { await freno; return { estado: 'no_disponible' } } }))
    const cola = Array.from({ length: MAX_EN_CURSO }, () => s.preguntar())
    await new Promise((ok) => setTimeout(ok, 100))
    const r = await Promise.race([s.preguntar(), new Promise((ok) => setTimeout(() => ok('held'), 1_000))])
    soltar()
    await Promise.all(cola)
    assert.deepEqual(r, { http: 200, status: 'unavailable' })
  })

  test('the logs carry no question, answer or token (BS-8, with the real edges)', async () => {
    drone.responder = droneSano({ texto: 'respuesta-reconocible' })
    const s = await levantar()
    await s.preguntar('pregunta-reconocible')
    drone.responder = () => [500, { error: 'pregunta-reconocible' }]
    await s.preguntar('pregunta-reconocible')
    assert.equal(s.lineas.length, 2)
    for (const t of ['reconocible', 'firma-de-prueba']) assert.ok(!s.lineas.join().includes(t))
  })
})

describe('configuration', () => {
  test('BObee is not switched on without the acceptance, who and when; what is not understood stops it', () => {
    const mal = (c) => assert.throws(() => leerConfiguracion(typeof c === 'string' ? c : JSON.stringify(c)), ErrorConfiguracion, JSON.stringify(c))
    for (const k of ['aceptacion', 'encendida_por', 'encendida_en']) mal({ organizaciones: [orgOn({ [k]: ' ' })] })
    for (const c of ['{', [], { organizacion: [] }, { organizaciones: {} }, { organizaciones: [orgOn({ bobee: 'true' })] },
      { organizaciones: [orgOn({ boobee: true })] }, { organizaciones: [orgOn(), orgOn()] }, { banco: 'si' },
      { drone: { url: 'http://drone.example.test' } }, { drone: { url: 'https://u:p@drone.example.test' } },
      { drone: { url: 'https://drone.example.test/ruta' } }]) mal(c)
  })

  const ficheros = {
    '/conf': JSON.stringify({ organizaciones: [orgOn()], banco: banco(), drone: { url: 'https://drone.example.test' } }),
    '/clave': 'BOB_AI_RO_CLAVE=clave-de-prueba-no-real\n', '/pem': 'pem-de-prueba',
  }
  const leer = (r) => { if (!(r in ficheros)) throw Object.assign(new Error(r), { code: 'ENOENT' }); return ficheros[r] }
  const completo = {
    BOB_INFERENCIA_CONF: '/conf', BOB_GOTRUE_URL: 'http://gotrue.example.test:9999', BOB_ORG_ID: ORG_A,
    BOB_PRESIDIO_URL: 'http://presidio.example.test:3000', BOB_AI_RO_ENV_FILE: '/clave', BOB_AI_RO_DB_HOST: 'db.example.test',
    BOB_DRONE_CA_FILE: '/pem', BOB_DRONE_CERT_FILE: '/pem', BOB_DRONE_KEY_FILE: '/pem',
  }

  test('switched on, it asks for everything it needs, by name and without a value', () => {
    const c = leerEntorno(completo, leer)
    assert.equal(c.db.user, 'bob_ai_ro')
    assert.equal(c.db.password, 'clave-de-prueba-no-real')
    for (const n of Object.keys(completo).filter((k) => !['BOB_INFERENCIA_CONF', 'BOB_ORG_ID'].includes(k))) {
      assert.throws(() => leerEntorno({ ...completo, [n]: undefined }, leer), (e) => e instanceof ErrorConfiguracion && e.message.includes(n))
    }
    assert.throws(() => leerEntorno({ ...completo, BOB_AI_RO_CLAVE: 'en-variable' }, leer), (e) => !e.message.includes('en-variable'))
  })

  test('switched off, it starts with GoTrue\'s address alone and answers unavailable', async () => {
    const lineas = []
    const s = await abrir(montar(leerEntorno({ BOB_GOTRUE_URL: gotrue.url, BOB_ORG_ID: ORG_A }), { registrar: (e) => lineas.push(e) }))
    assert.deepEqual(await s.preguntar(), { http: 200, status: 'unavailable' })
    assert.equal(lineas[0].motivo, 'apagado')
    assert.equal(presidio.conexiones + drone.conexiones, 0)
  })
})
