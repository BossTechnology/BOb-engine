// Slice 8 phase 1 · named anomalies, against docs/slice-8-anomalies-autobotz.md
// §9, tests 1 to 28, and the guards of §8. Each was seen failing first: against
// the chain without the Slice 8 migrations, then by sabotage. The table is in
// contract-amendments.md, «Slice 8 phase 1 · built».
//
// The world is Slice 5's: the two-tenant fixture, the roster and the Slice 3
// world. The figures are projection rows written here, inside a transaction
// that rolls back, so every bucket's value and seal is chosen by the test. The
// evaluator runs with an injected clock (bob_evaluate_anomalies_at), as the
// migration owner. The rules state every parameter: the defaults of §3.3 are
// a proposal to Federico (A11), not column defaults.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  connect, connectAs, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, loadBr3Rulings,
  tenantTables, clearTenants, TENANT_A, TENANT_B, DB_URL,
} from './helpers/db.mjs'
import pg from 'pg'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // lag 0
const VOICE = 'aaaaaaaa-2222-4000-8000-00000000000a'     // lag 900
const WEBSITE = 'aaaaaaaa-2222-4000-8000-00000000000b'   // lag NULL (roster.sql:36)
const AB5 = 'aaaaaaaa-3333-4000-8000-0000000000a5'       // agent, not mutative
const T0 = Date.parse('2026-11-25T10:00:00Z')
const B = 300_000
const at = (i) => new Date(T0 + i * B).toISOString()
const DAY = 288

let db
let METRIC, ACTOR   // a configured count metric on WhatsApp, discovered
let AGGREGATE       // a metric WhatsApp shows with no actor type, discovered

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await loadBr3Rulings(db)
  await db.query(`SELECT bob.proj_ensure_partition('bob.proj_metric_counts'::regclass, '2026-11-01')`)
  await db.query(`SELECT bob.proj_ensure_partition('bob.proj_metric_counts'::regclass, $1::date)`,
    [new Date().toISOString().slice(0, 8) + '01'])
  const { rows } = await db.query(`
    SELECT w.metric, w.actor_type
      FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], $4, $5) w
      JOIN bob.bob_cell_state($1, ARRAY[$3]::uuid[], $4, $5) x USING (metric, actor_type)
      JOIN bob.cell_catalog k ON k.metric = w.metric
     WHERE k.source = 'proj_metric_counts' AND w.actor_type IS NOT NULL AND NOT k.degenerate
       AND w.state IN ('pending', 'not_observed')
       AND x.state = 'pending' AND x.reasons = ARRAY['lag_not_declared']
     ORDER BY w.metric, w.actor_type LIMIT 1`, [TENANT_A, WHATSAPP, WEBSITE, at(0), at(1)])
  assert.ok(rows.length, 'no count metric configured on both WhatsApp and the Website')
  ;({ metric: METRIC, actor_type: ACTOR } = rows[0])
  const { rows: agg } = await db.query(`
    SELECT w.metric FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], $3, $4) w
     WHERE w.actor_type IS NULL ORDER BY w.metric LIMIT 1`, [TENANT_A, WHATSAPP, at(0), at(1)])
  assert.ok(agg.length, 'WhatsApp shows no aggregate row')
  AGGREGATE = agg[0].metric
})
after(async () => { await db?.end() })

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

async function refusal(sql, params = []) {
  await db.query('SAVEPOINT probe')
  try {
    await db.query(sql, params)
    await db.query('RELEASE SAVEPOINT probe')
    return null
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT probe')
    return e
  }
}

// Rows at bucket indexes from T0, one value each; `null` leaves the bucket with
// no row (absent, not zero). Sealed unless told otherwise.
async function cells(pairs, { channel = WHATSAPP, metric = METRIC, actor = ACTOR,
  org = TENANT_A, sealed = true, origin = T0 } = {}) {
  const rows = pairs.filter(([, v]) => v !== null)
  if (!rows.length) return
  await db.query(`
    INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
      bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
    SELECT $1, $2, $3, $4, $5::timestamptz + u.i * interval '5 minutes', u.v, u.v, $6,
           $5::timestamptz + (u.i + 1) * interval '5 minutes', 'slice8-test'
      FROM unnest($7::int[], $8::bigint[]) u(i, v)`,
  [org, channel, actor, metric, new Date(origin).toISOString(), sealed,
    rows.map(([i]) => i), rows.map(([, v]) => v)])
}

// A steady history: 9, 10, 11 over `n` buckets ending just before `end`.
// Median 10, MAD 1, so a robust score is (value - 10) / 1.4826.
const steady = (n, end = 0) => Array.from({ length: n }, (_, k) => [end - n + k, 9 + (k % 3)])

// The seal moves with the newest watermark: a row on another channel, so the
// subject's own buckets with no row read not_observed.
const sealUpTo = (i) => cells([[i, 1]], { channel: VOICE })

async function rule(cols = {}) {
  const c = {
    org_id: TENANT_A, metric_id: METRIC, name: 'Spike in WhatsApp', enabled: true,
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

async function response(ruleId, cols = {}) {
  const c = { org_id: TENANT_A, anomaly_rule_id: ruleId, type: 'alert', name: 'slice8', ...cols }
  const keys = Object.keys(c)
  const { rows: [r] } = await db.query(
    `INSERT INTO bob.response_rules (${keys.join(', ')})
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(c))
  return r.id
}

const status = async (ruleId, from, to, channels = [WHATSAPP, VOICE, WEBSITE]) => (await db.query(`
  SELECT * FROM bob.bob_anomaly_status($1, $2::uuid[], $3, $4)
   WHERE anomaly_rule_id = $5 ORDER BY subject_key, bucket_start`,
[TENANT_A, channels, at(from), at(to), ruleId])).rows

const subject = (rows, actor = ACTOR) => rows.filter((r) => r.actor_type === actor)

const evaluate = async (i, org = TENANT_A) => (await db.query(
  'SELECT * FROM bob.bob_evaluate_anomalies_at($1, $2)', [org, at(i)])).rows

const alerts = async (ruleId) => (await db.query(`
  SELECT * FROM bob.alert_log WHERE anomaly_rule_id = $1
   ORDER BY bucket_start, created_at, alert_type`, [ruleId])).rows

const stateRows = async (ruleId) => (await db.query(
  'SELECT * FROM bob.anomaly_evaluation_state WHERE anomaly_rule_id = $1', [ruleId])).rows

// ── §2 · the rule ──────────────────────────────────────────────────────────
describe('§2 · a named rule, extended in place (A1)', () => {
  test('1 · an enabled rule needs a name and every parameter; a disabled legacy row stays valid', async () => {
    await inTx(async () => {
      assert.equal((await refusal(`INSERT INTO bob.anomaly_rules (org_id, metric_id, name, enabled,
        method, seasonality, baseline_days, min_baseline_n, deviation, direction)
        VALUES ($1, $2, '  ', true, 'robust_z', 'none', 1, 12, 3.5, 'both')`, [TENANT_A, METRIC]))?.code, '23514')
      for (const col of ['method', 'seasonality', 'baseline_days', 'min_baseline_n', 'deviation', 'direction']) {
        const e = await refusal(`INSERT INTO bob.anomaly_rules (org_id, metric_id, name, enabled,
          method, seasonality, baseline_days, min_baseline_n, deviation, direction)
          SELECT $1, $2, 'Named', true, 'robust_z', 'none', 1, 12, 3.5, 'both'`.replace(
          `'robust_z', 'none', 1, 12, 3.5, 'both'`,
          ['method', 'seasonality', 'baseline_days', 'min_baseline_n', 'deviation', 'direction']
            .map((k, i) => (k === col ? 'NULL' : [`'robust_z'`, `'none'`, '1', '12', '3.5', `'both'`][i])).join(', ')),
        [TENANT_A, METRIC])
        assert.equal(e?.code, '23514', `an enabled rule without ${col} was accepted`)
      }
      // Bob-New's shape, as it writes it: no name, no parameter, not enabled.
      await db.query(`INSERT INTO bob.anomaly_rules (org_id, metric_id, rule_type, condition, keywords)
                      VALUES ($1, 'abandonment', 'known', 'contains', 'x')`, [TENANT_A])
      // A new rule invents no rule_type.
      await rule()
      const { rows: [r] } = await db.query(`SELECT enabled FROM bob.anomaly_rules
        WHERE org_id = $1 AND rule_type = 'known'`, [TENANT_A])
      assert.equal(r.enabled, false, 'a legacy row starts evaluating by migration')
    })
  })

  test('the parameters keep their bounds', async () => {
    await inTx(async () => {
      for (const bad of [{ baseline_days: 0 }, { baseline_days: 29 }, { min_baseline_n: 11 },
        { deviation: 0 }, { critical_deviation: 3 }, { direction: 'sideways' }, { method: 'mean_sd' },
        { seasonality: 'hour_of_week' }, { min_abs_delta: -1 }]) {
        await db.query('SAVEPOINT b')
        const e = await rule(bad).then(() => null, (x) => x)
        await db.query('ROLLBACK TO SAVEPOINT b')
        assert.equal(e?.code, '23514', `accepted ${JSON.stringify(bad)}`)
      }
    })
  })

  test('2 · a rule on a metric that is not in cell_catalog is refused', async () => {
    await inTx(async () => {
      await db.query('SAVEPOINT b')
      const e = await rule({ metric_id: 'not_a_metric' }).then(() => null, (x) => x)
      await db.query('ROLLBACK TO SAVEPOINT b')
      assert.equal(e?.code, '23514')
      // Enabling a legacy row on such a metric is refused too.
      const { rows: [x] } = await db.query(`INSERT INTO bob.anomaly_rules (org_id, metric_id, rule_type)
        VALUES ($1, 'not_a_metric', 'known') RETURNING id`, [TENANT_A])
      assert.equal((await refusal(`UPDATE bob.anomaly_rules SET enabled = true, name = 'x',
        method = 'robust_z', seasonality = 'none', baseline_days = 1, min_baseline_n = 12,
        deviation = 3.5, direction = 'both' WHERE id = $1`, [x.id]))?.code, '23514')
    })
  })

  test('3 · the three durations inherit, and 299 is refused', async () => {
    await inTx(async () => {
      const r = await rule()
      const { rows: [d] } = await db.query(`
        SELECT (bob.bob_effective_anomaly_durations(a)).* FROM bob.anomaly_rules a WHERE id = $1`, [r])
      assert.deepEqual([d.cooldown_seconds, d.escalation_after_seconds, d.recovery_dwell_seconds],
        [1800, 7200, 300])
      const pinned = await rule({ name: 'Pinned', cooldown_seconds: 600 })
      await db.query(`CREATE OR REPLACE FUNCTION bob.bob_default_cooldown_seconds()
        RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = bob, public
        BEGIN ATOMIC SELECT bob.bob_duration_floor(2400); END`)
      const { rows } = await db.query(`
        SELECT id, (bob.bob_effective_anomaly_durations(a)).cooldown_seconds AS c
          FROM bob.anomaly_rules a WHERE id = ANY ($1::uuid[])`, [[r, pinned]])
      assert.deepEqual(Object.fromEntries(rows.map((x) => [x.id, x.c])), { [r]: 2400, [pinned]: 600 })
      for (const col of ['cooldown_seconds', 'escalation_after_seconds', 'recovery_dwell_seconds']) {
        await db.query('SAVEPOINT b')
        const e = await rule({ name: col, [col]: 299 }).then(() => null, (x) => x)
        await db.query('ROLLBACK TO SAVEPOINT b')
        assert.equal(e?.code, '23514', `${col} = 299 accepted`)
      }
    })
  })

  test('4 · a response on an anomaly rule with a trigger_level is refused', async () => {
    await inTx(async () => {
      const r = await rule()
      await response(r)
      assert.equal((await refusal(`INSERT INTO bob.response_rules (org_id, anomaly_rule_id, type, name,
        trigger_level) VALUES ($1, $2, 'alert', 'x', 12)`, [TENANT_A, r]))?.code, '23514')
    })
  })
})

// ── §3 · the baseline ──────────────────────────────────────────────────────
describe('§3 · the baseline: sealed, observed cells before the bucket', () => {
  test('5 · absent cells are neither in the baseline nor in baseline_n; observed zeros are in both', async () => {
    await inTx(async () => {
      const r = await rule()
      // 24 buckets: 12 with no row, 6 observed zeros, 6 observed tens; one
      // provisional row that would be the 13th if it counted.
      const pairs = Array.from({ length: 24 }, (_, k) => [k - 24, k % 2 ? null : (k % 4 ? 10 : 0)])
      await cells(pairs)
      await cells([[-25, 500]], { sealed: false })
      await cells([[0, 5]])
      await sealUpTo(2)
      const [s] = subject(await status(r, 0, 1, [WHATSAPP]))
      assert.equal(s.baseline_n, 12, JSON.stringify(s))
      assert.equal(Number(s.baseline_median), 5)
    })
  })

  test('5 · a declared zero (actor_not_present) is not in the baseline', async () => {
    await inTx(async () => {
      const r = await rule()
      await cells(steady(24))
      await cells([[0, 10]])
      await db.query(`INSERT INTO bob.channel_actor_mix (org_id, channel_id, actor_type, present)
        VALUES ($1, $2, $3, false) ON CONFLICT (org_id, channel_id, actor_type)
        DO UPDATE SET present = false`, [TENANT_A, WHATSAPP, ACTOR])
      const [s] = subject(await status(r, 0, 1, [WHATSAPP]))
      assert.equal(s.baseline_n, 0, JSON.stringify(s))
      assert.equal(s.status, 'not_evaluated')
    })
  })

  test('6 · the judged cell is not part of its own baseline', async () => {
    await inTx(async () => {
      const r = await rule()
      await cells(steady(12))
      await cells([[0, 1000]])
      const [s] = subject(await status(r, 0, 1, [WHATSAPP]))
      assert.equal(s.baseline_n, 12)
      assert.equal(Number(s.baseline_median), 10)
      assert.equal(s.status, 'anomaly')
    })
  })

  test('7 · hour_of_day takes only the same UTC hour; none takes the whole window', async () => {
    await inTx(async () => {
      const hourly = await rule({ seasonality: 'hour_of_day', baseline_days: 14 })
      const flat = await rule({ name: 'Flat', seasonality: 'none', baseline_days: 14 })
      // The same hour on twelve earlier days, and 24 cells six hours earlier.
      await cells(Array.from({ length: 12 }, (_, d) => [-(d + 1) * DAY, 9 + (d % 3)]))
      await cells(Array.from({ length: 24 }, (_, k) => [-72 - k, 100]))
      await cells([[0, 10]])
      const [h] = subject(await status(hourly, 0, 1, [WHATSAPP]))
      const [n] = subject(await status(flat, 0, 1, [WHATSAPP]))
      assert.equal(h.baseline_n, 12, JSON.stringify(h))
      assert.equal(Number(h.baseline_median), 10)
      assert.equal(n.baseline_n, 36, JSON.stringify(n))
    })
  })

  test('8 · fewer than min_baseline_n cells: baseline_insufficient, and no state row', async () => {
    await inTx(async () => {
      const r = await rule()
      await response(r)
      await cells(steady(11))
      await cells([[0, 1000]])
      const [s] = subject(await status(r, 0, 1, [WHATSAPP]))
      assert.equal(s.status, 'not_evaluated')
      assert.deepEqual(s.reasons, ['baseline_insufficient'])
      assert.equal(s.baseline_n, 11)
      await evaluate(1)
      assert.deepEqual(await stateRows(r), [])
      assert.deepEqual(await alerts(r), [])
    })
  })

  test('9 · MAD = 0: baseline_flat without min_abs_delta; with it, a step of that size is an anomaly, score NULL', async () => {
    await inTx(async () => {
      const flat = await rule()
      const delta = await rule({ name: 'With delta', min_abs_delta: 5 })
      await cells(Array.from({ length: 12 }, (_, k) => [k - 12, 10]))
      await cells([[0, 16], [1, 12]])
      const f = subject(await status(flat, 0, 1, [WHATSAPP]))[0]
      assert.equal(f.status, 'not_evaluated')
      assert.deepEqual(f.reasons, ['baseline_flat'])
      const [d0, d1] = subject(await status(delta, 0, 2, [WHATSAPP]))
      assert.equal(d0.status, 'anomaly', JSON.stringify(d0))
      assert.equal(d0.score, null)
      assert.equal(d0.severity, 'warning')
      assert.equal(d1.status, 'ok', JSON.stringify(d1))
    })
  })

  test('10 · one past outage does not hide a second of the same size (A2)', async () => {
    await inTx(async () => {
      const r = await rule()
      await cells(steady(30, -6))
      await cells(Array.from({ length: 6 }, (_, k) => [k - 6, 0]))   // the first outage
      await cells([[0, 0]])                                            // the second
      const [s] = subject(await status(r, 0, 1, [WHATSAPP]))
      assert.equal(s.baseline_n, 36)
      assert.equal(s.status, 'anomaly', JSON.stringify(s))
      assert.ok(Number(s.score) <= -3.5)
    })
  })
})

// ── §4.1 · what is judged ──────────────────────────────────────────────────
describe('§4.1 · only a sealed, observed cell is judged', () => {
  test('11 · the undeclared channel is lag_not_declared, never judged', async () => {
    await inTx(async () => {
      const r = await rule({ scope_ref: WEBSITE })
      await response(r)
      await cells(steady(24), { channel: WEBSITE, sealed: false })
      await cells([[0, 1000]], { channel: WEBSITE, sealed: false })
      const rows = subject(await status(r, 0, 1, [WEBSITE]))
      assert.ok(rows.length)
      assert.ok(rows.every((s) => s.status === 'not_evaluated' && s.reasons.includes('lag_not_declared')),
        JSON.stringify(rows))
      await evaluate(1)
      assert.deepEqual(await alerts(r), [])
    })
  })

  test('12 · a not_observed bucket during an anomaly neither recovers nor extends it', async () => {
    await inTx(async () => {
      const r = await rule({ recovery_dwell_seconds: 300 })
      const once = await response(r)
      const twice = await response(r, { name: 'sustained', sustained_for_seconds: 600 })
      await cells(steady(24))
      await cells([[0, 100], [1, null], [2, 100], [3, 10]])
      await sealUpTo(4)
      await evaluate(4)
      const a = await alerts(r)
      const fired = a.filter((x) => x.alert_type === 'anomaly')
      assert.deepEqual(fired.map((x) => [x.response_id, x.bucket_start.toISOString()]),
        [[once, at(0)]], 'the absent bucket extended the anomaly, or the cooldown did not hold')
      const rec = a.filter((x) => x.alert_type === 'recovery')
      assert.deepEqual(rec.map((x) => x.bucket_start.toISOString()), [at(3)], JSON.stringify(a))
      assert.ok(!fired.some((x) => x.response_id === twice))
    })
  })

  test('13 · hallucinations without ground truth is not_configured', async () => {
    await inTx(async () => {
      const r = await rule({ metric_id: 'hallucinations' })
      const rows = await status(r, 0, 1, [WHATSAPP])
      assert.ok(rows.length)
      assert.ok(rows.every((s) => s.status === 'not_evaluated' && s.reasons[0] === 'not_configured'
        && s.reasons.includes('no_ground_truth')), JSON.stringify(rows[0]))
    })
  })

  test('14 · direction up ignores a drop of any size', async () => {
    await inTx(async () => {
      const up = await rule({ direction: 'up' })
      const down = await rule({ name: 'Drop', direction: 'down' })
      await cells(steady(24))
      await cells([[0, 0], [1, 100]])
      const [u0, u1] = subject(await status(up, 0, 2, [WHATSAPP]))
      const [d0, d1] = subject(await status(down, 0, 2, [WHATSAPP]))
      assert.deepEqual([u0.status, u1.status], ['ok', 'anomaly'])
      assert.deepEqual([d0.status, d1.status], ['anomaly', 'ok'])
    })
  })
})

// ── §4.2, §4.3 · alerting ──────────────────────────────────────────────────
describe('§4.3 · an anomaly alerts the way a threshold does', () => {
  test('15 · one alert_log row, alert_type anomaly, with what it was compared with', async () => {
    await inTx(async () => {
      const r = await rule()
      const resp = await response(r)
      await cells(steady(24))
      await cells([[0, 16]])
      await evaluate(1)
      const [a, ...more] = await alerts(r)
      assert.deepEqual(more, [])
      assert.equal(a.alert_type, 'anomaly')
      assert.equal(a.anomaly_rule_id, r)
      assert.equal(a.threshold_id, null)
      assert.equal(a.response_id, resp)
      assert.equal(Number(a.value), 16)
      assert.equal(Number(a.threshold), 10)
      assert.equal(Number(a.baseline_median), 10)
      assert.equal(Number(a.baseline_mad), 1)
      assert.equal(a.baseline_n, 24)
      assert.ok(Math.abs(Number(a.score) - 6 / 1.4826) < 1e-6, a.score)
      // 4.05 is under critical_deviation 5.
      assert.equal(a.severity, 'warning')
      assert.match(a.subject_key, /^anomaly:/)
    })
  })

  test('16 · critical at critical_deviation, never with it NULL', async () => {
    await inTx(async () => {
      const capped = await rule()
      const open = await rule({ name: 'No critical', critical_deviation: null })
      await cells(steady(24))
      await cells([[0, 16], [1, 100]])
      const c = subject(await status(capped, 0, 2, [WHATSAPP]))
      const o = subject(await status(open, 0, 2, [WHATSAPP]))
      // 6 / 1.4826 = 4.05: warning; 90 / 1.4826: critical.
      assert.deepEqual(c.map((s) => s.severity), ['warning', 'critical'])
      assert.deepEqual(o.map((s) => s.severity), ['warning', 'warning'])
    })
  })

  test('17 · two passes over the same bucket write one alert', async () => {
    await inTx(async () => {
      const r = await rule()
      await response(r)
      await cells(steady(24))
      await cells([[0, 100]])
      await evaluate(1)
      await evaluate(1)
      await evaluate(1)
      assert.equal((await alerts(r)).length, 1)
    })
  })

  test('18 · cooldown: within it nothing fires; past it, it fires again', async () => {
    await inTx(async () => {
      const r = await rule({ cooldown_seconds: 600 })
      await response(r)
      await cells(steady(24))
      await cells([[0, 100], [1, 100], [2, 100]])
      await evaluate(3)
      assert.deepEqual((await alerts(r)).filter((a) => a.alert_type === 'anomaly')
        .map((a) => a.bucket_start.toISOString()), [at(0), at(2)])
    })
  })

  test('18 · escalation: once per subject and anomaly, linked, one step up, only if something fired', async () => {
    await inTx(async () => {
      const r = await rule({ escalation_after_seconds: 600, cooldown_seconds: 3600 })
      await response(r)
      await response(r, { name: 'second' })
      await cells(steady(24))
      await cells([[0, 16], [1, 16], [2, 16], [3, 16]])
      await evaluate(4)
      const a = await alerts(r)
      const esc = a.filter((x) => x.alert_type === 'escalation')
      assert.equal(esc.length, 1, JSON.stringify(a.map((x) => x.alert_type)))
      const first = a.find((x) => x.alert_type === 'anomaly')
      assert.equal(esc[0].escalates_alert_id, first.id)
      assert.equal(first.severity, 'warning')
      assert.equal(esc[0].severity, 'critical')
      assert.equal(esc[0].anomaly_rule_id, r)
      assert.equal(esc[0].bucket_start.toISOString(), at(1))
    })
  })

  test('18 · no escalation for an anomaly that fired nothing', async () => {
    await inTx(async () => {
      const r = await rule({ escalation_after_seconds: 600 })
      await response(r, { sustained_for_seconds: 3600 })
      await cells(steady(24))
      await cells([[0, 100], [1, 100], [2, 100], [3, 100]])
      await evaluate(4)
      assert.deepEqual(await alerts(r), [])
    })
  })

  test('18 · recovery: after the dwell of judged cells, only for a response that fired; it clears the cooldown', async () => {
    await inTx(async () => {
      const r = await rule({ recovery_dwell_seconds: 600, cooldown_seconds: 7200 })
      const fired = await response(r)
      const never = await response(r, { name: 'never', sustained_for_seconds: 3600 })
      await cells(steady(24))
      await cells([[0, 100], [1, 10], [2, 10], [3, 100]])
      await evaluate(4)
      const a = await alerts(r)
      const rec = a.filter((x) => x.alert_type === 'recovery')
      assert.deepEqual(rec.map((x) => [x.response_id, x.bucket_start.toISOString()]), [[fired, at(2)]])
      assert.ok(!a.some((x) => x.response_id === never))
      assert.deepEqual(a.filter((x) => x.alert_type === 'anomaly').map((x) => x.bucket_start.toISOString()),
        [at(0), at(3)], 'a recovery did not clear the cooldown')
    })
  })

  test('19 · an Action response writes its intention with alert_log_id; over its limit, suppressed with its reason', async () => {
    await inTx(async () => {
      await db.query('UPDATE bob.autobotz SET rate_limit_per_hour = 1 WHERE id = $1', [AB5])
      await db.query(`
        WITH c AS MATERIALIZED (SELECT set_config('request.jwt.claims', $2, true) AS x)
        SELECT bob.bob_autobotz_record_verification($1, true, 'probe') FROM c`,
      [AB5, JSON.stringify({ org_id: TENANT_A })])
      const r = await rule({ cooldown_seconds: 300 })
      const act = await response(r, { type: 'action', autobotz_id: AB5 })
      await cells(steady(24))
      await cells([[0, 100], [1, 100]])
      const out = await evaluate(2)
      const { rows: q } = await db.query(`SELECT * FROM bob.outbound_queue
        WHERE response_rule_id = $1 ORDER BY created_at`, [act])
      assert.equal(q.length, 2, JSON.stringify(out))
      const fired = (await alerts(r)).filter((a) => a.alert_type === 'anomaly')
      assert.deepEqual(q.map((x) => x.alert_log_id), fired.map((a) => a.id))
      assert.deepEqual(q.map((x) => x.state), ['queued', 'suppressed'])
      assert.equal(q[1].suppressed_reason, 'rate_limit_per_hour')
      assert.ok(out.some((o) => o.outcome === 'fired_intention_suppressed'
        && o.reasons.includes('rate_limit_per_hour')), JSON.stringify(out))
    })
  })
})

// ── §5 · the same cycle (A5) ───────────────────────────────────────────────
// bob_evaluate reads the wall clock, so these write their cells around now.
describe('§5 · bob_evaluate runs both halves in one statement', () => {
  const NOW = Math.floor(Date.now() / B) * B
  const nowCells = (pairs, opts = {}) => cells(pairs, { origin: NOW, ...opts })

  test('20 · threshold rows and anomaly rows; anomaly rows have threshold_id NULL and an anomaly: key, also for an aggregate row', async () => {
    await inTx(async () => {
      const { rows: [{ id: t }] } = await db.query(`INSERT INTO bob.threshold_configs (org_id, metric_id,
        upper_bound, scope_kind, scope_ref) VALUES ($1, $2, 20, 'entity', $3) RETURNING id`,
      [TENANT_A, METRIC, WHATSAPP])
      await db.query(`INSERT INTO bob.response_rules (org_id, threshold_id, type, name)
        VALUES ($1, $2, 'alert', 't')`, [TENANT_A, t])
      const r = await rule()
      await response(r)
      const agg = await rule({ name: 'Aggregate', metric_id: AGGREGATE })
      await response(agg)
      await nowCells(steady(24, -2))
      await nowCells([[-2, 50]])
      const out = (await db.query('SELECT * FROM bob.bob_evaluate($1)', [TENANT_A])).rows
      assert.ok(out.some((o) => o.threshold_id === t), 'no threshold row')
      const an = out.filter((o) => o.threshold_id === null)
      assert.ok(an.length, 'no anomaly row')
      assert.ok(an.every((o) => o.subject_key?.startsWith('anomaly:')), JSON.stringify(an[0]))
      assert.ok(an.some((o) => o.subject_key === `anomaly:${agg}:${WHATSAPP}:`),
        JSON.stringify(an.map((o) => o.subject_key)))
      assert.ok(an.some((o) => o.outcome === 'fired' && o.subject_key === `anomaly:${r}:${WHATSAPP}:${ACTOR}`),
        JSON.stringify(an))
    })
  })

  test('21 · bob_evaluador still executes bob_evaluate(uuid), and no other bob_evaluate*', async () => {
    const { rows } = await db.query(`
      SELECT n.nspname || '.' || p.proname || '(' || (SELECT coalesce(string_agg(format_type(a.t, NULL), ',' ORDER BY a.i), '')
               FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY a(t, i)) || ')' AS fn,
             has_function_privilege('bob_evaluador', p.oid, 'EXECUTE') AS x
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.proname LIKE 'bob\\_evaluate%' ORDER BY 1`)
    assert.ok(rows.some((r) => r.fn === 'bob.bob_evaluate_anomalies_at(uuid,timestamp with time zone)'),
      JSON.stringify(rows))
    assert.deepEqual(rows.filter((r) => r.x).map((r) => r.fn), ['bob.bob_evaluate(uuid)'])
    await inTx(async () => {
      await db.query('GRANT bob_evaluador TO current_user')
      await db.query('SET LOCAL ROLE bob_evaluador')
      await db.query('SELECT * FROM bob.bob_evaluate($1)', [TENANT_A])
    })
  })

  test('the new functions are executable by no role the application runs as', async () => {
    const { rows } = await db.query(`
      SELECT p.oid::regprocedure::text AS fn, r.rolname
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'bob',
             pg_roles r
       WHERE p.proname IN ('bob_evaluate_anomalies_at', 'bob_anomaly_evaluation_input')
         AND r.rolname IN ('anon', 'authenticated', 'service_role', 'bob_app', 'bob_feeder',
                           'bob_ai_ro', 'bob_evaluador')
         AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`)
    assert.deepEqual(rows, [])
  })

  test('22 · two concurrent passes of one organization fire once (the lock covers the anomaly half)', async () => {
    const c1 = new pg.Client({ connectionString: DB_URL })
    const c2 = new pg.Client({ connectionString: DB_URL })
    await c1.connect(); await c2.connect()
    let r
    try {
      await db.query('BEGIN')
      r = await rule()
      await response(r)
      await cells(steady(24))
      await cells([[0, 100]])
      await db.query('COMMIT')
      const { rows: [{ pid }] } = await c2.query('SELECT pg_backend_pid() AS pid')
      await c1.query('BEGIN'); await c2.query('BEGIN')
      await c1.query('SELECT * FROM bob.bob_evaluate_anomalies_at($1, $2)', [TENANT_A, at(1)])
      const second = c2.query('SELECT * FROM bob.bob_evaluate_anomalies_at($1, $2)', [TENANT_A, at(1)])
      // Commit the first pass only once the second is blocked. A fixed sleep
      // let the second pass's slow read finish after the commit, so it saw the
      // first pass's state and the test passed without the lock. Without the
      // lock the second pass blocks later, on the state upsert, after it has
      // already written its own alert.
      let waiting
      for (let i = 0; i < 600 && !waiting; i++) {
        const { rows } = await db.query(`SELECT l.locktype FROM pg_locks l
          WHERE l.pid = $1 AND NOT l.granted`, [pid])
        waiting = rows[0]?.locktype
        if (!waiting) await new Promise((res) => setTimeout(res, 50))
      }
      assert.ok(waiting, 'the second pass never blocked')
      await c1.query('COMMIT')
      await second
      await c2.query('COMMIT')
      assert.equal(waiting, 'advisory', 'the second pass blocked on something other than the lock')
      assert.equal((await alerts(r)).length, 1)
    } finally {
      await c1.end(); await c2.end()
      await db.query('DELETE FROM bob.anomaly_evaluation_state WHERE anomaly_rule_id = $1', [r])
      await db.query('DELETE FROM bob.alert_log WHERE anomaly_rule_id = $1', [r])
      await db.query('DELETE FROM bob.anomaly_rules WHERE id = $1', [r])
      await db.query(`DELETE FROM bob.proj_metric_counts WHERE feeder_version = 'slice8-test'`)
    }
  })

  test('23 · a raise inside the anomaly half rolls back the threshold half', async () => {
    await inTx(async () => {
      const { rows: [{ id: t }] } = await db.query(`INSERT INTO bob.threshold_configs (org_id, metric_id,
        upper_bound, scope_kind, scope_ref) VALUES ($1, $2, 20, 'entity', $3) RETURNING id`,
      [TENANT_A, METRIC, WHATSAPP])
      await db.query(`INSERT INTO bob.response_rules (org_id, threshold_id, type, name)
        VALUES ($1, $2, 'alert', 't')`, [TENANT_A, t])
      const r = await rule()
      await response(r)
      await nowCells(steady(24, -2))
      await nowCells([[-2, 50]])
      const fired = async () => (await db.query(
        'SELECT count(*)::int AS n FROM bob.alert_log WHERE threshold_id = $1', [t])).rows[0].n
      // Control: unsabotaged, the threshold half writes its alert.
      await db.query('SAVEPOINT control')
      await db.query('SELECT * FROM bob.bob_evaluate($1)', [TENANT_A])
      assert.equal(await fired(), 1)
      await db.query('ROLLBACK TO SAVEPOINT control')
      await db.query(`CREATE FUNCTION pg_temp.boom() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'the anomaly half failed'; END $$`)
      await db.query(`CREATE TRIGGER boom BEFORE INSERT ON bob.anomaly_evaluation_state
        FOR EACH ROW EXECUTE FUNCTION pg_temp.boom()`)
      const e = await refusal('SELECT * FROM bob.bob_evaluate($1)', [TENANT_A])
      assert.match(e?.message ?? '', /anomaly half failed/)
      assert.equal(await fired(), 0)
    })
  })

  test('24 · tenant B\'s rules and cells are never read or written by tenant A\'s cycle', async () => {
    await inTx(async () => {
      const a = await rule()
      await response(a)
      const { rows: [bRule] } = await db.query(`INSERT INTO bob.anomaly_rules (org_id, metric_id,
        name, enabled, method, seasonality, baseline_days, min_baseline_n, deviation, direction)
        VALUES ($1, $2, 'B', true, 'robust_z', 'none', 1, 12, 3.5, 'both') RETURNING id`, [TENANT_B, METRIC])
      await db.query(`INSERT INTO bob.response_rules (org_id, anomaly_rule_id, type, name)
        VALUES ($1, $2, 'alert', 'b')`, [TENANT_B, bRule.id])
      await cells(steady(24))
      await cells([[0, 100]])
      const out = await evaluate(1)
      assert.ok(out.some((o) => o.outcome === 'fired'))
      assert.ok(!out.some((o) => o.subject_key.includes(bRule.id)), 'A\'s cycle judged B\'s rule')
      assert.deepEqual(await stateRows(bRule.id), [])
      assert.deepEqual(await alerts(bRule.id), [])
      const { rows: [n] } = await db.query(`SELECT
        (SELECT count(*) FROM bob.anomaly_evaluation_state WHERE org_id = $1)::int
        + (SELECT count(*) FROM bob.alert_log WHERE org_id = $1 AND anomaly_rule_id IS NOT NULL)::int AS n`,
      [TENANT_B])
      assert.equal(n.n, 0)
    })
  })

  test('25 · a 24 h catch-up over 14 days of cells reads bob_cell_state once, not once per bucket', async () => {
    await inTx(async () => {
      const r = await rule({ seasonality: 'hour_of_day', baseline_days: 14, min_baseline_n: 48 })
      await response(r)
      await cells(Array.from({ length: 15 * DAY }, (_, k) => [k - 14 * DAY, 9 + (k % 3)]))
      await db.query(`SET LOCAL track_functions = 'all'`)
      const calls = async () => (await db.query(`SELECT coalesce(sum(calls), 0)::int AS n
        FROM pg_stat_xact_user_functions
         WHERE funcid = 'bob.bob_cell_state(uuid, uuid[], timestamptz, timestamptz)'::regprocedure`)).rows[0].n
      const before = await calls()
      await evaluate(DAY)
      const [s, ...more] = await stateRows(r)
      assert.deepEqual(more, [])
      assert.equal(s.last_bucket_evaluated.toISOString(), at(DAY - 1), 'the catch-up did not reach the last bucket')
      const n = (await calls()) - before
      assert.ok(n >= 1 && n <= 1, `bob_cell_state was read ${n} times for one subject`)
    })
  })
})

// ── §6 · Flink's detections (A6) ───────────────────────────────────────────
describe('§6 · detections are shown, not evaluated', () => {
  const detection = (cols = {}) => db.query(`
    INSERT INTO bob.proj_detections (org_id, detection_id, channel_id, detection, detected_at,
      correlation_id, source_watermark, feeder_version)
    VALUES ($1, $2, $3, 'pattern', $4, $5, $6, 'slice8-test')`,
  [cols.org ?? TENANT_A, cols.id ?? 'd-1', cols.channel === undefined ? WHATSAPP : cols.channel,
    cols.at ?? at(0), cols.correlation ?? 'c-1', cols.watermark ?? at(2)])

  test('26 · an empty proj_detections changes no output of the evaluator', async () => {
    await inTx(async () => {
      await db.query(`SELECT bob.proj_ensure_partition('bob.proj_detections'::regclass, '2026-11-01')`)
      const r = await rule()
      await response(r)
      await cells(steady(24))
      await cells([[0, 100]])
      await db.query('SAVEPOINT empty')
      const empty = await evaluate(1)
      await db.query('ROLLBACK TO SAVEPOINT empty')
      await detection()
      const full = await evaluate(1)
      const strip = (rows) => rows.map(({ alert_id, ...o }) => o)
      assert.deepEqual(strip(full), strip(empty))
    })
  })

  test('the detector depends on no detection, no evaluation state and no response (pg_depend)', async () => {
    const { rows } = await db.query(`
      SELECT p.proname, c.relname
        FROM pg_depend d
        JOIN pg_proc p ON p.oid = d.objid AND d.classid = 'pg_proc'::regclass
        JOIN pg_class c ON c.oid = d.refobjid AND d.refclassid = 'pg_class'::regclass
       WHERE p.pronamespace = 'bob'::regnamespace
         AND p.proname IN ('bob_anomaly_status', 'bob_anomaly_evaluation_input')`)
    assert.ok(rows.some((r) => r.proname === 'bob_anomaly_status' && r.relname === 'anomaly_rules'),
      'pg_depend shows nothing for bob_anomaly_status: is its body SQL-standard?')
    const status = rows.filter((r) => r.proname === 'bob_anomaly_status').map((r) => r.relname)
    for (const t of ['proj_detections', 'anomaly_evaluation_state', 'evaluation_state', 'response_rules', 'alert_log']) {
      assert.ok(!status.includes(t), `bob_anomaly_status reads ${t}`)
    }
    assert.ok(!rows.some((r) => r.relname === 'proj_detections'), 'the detector reads proj_detections')
    const { rows: src } = await db.query(`SELECT prosrc FROM pg_proc
      WHERE proname = 'bob_evaluate_anomalies_at' AND pronamespace = 'bob'::regnamespace`)
    assert.equal(src.length, 1)
    assert.ok(!/proj_detections/.test(src[0].prosrc), 'the evaluator reads proj_detections')
  })

  test('27 · with no detection watermark, bob_detections says detections_source_absent', async () => {
    await inTx(async () => {
      const { rows } = await db.query('SELECT * FROM bob.bob_detections($1, $2::uuid[], $3, $4)',
        [TENANT_A, [WHATSAPP], at(0), at(12)])
      assert.equal(rows.length, 1, JSON.stringify(rows))
      assert.deepEqual(rows[0].reasons, ['detections_source_absent'])
      assert.equal(rows[0].detection_id, null)
    })
  })

  test('28 · a detection is returned with source flink and writes no alert; org-wide ones reach any channel filter', async () => {
    await inTx(async () => {
      await db.query(`SELECT bob.proj_ensure_partition('bob.proj_detections'::regclass, '2026-11-01')`)
      await detection({ id: 'd-1', watermark: at(20) })
      await detection({ id: 'd-org', channel: null, correlation: 'c-2', at: at(1), watermark: at(20) })
      await detection({ id: 'd-voice', channel: VOICE, correlation: 'c-3', at: at(1), watermark: at(20) })
      await detection({ id: 'd-b', org: TENANT_B, channel: null, correlation: 'c-4', watermark: at(20) })
      const before = (await db.query('SELECT count(*)::int AS n FROM bob.alert_log')).rows[0].n
      const { rows } = await db.query(`SELECT * FROM bob.bob_detections($1, $2::uuid[], $3, $4)
        ORDER BY detection_id`, [TENANT_A, [WHATSAPP], at(0), at(12)])
      assert.deepEqual(rows.map((r) => r.detection_id), ['d-1', 'd-org'])
      assert.ok(rows.every((r) => r.source === 'flink' && r.reasons.length === 0), JSON.stringify(rows))
      assert.equal((await db.query('SELECT count(*)::int AS n FROM bob.alert_log')).rows[0].n, before)
      // A watermark short of the frame's end is no evidence for the frame.
      const { rows: late } = await db.query('SELECT * FROM bob.bob_detections($1, $2::uuid[], $3, $4)',
        [TENANT_A, [WHATSAPP], at(0), at(40)])
      assert.ok(late.some((r) => r.reasons.includes('detections_source_absent')), JSON.stringify(late))
    })
  })
})

// ── §8 · guards ────────────────────────────────────────────────────────────
describe('§8 · guards', () => {
  test('6 · the tenancy suite finds anomaly_evaluation_state with no new code', async () => {
    const tables = (await tenantTables(db)).map((t) => t.qualified)
    assert.ok(tables.includes('bob.anomaly_evaluation_state'), tables.join(', '))
  })

  test('bob_anomaly_status is invoker, SQL-standard, and runs under RLS for a member', async () => {
    const { rows: [p] } = await db.query(`SELECT prosecdef, prosqlbody IS NOT NULL AS atomic
      FROM pg_proc WHERE oid = 'bob.bob_anomaly_status(uuid, uuid[], timestamptz, timestamptz)'::regprocedure`)
    assert.deepEqual(p, { prosecdef: false, atomic: true })
    for (const role of ['bob_app', 'authenticated']) {
      const { rows: [h] } = await db.query(`SELECT has_function_privilege($1,
        'bob.bob_anomaly_status(uuid, uuid[], timestamptz, timestamptz)', 'EXECUTE') AS x`, [role])
      assert.equal(h.x, true, `${role} cannot read anomalies`)
    }
  })

  test('an alert names a threshold or an anomaly rule, never both; an anomaly names its rule', async () => {
    await inTx(async () => {
      const r = await rule()
      const { rows: [t] } = await db.query(`INSERT INTO bob.threshold_configs (org_id, metric_id,
        upper_bound) VALUES ($1, $2, 10) RETURNING id`, [TENANT_A, METRIC])
      assert.equal((await refusal(`INSERT INTO bob.alert_log (org_id, metric_id, metric_name,
        alert_type, severity) VALUES ($1, 'm', 'm', 'anomaly', 'warning')`, [TENANT_A]))?.code, '23514')
      assert.equal((await refusal(`INSERT INTO bob.alert_log (org_id, metric_id, metric_name,
        alert_type, severity, threshold_id, anomaly_rule_id) VALUES ($1, 'm', 'm', 'upper', 'warning', $2, $3)`,
      [TENANT_A, t.id, r]))?.code, '23514')
    })
  })

  test('an organization with anomaly alerts can still be removed', async () => {
    await inTx(async () => {
      const r = await rule()
      await response(r)
      await cells(steady(24))
      await cells([[0, 100]])
      await evaluate(1)
      assert.equal((await alerts(r)).length, 1)
      await db.query('SAVEPOINT gone')
      const e = await clearTenants(db).then(() => null, (x) => x)
      await db.query('ROLLBACK TO SAVEPOINT gone')
      assert.equal(e, null)
    })
  })
})
