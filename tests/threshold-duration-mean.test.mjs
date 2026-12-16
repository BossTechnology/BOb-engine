// BOb-50 ticket 0.2 · a threshold on a duration compares the mean, not the
// number of samples. Spec: docs/umbral-duracion.md. Before the fix,
// bob_threshold_status read bob_cell_state's value, which for a duration is
// proj_durations.n: a 30-second bound fired on the 31st response, however
// fast. Seen failing against the chain without 20261216110000.
//
// Same world as tests/slice5-thresholds.test.mjs: the two-tenant fixture, the
// roster and the Slice 3 world. Rows are written inside a transaction that
// rolls back. The duration metric is discovered from bob.cell_catalog, not
// named here.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  connect, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, loadBr3Rulings,
  TENANT_A,
} from './helpers/db.mjs'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // declares response_time, lag 0
const T0 = Date.parse('2026-11-25T10:00:00Z')
const B = 300_000
const at = (i) => new Date(T0 + i * B).toISOString()

let db
let METRIC, ACTOR   // a duration metric configured on WhatsApp, discovered
let COUNT_METRIC, COUNT_ACTOR

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await loadBr3Rulings(db)
  for (const p of ['bob.proj_durations', 'bob.proj_metric_counts']) {
    await db.query(`SELECT bob.proj_ensure_partition($1::regclass, '2026-11-01')`, [p])
  }
  const pick = async (source) => (await db.query(`
    SELECT w.metric, w.actor_type
      FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], $3, $4) w
      JOIN bob.cell_catalog k ON k.metric = w.metric
     WHERE k.source = $5 AND w.actor_type IS NOT NULL
       AND w.state IN ('pending', 'not_observed')
     ORDER BY w.metric, w.actor_type LIMIT 1`, [TENANT_A, WHATSAPP, at(0), at(1), source])).rows[0]
  const d = await pick('proj_durations')
  assert.ok(d, 'no duration metric configured on WhatsApp')
  ;({ metric: METRIC, actor_type: ACTOR } = d)
  const c = await pick('proj_metric_counts')
  assert.ok(c, 'no count metric configured on WhatsApp')
  ;({ metric: COUNT_METRIC, actor_type: COUNT_ACTOR } = c)
})
after(async () => { await db?.end() })

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// One sealed proj_durations row per entry, five minutes apart from T0.
// Each entry is [n, sum_ms]; `null` leaves the bucket without a row.
async function durations(entries, { metric = METRIC, actor = ACTOR } = {}) {
  for (const [i, e] of entries.entries()) {
    if (e === null) continue
    const [n, sum] = e
    await db.query(`
      INSERT INTO bob.proj_durations (org_id, channel_id, actor_type, measure, bucket_start,
        n, sum_ms, min_ms, max_ms, hist_offset, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, 0, true, $9, 'bob-50-test')`,
    [TENANT_A, WHATSAPP, actor, metric, at(i), n, sum, n > 0 ? Math.round(sum / n) : null, at(i + 1)])
  }
}

async function threshold(cols = {}) {
  const c = { org_id: TENANT_A, metric_id: METRIC, scope_kind: 'entity', scope_ref: WHATSAPP, ...cols }
  const keys = Object.keys(c)
  const { rows: [r] } = await db.query(
    `INSERT INTO bob.threshold_configs (${keys.join(', ')})
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(c))
  return r.id
}

const status = async (t, i, actor = ACTOR) => (await db.query(`
  SELECT * FROM bob.bob_threshold_status($1, ARRAY[$2]::uuid[], $3, $4)
   WHERE threshold_id = $5 AND actor_type = $6 ORDER BY bucket_start`,
[TENANT_A, WHATSAPP, at(0), at(i), t, actor])).rows

describe('0.2 · a duration threshold compares the mean, in seconds', () => {
  test('100 fast responses do not fire a 30-second bound, and 1 slow one does', async () => {
    await inTx(async () => {
      const t = await threshold({ upper_bound: 30 })
      // 100 responses of 2 s each, then 1 response of 120 s.
      await durations([[100, 100 * 2_000], [1, 120_000]])
      const s = await status(t, 2)
      assert.deepEqual(s.map((x) => [x.status, Number(x.value)]),
        [['ok', 2], ['breach', 120]], JSON.stringify(s))
      assert.equal(s[1].severity, 'critical')
    })
  })

  test('the mean is exact: sum_ms / n, not rounded to the second', async () => {
    await inTx(async () => {
      const t = await threshold({ upper_bound: 30 })
      await durations([[3, 1_000 + 2_000 + 2_500]])   // 1.8333… s
      const [s] = await status(t, 1)
      assert.ok(Math.abs(Number(s.value) - 5.5 / 3) < 1e-9, s.value)
    })
  })

  test('a lower bound compares the mean too', async () => {
    await inTx(async () => {
      const t = await threshold({ lower_bound: 10 })
      await durations([[50, 50 * 30_000], [50, 50 * 1_000]])
      assert.deepEqual((await status(t, 2)).map((x) => x.status), ['ok', 'breach'])
    })
  })

  test('no samples is no mean: not zero, not evaluated, and it does not fire either bound', async () => {
    await inTx(async () => {
      const up = await threshold({ upper_bound: 30 })
      const low = await threshold({ lower_bound: 10, scope_kind: 'metric', scope_ref: null })
      await durations([[0, 0]])
      for (const t of [up, low]) {
        const [s] = await status(t, 1)
        assert.equal(s.status, 'not_evaluated', JSON.stringify(s))
        assert.equal(s.value, null)
        assert.deepEqual(s.reasons, ['no_samples'])
        assert.equal(s.severity, null)
      }
    })
  })

  test('the evaluator writes the alert with the mean as its value', async () => {
    await inTx(async () => {
      const t = await threshold({ upper_bound: 30 })
      await db.query(`INSERT INTO bob.response_rules (org_id, threshold_id, type, name)
                      VALUES ($1, $2, 'alert', 'bob-50')`, [TENANT_A, t])
      await durations([[100, 100 * 2_000], [1, 120_000]])
      await db.query('SELECT * FROM bob.bob_evaluate_at($1, $2)', [TENANT_A, at(2)])
      const { rows } = await db.query(
        `SELECT alert_type, value FROM bob.alert_log WHERE threshold_id = $1 ORDER BY bucket_start`, [t])
      assert.deepEqual(rows.map((r) => [r.alert_type, Number(r.value)]), [['upper', 120]])
    })
  })

  test('a count threshold is unchanged: it still compares the count', async () => {
    await inTx(async () => {
      const t = await threshold({ metric_id: COUNT_METRIC, upper_bound: 30 })
      await db.query(`
        INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
          bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
        VALUES ($1, $2, $3, $4, $5, 31, 31, true, $6, 'bob-50-test')`,
      [TENANT_A, WHATSAPP, COUNT_ACTOR, COUNT_METRIC, at(0), at(1)])
      const [s] = await status(t, 1, COUNT_ACTOR)
      assert.deepEqual([s.status, Number(s.value)], ['breach', 31])
    })
  })

  test('bob_cell_state keeps its meaning: for a duration its value is still n', async () => {
    await inTx(async () => {
      await durations([[100, 100 * 2_000]])
      const { rows: [c] } = await db.query(`
        SELECT value FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], $3, $4)
         WHERE metric = $5 AND actor_type = $6`, [TENANT_A, WHATSAPP, at(0), at(1), METRIC, ACTOR])
      assert.equal(Number(c.value), 100)
    })
  })
})

describe('0.2 · the unit is explicit, in bob.cell_catalog.threshold_unit', () => {
  test('every metric that can be evaluated has a unit; every duration is in seconds', async () => {
    const { rows } = await db.query(
      `SELECT metric, source, threshold_unit FROM bob.cell_catalog ORDER BY metric`)
    for (const r of rows) {
      if (r.source === 'none') assert.equal(r.threshold_unit, null, r.metric)
      else assert.ok(['count', 'seconds'].includes(r.threshold_unit), `${r.metric}: ${r.threshold_unit}`)
      if (r.source === 'proj_durations') assert.equal(r.threshold_unit, 'seconds', r.metric)
    }
  })

  test('the screen role can read the unit', async () => {
    const { rows: [r] } = await db.query(`
      SELECT has_column_privilege('bob_app', 'bob.cell_catalog', 'threshold_unit', 'SELECT') AS ok`)
    assert.equal(r.ok, true)
  })
})
