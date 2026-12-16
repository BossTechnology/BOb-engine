// BOb-50 · M4 · an anomaly rule on a duration judges the mean, not the number
// of samples (F-111, closes F-105; Henry, 16 Dec). Same rule as F-103 for a
// threshold (tests/threshold-duration-mean.test.mjs). Before the fix,
// bob_anomaly_status read bob_cell_state's value, which for a duration is
// proj_durations.n: a burst of fast answers was an anomaly and one slow bucket
// was not.
//
// Same world as tests/slice8-anomalies.test.mjs: the two-tenant fixture, the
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
const VOICE = 'aaaaaaaa-2222-4000-8000-00000000000a'
const T0 = Date.parse('2026-11-25T10:00:00Z')
const B = 300_000
const at = (i) => new Date(T0 + i * B).toISOString()

let db
let METRIC, ACTOR          // a duration metric configured on WhatsApp, discovered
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
     WHERE k.source = $5 AND w.actor_type IS NOT NULL AND NOT k.degenerate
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

// One sealed proj_durations row per entry: [bucket index, n, sum_ms].
async function durations(entries, { metric = METRIC, actor = ACTOR } = {}) {
  for (const [i, n, sum] of entries) {
    await db.query(`
      INSERT INTO bob.proj_durations (org_id, channel_id, actor_type, measure, bucket_start,
        n, sum_ms, min_ms, max_ms, hist_offset, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, 0, true, $9, 'bob-50-m4-test')`,
    [TENANT_A, WHATSAPP, actor, metric, at(i), n, sum, n > 0 ? Math.round(sum / n) : null, at(i + 1)])
  }
}

// The seal moves with the newest watermark: a row on another channel.
const sealUpTo = (i) => db.query(`
  INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
    bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
  VALUES ($1, $2, $3, $4, $5, 1, 1, true, $6, 'bob-50-m4-test')`,
[TENANT_A, VOICE, COUNT_ACTOR, COUNT_METRIC, at(i), at(i + 1)])

// 24 baseline buckets before bucket 0: n of 9, 10, 11 samples, with means of
// 1.9, 2.0 and 2.1 s. Mean baseline: median 2 s, MAD 0.1 s. Count baseline:
// median 10, MAD 1.
const BASELINE = Array.from({ length: 24 }, (_, k) => {
  const n = 9 + (k % 3)
  const mean = [1_900, 2_000, 2_100][(k + 1) % 3]
  return [k - 24, n, n * mean]
})

async function rule(cols = {}) {
  const c = {
    org_id: TENANT_A, metric_id: METRIC, name: 'Slow answers on WhatsApp', enabled: true,
    method: 'robust_z', seasonality: 'none', baseline_days: 1, min_baseline_n: 12,
    deviation: 3.5, critical_deviation: 5, direction: 'both',
    scope_kind: 'entity', scope_ref: WHATSAPP, ...cols,
  }
  const keys = Object.keys(c)
  const { rows: [r] } = await db.query(
    `INSERT INTO bob.anomaly_rules (${keys.join(', ')})
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(c))
  return r.id
}

const status = async (r, from, to, actor = ACTOR) => (await db.query(`
  SELECT * FROM bob.bob_anomaly_status($1, ARRAY[$2]::uuid[], $3, $4)
   WHERE anomaly_rule_id = $5 AND actor_type = $6 ORDER BY bucket_start`,
[TENANT_A, WHATSAPP, at(from), at(to), r, actor])).rows

describe('M4 · an anomaly on a duration judges the mean, in seconds', () => {
  test('one slow bucket is an anomaly, on its mean, against a baseline of means', async () => {
    await inTx(async () => {
      const r = await rule()
      await durations([...BASELINE, [0, 10, 10 * 60_000]])   // 10 answers of 60 s
      await sealUpTo(2)
      const [s] = await status(r, 0, 1)
      assert.equal(s.status, 'anomaly', JSON.stringify(s))
      assert.equal(Number(s.value), 60)
      assert.equal(Number(s.baseline_median), 2)
      assert.ok(Math.abs(Number(s.baseline_mad) - 0.1) < 1e-9, s.baseline_mad)
      assert.equal(s.baseline_n, 24)
      assert.equal(s.side, 'up')
    })
  })

  test('a burst of fast answers is not an anomaly: the count grew, the mean did not', async () => {
    await inTx(async () => {
      const r = await rule()
      await durations([...BASELINE, [0, 200, 200 * 2_000]])
      await sealUpTo(2)
      const [s] = await status(r, 0, 1)
      assert.deepEqual([s.status, Number(s.value)], ['ok', 2], JSON.stringify(s))
    })
  })

  test('min_abs_delta is in seconds for a duration', async () => {
    await inTx(async () => {
      const r = await rule({ min_abs_delta: 5 })
      await durations([...BASELINE, [0, 10, 10 * 4_000]])    // 2 s above the median
      await sealUpTo(2)
      const [s] = await status(r, 0, 1)
      assert.equal(s.status, 'ok', JSON.stringify(s))
    })
  })

  test('no samples is no mean: not judged, no_samples, and kept out of the baseline', async () => {
    await inTx(async () => {
      const r = await rule()
      // Two baseline buckets with n = 0 (the feeder's observed zero).
      await durations([...BASELINE, [-26, 0, 0], [-25, 0, 0], [0, 0, 0], [1, 10, 10 * 60_000]])
      await sealUpTo(3)
      const [zero, slow] = await status(r, 0, 2)
      assert.equal(zero.status, 'not_evaluated', JSON.stringify(zero))
      assert.equal(zero.value, null)
      assert.deepEqual(zero.reasons, ['no_samples'])
      assert.equal(zero.severity, null)
      assert.equal(slow.baseline_n, 24, 'an n = 0 bucket entered the baseline')
      assert.equal(Number(slow.baseline_median), 2)
      assert.equal(slow.status, 'anomaly')
    })
  })

  test('the evaluator writes the alert with the mean as its value', async () => {
    await inTx(async () => {
      const r = await rule()
      await db.query(`INSERT INTO bob.response_rules (org_id, anomaly_rule_id, type, name)
                      VALUES ($1, $2, 'alert', 'bob-50-m4')`, [TENANT_A, r])
      await durations([...BASELINE, [0, 10, 10 * 60_000]])
      await sealUpTo(2)
      await db.query('SELECT * FROM bob.bob_evaluate_anomalies_at($1, $2)', [TENANT_A, at(1)])
      const { rows } = await db.query(`
        SELECT alert_type, value FROM bob.alert_log
         WHERE anomaly_rule_id = $1 AND alert_type = 'anomaly'`, [r])
      assert.equal(rows.length, 1, JSON.stringify(rows))
      assert.equal(Number(rows[0].value), 60)
    })
  })

  test('a rule on a count is unchanged: it still judges the count', async () => {
    await inTx(async () => {
      const r = await rule({ metric_id: COUNT_METRIC })
      const pairs = Array.from({ length: 24 }, (_, k) => [k - 24, 9 + (k % 3)])
      for (const [i, v] of [...pairs, [0, 100]]) {
        await db.query(`
          INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
            bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
          VALUES ($1, $2, $3, $4, $5, $6, $6, true, $7, 'bob-50-m4-test')`,
        [TENANT_A, WHATSAPP, COUNT_ACTOR, COUNT_METRIC, at(i), v, at(i + 1)])
      }
      await sealUpTo(2)
      const [s] = await status(r, 0, 1, COUNT_ACTOR)
      assert.deepEqual([s.status, Number(s.value), Number(s.baseline_median)], ['anomaly', 100, 10])
    })
  })

  test('bob_cell_state keeps its meaning: for a duration its value is still n', async () => {
    await inTx(async () => {
      await durations([[0, 100, 100 * 2_000]])
      const { rows: [c] } = await db.query(`
        SELECT value FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], $3, $4)
         WHERE metric = $5 AND actor_type = $6`, [TENANT_A, WHATSAPP, at(0), at(1), METRIC, ACTOR])
      assert.equal(Number(c.value), 100)
    })
  })
})
