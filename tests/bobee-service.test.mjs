// BObee · the inference service core · docs/bobee-inference.md §3, §4, §5, §8.2.
//
// The service runs as a test user that is a member of bob_ai_ro (CI does not
// run the LOGIN step of §6.3), through a real pg.Pool against the local stack.
// GoTrue, Presidio and the drone are fakes (tests/helpers-inferencia/): no
// model, no real Presidio, no network. Built off: nothing here turns BObee on
// anywhere but in this file.
//
// Each test was seen failing before it was trusted; the table is in
// contract-amendments.md, "BOb-45 · T-3 · El núcleo del servicio de BObee".
// BS-4, BS-5, BS-6 and BS-9 (the edges) are T-4's.
//
// What it creates it removes: the test user is dropped in `after`, and the
// fixture is the shared two-tenant one every file reloads.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { connect, loadFixture, TENANT_A, TENANT_B, DB_URL, REPO_ROOT } from './helpers/db.mjs'
import {
  tokensFalsos, presidioFalso, droneFalso, registroFalso, poolEspia,
  fijarClaimSaboteado, fijarClaimNoJson,
} from './helpers-inferencia/falsos.mjs'
import { CONSULTAS, METRICS, STATES, ACTOR_TYPES, MAX_FILAS, describirCatalogo } from '../inferencia/catalogo.mjs'
import { validarPlan } from '../inferencia/plan.mjs'
import { crearServicio, RESPUESTAS } from '../inferencia/servicio.mjs'
import { TIMEOUT_MS, correrEnTenant } from '../inferencia/consulta.mjs'

// A throwaway user, never a credential of a box. The password is the test's.
const USUARIO = 'bobee_servicio_prueba'
const CLAVE = 'clave-de-prueba-no-real'

let db
let pools = []

async function dropUser() {
  await db.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${USUARIO}') THEN
      EXECUTE 'REVOKE bob_ai_ro FROM ${USUARIO}';
      EXECUTE 'DROP ROLE ${USUARIO}';
    END IF; END $$`)
}

before(async () => {
  db = await connect()
  await loadFixture(db)
  await dropUser()
  await db.query(`CREATE ROLE ${USUARIO} LOGIN INHERIT PASSWORD '${CLAVE}'`)
  await db.query(`GRANT bob_ai_ro TO ${USUARIO}`)
})

after(async () => {
  for (const p of pools) await p.end().catch(() => {})
  await dropUser()
  await db?.end()
})

// A pool of one connection by default: BS-1 needs two requests on the same one.
function nuevoPool(max = 1) {
  const url = new URL(DB_URL)
  url.username = USUARIO
  url.password = CLAVE
  const pool = new pg.Pool({ connectionString: url.href, max })
  pools.push(pool)
  return pool
}

const TOKENS = {
  'token-a': { org_id: TENANT_A, sub: 'usuario-a' },
  'token-b': { org_id: TENANT_B, sub: 'usuario-b' },
  'token-roto': { org_id: 'no-es-un-uuid', sub: 'usuario-x' },
}

// The suite's statement_timeout. bob.v_ai_cell_state computes the whole day
// for the tenant on every read, and on a loaded laptop that has taken from 1 s
// to 12 s (F-98). These tests measure isolation, not speed; the 2 s the box
// runs with is checked on its own below.
const TIMEOUT_PRUEBA = 60_000

// The service with every port faked and the switch on for both tenants.
function servicio({ plan, texto, pool = nuevoPool(), fijarClaim, timeoutMs = TIMEOUT_PRUEBA } = {}) {
  const tokens = tokensFalsos(TOKENS)
  const presidio = presidioFalso()
  const drone = droneFalso({ plan, texto })
  const registro = registroFalso()
  const espia = poolEspia(pool)
  const s = crearServicio({
    pool: espia,
    verificarToken: tokens.verificar,
    presidio,
    drone: drone.puertos,
    encendido: () => true,
    registrar: registro.registrar,
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(fijarClaim ? { fijarClaim } : {}),
  })
  return { s, tokens, presidio, drone, registro, espia }
}

// A read as bob_ai_ro under the sealed claim of §5, as postgres granted the
// role for one transaction that rolls back.
async function asAiRo(orgId, sql, params = []) {
  await db.query('BEGIN')
  try {
    await db.query('GRANT bob_ai_ro TO current_user')
    await db.query('SET LOCAL ROLE bob_ai_ro')
    await db.query(`SELECT set_config('request.jwt.claim', '', true)`)
    await db.query(`SELECT set_config('request.jwt.claims',
      json_build_object('org_id', $1::uuid, 'bob_tx', bob.ai_tx_seal())::text, true)`, [orgId])
    return (await db.query(sql, params)).rows
  } finally {
    await db.query('ROLLBACK')
  }
}

const PLAN_RESUMEN = { consulta: 'resumen_hoy', parametros: {} }

async function channelsOf(orgId) {
  const { rows } = await db.query('SELECT id::text FROM bob.channels WHERE org_id = $1 ORDER BY id', [orgId])
  return rows.map((r) => r.id)
}

// ── BS-1 ────────────────────────────────────────────────────────────────────
describe('BS-1 · two tenants, one connection (the integration test of ADR 0003)', () => {
  test('a request of A and then one of B on the same connection: B sees only B', async () => {
    const pool = nuevoPool(1)
    const { s, espia } = servicio({ plan: PLAN_RESUMEN, pool })
    const a = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    const b = await s.preguntar({ token: 'token-b', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    assert.equal(a.estado, 'respondida', JSON.stringify(a))
    assert.equal(b.estado, 'respondida', JSON.stringify(b))

    const pids = new Set(espia.consultas.map((c) => c.pid))
    assert.equal(pids.size, 1, 'the two requests did not share the connection')

    const canalesA = await channelsOf(TENANT_A)
    const canalesB = await channelsOf(TENANT_B)
    assert.ok(Object.values(a.canales).length > 0, 'A sees no channel, so it proves nothing')
    assert.ok(Object.values(b.canales).length > 0, 'B sees no channel, so it proves nothing')
    assert.ok(Object.values(a.canales).every((c) => canalesA.includes(c)), JSON.stringify(a.canales))
    assert.ok(Object.values(b.canales).every((c) => canalesB.includes(c)), JSON.stringify(b.canales))
    assert.ok(b.filas.length > 0, 'B read no rows, so it proves nothing')
    assert.ok(!JSON.stringify(b).includes(TENANT_A), 'B\'s answer names A')
    for (const id of canalesA) assert.ok(!JSON.stringify(b).includes(id), 'B\'s answer carries a channel of A')
  })

  test('every query runs in a read-only transaction that reads its claim back first', async () => {
    const { s, espia } = servicio({ plan: PLAN_RESUMEN })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    assert.equal(r.estado, 'respondida', JSON.stringify(r))
    const textos = espia.consultas.map((c) => c.texto)
    const catalogo = new Set(Object.values(CONSULTAS).map((c) => c.sql))
    const corridas = textos.map((t, i) => [t, i]).filter(([t]) => catalogo.has(t))
    assert.equal(corridas.length, 2, 'canales and the plan\'s query, each once')
    for (const [sql, i] of corridas) {
      const inicio = textos.lastIndexOf('BEGIN READ ONLY', i)
      assert.ok(inicio >= 0 && !textos.slice(inicio, i).includes('COMMIT'),
        `${sql.slice(0, 40)} ran outside a READ ONLY transaction`)
      const tx = espia.consultas.slice(inicio, i)
      assert.ok(tx.some((c) => /set_config\('statement_timeout'/.test(c.texto) && c.params[0] === `${TIMEOUT_PRUEBA}ms`),
        'no statement_timeout')
      assert.ok(tx.some((c) => /current_setting\('request\.jwt\.claims'/.test(c.texto)), 'no read-back')
      assert.equal(textos[i + 1], 'COMMIT')
    }
  })

  test('the box runs with a statement_timeout of 2 s (§3)', async () => {
    assert.equal(TIMEOUT_MS, 2000)
    const { s, espia } = servicio({ plan: PLAN_RESUMEN, timeoutMs: null })
    await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    const fijados = espia.consultas.filter((c) => /set_config\('statement_timeout'/.test(c.texto))
    assert.ok(fijados.length > 0)
    for (const c of fijados) assert.equal(c.params[0], '2000ms')
  })

  test('a query past its time is cut, says nothing of the base, and its connection is thrown away', async () => {
    const pool = nuevoPool()
    const pid = async () => (await correrEnTenant(pool, TENANT_A, 'SELECT pg_backend_pid() AS pid', []))[0].pid
    const antes = await pid()
    const t0 = performance.now()
    await assert.rejects(correrEnTenant(pool, TENANT_A, 'SELECT pg_sleep(20)', [], { timeoutMs: 100 }),
      (e) => e.motivo === 'base' && !/statement|timeout/.test(e.message))
    assert.ok(performance.now() - t0 < 5_000)
    assert.notEqual(await pid(), antes, 'the connection went back to the pool')
  })

  test('sabotage · the claim fixed with false and skipped on the second request: B is aborted', async () => {
    const pool = nuevoPool(1)
    const { s, espia, drone, registro } = servicio({ plan: PLAN_RESUMEN, pool, fijarClaim: fijarClaimSaboteado() })
    const a = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    assert.equal(a.estado, 'respondida', JSON.stringify(a))
    const antes = espia.consultas.length
    const b = await s.preguntar({ token: 'token-b', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    assert.equal(b.estado, 'no_disponible', 'the read-back let a session claim of A through')
    assert.equal(b.texto, RESPUESTAS.no_disponible)
    const catalogo = new Set(Object.values(CONSULTAS).map((c) => c.sql))
    assert.equal(espia.consultas.slice(antes).filter((c) => catalogo.has(c.texto)).length, 0,
      'a catalog query ran under a claim that failed its read-back')
    assert.equal(drone.elegir.length, 1, 'B reached the drone')
    assert.ok(registro.lineas.at(-1).includes('"motivo":"claim"'), registro.lineas.at(-1))
    // The connection that carried the session claim is thrown away, not reused.
    assert.equal(pool.totalCount, 0, 'the connection went back to the pool')
  })

  test('a claim that is not JSON reaches neither the model nor the user with internal text', async () => {
    const { s, drone, registro } = servicio({ plan: PLAN_RESUMEN, fijarClaim: fijarClaimNoJson })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    assert.deepEqual(r, { estado: 'no_disponible', texto: RESPUESTAS.no_disponible })
    assert.equal(drone.elegir.length, 0)
    assert.equal(drone.redactar.length, 0)
    for (const l of registro.lineas) assert.doesNotMatch(l, /json|syntax|sintaxis|no es json/i, l)
  })

  test('the service never writes such a claim: an org_id that is not a UUID runs nothing', async () => {
    const { s, espia, drone } = servicio({ plan: PLAN_RESUMEN })
    const r = await s.preguntar({ token: 'token-roto', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    assert.equal(r.estado, 'no_autorizado')
    assert.equal(espia.consultas.length, 0)
    assert.equal(drone.elegir.length, 0)
  })
})

// ── BS-2 ────────────────────────────────────────────────────────────────────
describe('BS-2 · a plan outside the catalog runs nothing', () => {
  const malos = [
    ['an unknown id', { consulta: 'borrar_todo', parametros: {} }],
    ['a parameter outside its list', { consulta: 'estado_metrica', parametros: { metric: 'resolved', actor_type: 'robot' } }],
    ['a key too many in the parameters', { consulta: 'resumen_hoy', parametros: { canal: 'canal-1', orden: 'value' } }],
    ['a key too many in the plan', { consulta: 'resumen_hoy', parametros: {}, sql: 'SELECT 1' }],
    ['SQL inside a parameter', { consulta: 'celdas_por_estado', parametros: { state: "observed' OR 1=1 --" } }],
    ['a channel that is not an alias of this answer', { consulta: 'resumen_hoy', parametros: { canal: 'canal-99' } }],
    ['a channel_id in place of the alias', { consulta: 'resumen_hoy', parametros: { canal: 'aaaaaaaa-2222-4000-8000-000000000001' } }],
    ['a required parameter missing', { consulta: 'estado_metrica', parametros: { metric: 'resolved' } }],
    ['a value that is not a string', { consulta: 'celdas_por_estado', parametros: { state: ['observed'] } }],
    ['a null where a value goes', { consulta: 'resumen_hoy', parametros: { canal: null } }],
    ['no parameters object', { consulta: 'resumen_hoy' }],
    ['text that is not JSON', 'SELECT * FROM bob.channels'],
    ['a JSON array', '[1, 2]'],
    ['an inherited key', '{"consulta":"resumen_hoy","parametros":{},"__proto__":{"x":1}}'],
  ]

  for (const [que, plan] of malos) {
    test(`${que}: rejected, and no query after the plan`, async () => {
      const { s, espia, drone } = servicio({ plan })
      let marca = -1
      drone.despuesDeElegir(() => { marca = espia.consultas.length })
      const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
      assert.equal(r.estado, 'rechazada', JSON.stringify(r))
      assert.equal(r.texto, RESPUESTAS.rechazada)
      assert.ok(marca >= 0, 'the drone was never asked')
      assert.deepEqual(espia.consultas.slice(marca), [], 'the driver saw a query after a rejected plan')
      assert.equal(drone.redactar.length, 0)
    })
  }

  test('a good plan passes the same validator, so the rejections are not the validator refusing all', async () => {
    const r = validarPlan({ consulta: 'estado_metrica', parametros: { metric: 'resolved', actor_type: 'human', canal: 'canal-1' } }, ['canal-1'])
    assert.deepEqual(r, { ok: true, consulta: 'estado_metrica', parametros: { metric: 'resolved', actor_type: 'human', canal: 'canal-1' } })
    assert.equal(validarPlan('{"consulta":"canales","parametros":{}}', []).ok, true)
  })

  test('a question longer than 500 characters runs nothing and never leaves', async () => {
    const { s, espia, drone, presidio } = servicio({ plan: PLAN_RESUMEN })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: 'x'.repeat(501) } })
    assert.equal(r.estado, 'rechazada')
    assert.equal(espia.consultas.length + drone.elegir.length + presidio.llamadas.length, 0)
  })
})

// ── BS-3 ────────────────────────────────────────────────────────────────────
describe('BS-3 · the catalog is closed', () => {
  const fuente = readFileSync(join(REPO_ROOT, 'inferencia/catalogo.mjs'), 'utf8')

  test('the four queries of §4.2, and nothing else', () => {
    assert.deepEqual(Object.keys(CONSULTAS).sort(), ['canales', 'celdas_por_estado', 'estado_metrica', 'resumen_hoy'])
    assert.ok(Object.isFrozen(CONSULTAS))
    for (const c of Object.values(CONSULTAS)) assert.ok(Object.isFrozen(c) && Object.isFrozen(c.parametros))
  })

  test('every query text is a literal constant: no interpolation anywhere in the catalog', () => {
    assert.doesNotMatch(fuente, /\$\{/, 'a template interpolation in inferencia/catalogo.mjs')
    assert.doesNotMatch(fuente, /\.(concat|join|replace)\(|\+\s*['"`]|['"`]\s*\+/, 'a string built at run time')
    for (const [id, c] of Object.entries(CONSULTAS)) {
      assert.equal(typeof c.sql, 'string', id)
      assert.ok(fuente.includes(c.sql), `${id}: its text is not written out in the source`)
    }
  })

  test('every query reads only v_ai_* views, and each one exists', async () => {
    for (const [id, c] of Object.entries(CONSULTAS)) {
      const relaciones = [...c.sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_.]*)/gi)].map((m) => m[1])
      assert.ok(relaciones.length > 0, id)
      for (const r of relaciones) {
        assert.match(r, /^bob\.v_ai_[a-z0-9_]+$/, `${id} reads ${r}`)
        const { rows } = await db.query(`SELECT 1 FROM pg_views WHERE schemaname || '.' || viewname = $1`, [r])
        assert.equal(rows.length, 1, `${id}: ${r} is not a view`)
      }
      assert.doesNotMatch(c.sql, /;/, `${id}: more than one statement`)
    }
  })

  test('each query has as many $n as parameters it declares, numbered from 1, and a row cap', () => {
    for (const [id, c] of Object.entries(CONSULTAS)) {
      const usados = new Set([...c.sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])))
      const n = Object.keys(c.parametros).length
      assert.deepEqual([...usados].sort(), Array.from({ length: n }, (_, i) => i + 1), id)
      assert.equal(c.orden.length, n, `${id}: the binding order does not name every parameter`)
      assert.deepEqual([...c.orden].sort(), Object.keys(c.parametros).sort(), id)
      assert.match(c.sql, new RegExp(`LIMIT ${MAX_FILAS + 1}$`), `${id}: no cap of ${MAX_FILAS} + 1 rows`)
    }
  })

  test('every parameter names a closed list', () => {
    for (const [id, c] of Object.entries(CONSULTAS)) {
      for (const [p, d] of Object.entries(c.parametros)) {
        assert.ok(['metric', 'actor_type', 'state', 'canal'].includes(d.lista), `${id}.${p}: ${d.lista}`)
      }
    }
  })

  test('metric matches the metrics the view gives, in the base', async () => {
    const rows = await asAiRo(TENANT_A, `SELECT DISTINCT metric FROM bob.v_ai_cell_state ORDER BY 1`)
    assert.ok(rows.length > 0, 'the view gives nothing, so it proves nothing')
    assert.deepEqual([...METRICS].sort(), rows.map((r) => r.metric))
  })

  test('state matches the six states of Slice 3 §2, and every one is a value of the base', async () => {
    const doc = readFileSync(join(REPO_ROOT, 'docs/slice-3-absent-not-zero.md'), 'utf8')
    const s = doc.indexOf('## 2 · The states')
    const tabla = doc.slice(s, doc.indexOf('**`provisional`**', s))
    const delDoc = [...tabla.matchAll(/^\| [0-9—]+ \| `([a-z_]+)` \|/gm)].map((m) => m[1]).sort()
    assert.equal(delDoc.length, 6, 'the §2 table was not read')
    assert.deepEqual([...STATES].sort(), delDoc)
    for (const st of STATES) {
      const { rows } = await db.query(`SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'bob' AND p.prokind IN ('f', 'p') AND pg_get_functiondef(p.oid) LIKE '%''' || $1 || '''%' LIMIT 1`, [st])
      assert.equal(rows.length, 1, `${st} is written in no function of bob`)
    }
    for (const t of [TENANT_A, TENANT_B]) {
      const rows = await asAiRo(t, `SELECT DISTINCT state FROM bob.v_ai_cell_state`)
      for (const r of rows) assert.ok(STATES.includes(r.state), r.state)
    }
  })

  test('actor_type matches the base\'s list', async () => {
    const { rows } = await db.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint
      WHERE conrelid = 'bob.cell_catalog'::regclass AND pg_get_constraintdef(oid) LIKE '%applicable_actor_types <@%'`)
    assert.equal(rows.length, 1)
    const base = [...rows[0].d.matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort()
    assert.deepEqual([...ACTOR_TYPES].sort(), base)
  })

  test('every query runs as bob_ai_ro under a sealed claim', async () => {
    const valores = { metric: 'resolved', actor_type: 'human', state: 'observed', canal: null }
    for (const c of Object.values(CONSULTAS)) {
      await asAiRo(TENANT_A, c.sql, c.orden.map((p) => valores[c.parametros[p].lista]))
    }
  })

  test('what the drone is told of the catalog carries no data and no SQL', () => {
    const d = JSON.stringify(describirCatalogo(['canal-1']))
    assert.doesNotMatch(d, /SELECT|v_ai_|bob\./)
    assert.doesNotMatch(d, /[0-9a-f]{8}-[0-9a-f]{4}-/)
    assert.match(d, /canal-1/)
  })
})

// ── BS-7 ────────────────────────────────────────────────────────────────────
describe('BS-7 · the tenant comes from the token', () => {
  test('an org_id of B in the body of a request with A\'s token changes nothing', async () => {
    const plano = await servicio({ plan: PLAN_RESUMEN }).s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?' } })
    const { s, registro } = servicio({ plan: PLAN_RESUMEN })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: '¿Cómo va hoy?', org_id: TENANT_B, orgId: TENANT_B } })
    assert.equal(r.estado, 'respondida')
    assert.deepEqual(r.canales, plano.canales)
    const canalesA = await channelsOf(TENANT_A)
    assert.ok(Object.values(r.canales).every((c) => canalesA.includes(c)))
    assert.ok(!JSON.stringify(r).includes(TENANT_B))
    assert.ok(registro.lineas.every((l) => !l.includes(TENANT_B)))
    assert.ok(registro.lineas.some((l) => l.includes(TENANT_A)))
  })

  test('without a valid token nothing runs and nothing leaves', async () => {
    const { s, espia, drone, presidio } = servicio({ plan: PLAN_RESUMEN })
    for (const token of [undefined, '', 'token-desconocido']) {
      const r = await s.preguntar({ token, cuerpo: { pregunta: '¿Cómo va hoy?', org_id: TENANT_A } })
      assert.deepEqual(r, { estado: 'no_autorizado', texto: RESPUESTAS.no_autorizado })
    }
    assert.equal(espia.consultas.length + drone.elegir.length + presidio.llamadas.length, 0)
  })
})

// ── BS-8 ────────────────────────────────────────────────────────────────────
describe('BS-8 · the logs carry no text', () => {
  const PREGUNTA = 'Pregunta marcadora Zafiro: ¿cuántos resolvió Cliente Demo, 3001234567, usuario@example.com?'
  const RESPUESTA = 'Respuesta marcadora Obsidiana para Cliente Demo.'
  const huellas = ['Zafiro', 'Obsidiana', 'Cliente Demo', '3001234567', 'usuario@example.com',
    '<TELEFONO>', '<CORREO>', 'marcadora']

  test('after an answered question, its text and the answer\'s are in no line', async () => {
    const { s, registro } = servicio({ plan: { consulta: 'estado_metrica', parametros: { metric: 'resolved', actor_type: 'human', canal: 'canal-1' } }, texto: RESPUESTA })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: PREGUNTA } })
    assert.equal(r.estado, 'respondida', JSON.stringify(r))
    assert.ok(registro.lineas.length > 0, 'nothing was logged, so it proves nothing')
    const l = JSON.parse(registro.lineas.at(-1))
    assert.equal(l.consulta, 'estado_metrica')
    assert.deepEqual(l.parametros, { metric: 'resolved', actor_type: 'human', canal: 'canal-1' })
    assert.equal(l.org_id, TENANT_A)
    assert.equal(l.resultado, 'respondida')
    assert.equal(typeof l.latencias.total_ms, 'number')
    for (const linea of registro.lineas) for (const h of huellas) assert.ok(!linea.includes(h), `${h} in ${linea}`)
  })

  test('nor after a rejected plan that carries the text back', async () => {
    const { s, registro } = servicio({ plan: { consulta: 'resumen_hoy', parametros: { canal: PREGUNTA } } })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: PREGUNTA } })
    assert.equal(r.estado, 'rechazada')
    assert.ok(registro.lineas.length > 0)
    for (const linea of registro.lineas) for (const h of huellas) assert.ok(!linea.includes(h), `${h} in ${linea}`)
  })

  test('nor when the drone fails with the text in its error', async () => {
    const { s, registro } = servicio({ plan: () => { throw new Error(`fallo con ${PREGUNTA}`) } })
    const r = await s.preguntar({ token: 'token-a', cuerpo: { pregunta: PREGUNTA } })
    assert.deepEqual(r, { estado: 'no_disponible', texto: RESPUESTAS.no_disponible })
    for (const linea of registro.lineas) for (const h of huellas) assert.ok(!linea.includes(h), `${h} in ${linea}`)
  })
})
