// BOb-50 · F-120, F-124 · the organization's time zone, and BObee's day in it.
//
// Same world as tests/slice5-thresholds.test.mjs. "Today" is now()'s, so the
// zones are picked from the base's clock: in NOON the local time is between
// 12:00 and 13:00, which leaves whole local hours behind to write in. Rows are
// written inside a transaction that rolls back.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  connect, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, loadBr3Rulings,
  TENANT_A, TENANT_B,
} from './helpers/db.mjs'
import { CONSULTAS } from '../inferencia/catalogo.mjs'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // lag 0

let db
let COUNT, DURATION   // { metric, actor_type } configured on WhatsApp, discovered

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await loadBr3Rulings(db)
  const configured = async (source) => {
    const { rows } = await db.query(`
      SELECT DISTINCT w.metric, w.actor_type
        FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], now() - interval '1 hour', now()) w
        JOIN bob.cell_catalog k ON k.metric = w.metric
       WHERE k.source = $3 AND w.actor_type IS NOT NULL AND NOT k.degenerate
         AND w.state IN ('pending', 'not_observed', 'observed') AND NOT w.reasons @> ARRAY['actor_not_present']
       ORDER BY 1, 2 LIMIT 1`, [TENANT_A, WHATSAPP, source])
    assert.ok(rows.length, `no ${source} metric configured on WhatsApp`)
    return rows[0]
  }
  COUNT = await configured('proj_metric_counts')
  DURATION = await configured('proj_durations')
})
after(async () => { await db?.end() })

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// The month of today and of yesterday, inside the open transaction: a partition
// left behind would be counted by tests/slice2-schema.test.mjs.
async function partitions(table) {
  for (const back of ['1 day', '0 days']) {
    await db.query(`SELECT bob.proj_ensure_partition($1::regclass, date_trunc('month', now() - $2::interval)::date)`,
      [`bob.${table}`, back])
  }
}

const setZone = (org, tz) => db.query('UPDATE bob.organizations SET time_zone = $2 WHERE id = $1', [org, tz])

// A zone whose local hour is 12 now.
async function noon() {
  const { rows: [{ h }] } = await db.query(`SELECT extract(hour FROM now() AT TIME ZONE 'UTC')::int AS h`)
  const off = 12 - h
  return off === 0 ? 'UTC' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`
}

// A read as bob_ai_ro under the sealed claim, inside the open transaction.
async function asAiRo(orgId, sql, params = []) {
  await db.query('GRANT bob_ai_ro TO current_user')
  await db.query('SET LOCAL ROLE bob_ai_ro')
  await db.query(`SELECT set_config('request.jwt.claim', '', true)`)
  await db.query(`SELECT set_config('request.jwt.claims',
    json_build_object('org_id', $1::text, 'bob_tx', bob.ai_tx_seal())::text, true)`, [orgId])
  const { rows } = await db.query(sql, params)
  await db.query('RESET ROLE')
  return rows
}

const estadoMetrica = (c, canal = WHATSAPP) =>
  asAiRo(TENANT_A, CONSULTAS.estado_metrica.sql, [c.metric, c.actor_type, canal])

describe('the zone of an organization', () => {
  test('an organization that says nothing is in UTC', async () => {
    const { rows } = await db.query('SELECT DISTINCT time_zone FROM bob.organizations WHERE id = ANY ($1::uuid[])',
      [[TENANT_A, TENANT_B]])
    assert.deepEqual(rows, [{ time_zone: 'UTC' }])
  })

  test('a name that is no time zone is refused, on insert and on update', async () => {
    for (const [sql, params] of [
      [`UPDATE bob.organizations SET time_zone = 'Mars/Olympus' WHERE id = $1`, [TENANT_A]],
      [`INSERT INTO bob.organizations (name, slug, time_zone) VALUES ('Cliente Demo', 'cliente-demo-zona', $1)`, ['Nowhere']],
    ]) {
      await inTx(async () => {
        await assert.rejects(db.query(sql, params), (e) => e.code === '23514')
      })
    }
    await inTx(() => setZone(TENANT_A, 'America/Bogota'))
  })

  test('the application cannot change it', async () => {
    const { rows } = await db.query(`SELECT r FROM unnest(ARRAY['bob_app', 'bob_feeder', 'bob_ai_ro']) r
      WHERE has_column_privilege(r, 'bob.organizations', 'time_zone', 'UPDATE')`)
    assert.deepEqual(rows, [])
  })
})

describe('BObee\'s today is the organization\'s day', () => {
  const edges = `SELECT min(bucket_start) AS desde, max(bucket_start) AS hasta FROM bob.v_ai_cell_state`

  for (const tz of ['UTC', 'America/Bogota', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Etc/GMT+12']) {
    test(`${tz}: from its midnight to the current bucket`, async () => {
      await inTx(async () => {
        await setZone(TENANT_A, tz)
        const [got] = await asAiRo(TENANT_A, edges)
        const { rows: [want] } = await db.query(`SELECT
          (date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1) AS desde,
          date_bin('5 minutes', now(), TIMESTAMPTZ '1970-01-01 00:00:00+00') AS hasta`, [tz])
        assert.deepEqual(got, want)
      })
    })
  }

  test('the zone of one organization does not move the day of another', async () => {
    await inTx(async () => {
      const [before] = await asAiRo(TENANT_B, edges)
      await setZone(TENANT_A, 'Pacific/Kiritimati')
      const [b] = await asAiRo(TENANT_B, edges)
      assert.ok(b.desde)
      assert.deepEqual(b, before)
    })
  })
})

describe('estado_metrica gives one row per local hour', () => {
  test('every hour once, in local time, and every cell counted', async () => {
    await inTx(async () => {
      await setZone(TENANT_A, await noon())
      const rows = await estadoMetrica(COUNT)
      const [{ cells, day }] = await asAiRo(TENANT_A, `SELECT count(*)::int AS cells, left(min(local_hour), 10) AS day
        FROM bob.v_ai_cell_state WHERE metric = $1 AND actor_type = $2 AND channel_id = $3`,
      [COUNT.metric, COUNT.actor_type, WHATSAPP])
      assert.deepEqual(rows.map((r) => r.hora),
        Array.from({ length: 13 }, (_, h) => `${day} ${String(h).padStart(2, '0')}:00`))
      assert.equal(rows.flatMap((r) => r.estados).reduce((n, e) => n + e.celdas, 0), cells)
      for (const r of rows.slice(0, 12)) assert.equal(r.estados.reduce((n, e) => n + e.celdas, 0), 12, r.hora)
    })
  })

  test('a zone half an hour off still gives whole local hours', async () => {
    await inTx(async () => {
      await setZone(TENANT_A, 'Asia/Kolkata')
      const rows = await estadoMetrica(COUNT)
      assert.ok(rows.length >= 1 && rows.length <= 24)
      for (const r of rows) assert.match(r.hora, /^\d{4}-\d\d-\d\d \d\d:00$/)
    })
  })

  // Two rows in the local hour of 10:00: the other ten buckets have none.
  async function hourWith(write) {
    await setZone(TENANT_A, await noon())
    const { rows: [{ t }] } = await db.query(`SELECT date_trunc('hour', now()) - interval '2 hours' AS t`)
    await write(t, new Date(t.getTime() + 300_000))
    return (r) => r.hora.endsWith(' 10:00')
  }

  test('an hour that mixes states says so, and adds only what was observed', async () => {
    await inTx(async () => {
      const at10 = await hourWith(async (a, b) => {
        await partitions('proj_metric_counts')
        for (const [t, n] of [[a, 7], [b, 5]]) {
          await db.query(`INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
              bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
            VALUES ($1, $2, $3, $4, $5, $6, $6, true, now(), 'f120-test')`,
          [TENANT_A, WHATSAPP, COUNT.actor_type, COUNT.metric, t, n])
        }
      })
      const rows = await estadoMetrica(COUNT)
      const h = rows.find(at10)
      assert.equal(h.state, 'observed')
      assert.equal(Number(h.valor), 12)
      assert.equal(h.segundos_promedio, null)
      assert.deepEqual(h.estados, [
        { state: 'not_observed', reasons: ['no_liveness'], celdas: 10 },
        { state: 'observed', reasons: [], celdas: 2 },
      ])
      const other = rows.find((r) => r.hora.endsWith(' 09:00'))
      assert.equal(other.state, 'not_observed')
      assert.equal(other.valor, null, 'an hour not observed is not a zero')
    })
  })

  test('a duration gives the mean of its samples, not the mean of the means nor the count', async () => {
    await inTx(async () => {
      // 1 sample of 100 s and 9 of 10 s: 19 s. The mean of the means is 55. The
      // second row is not sealed, so the two cells carry different reasons.
      const at10 = await hourWith(async (a, b) => {
        await partitions('proj_durations')
        for (const [t, n, ms, sealed] of [[a, 1, 100_000, true], [b, 9, 90_000, false]]) {
          await db.query(`INSERT INTO bob.proj_durations (org_id, channel_id, actor_type, measure,
              bucket_start, n, sum_ms, hist_offset, sealed, source_watermark, feeder_version)
            VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, now(), 'f124-test')`,
          [TENANT_A, WHATSAPP, DURATION.actor_type, DURATION.metric, t, n, ms, sealed])
        }
      })
      const h = (await estadoMetrica(DURATION)).find(at10)
      assert.equal(Number(h.valor), 10)
      assert.equal(Number(h.segundos_promedio), 19)
      assert.equal(h.provisional, true)
      const resumen = await asAiRo(TENANT_A, CONSULTAS.resumen_hoy.sql, [WHATSAPP])
      const r = resumen.find((x) => x.metric === DURATION.metric && x.actor_type === DURATION.actor_type && x.state === 'observed')
      assert.ok(Number(r.segundos_promedio) > 0)
      const sinTiempo = resumen.filter((x) => !['response_time', 'interaction_duration'].includes(x.metric))
      assert.ok(sinTiempo.length > 0)
      assert.ok(sinTiempo.every((x) => x.segundos_promedio === null))
    })
  })
})
