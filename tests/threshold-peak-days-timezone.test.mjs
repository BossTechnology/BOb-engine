// BOb-50 ticket 3.5 · manual peak windows with days of the week and a time
// zone. Spec: docs/hora-pico.md. Seen failing against the chain without
// 20261216120000 and 20261216120100 (no peak_timezone, days ignored).
//
// Same world as tests/slice5-thresholds.test.mjs. T0, 2026-11-25 10:00 UTC,
// is a Wednesday (ISO weekday 3). Rows are written inside a transaction that
// rolls back.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  connect, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, loadBr3Rulings,
  TENANT_A,
} from './helpers/db.mjs'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // lag 0
const T0 = Date.parse('2026-11-25T10:00:00Z')            // Wednesday
const B = 300_000
const at = (i) => new Date(T0 + i * B).toISOString()

let db
let METRIC, ACTOR   // a configured count metric on WhatsApp, discovered

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await loadBr3Rulings(db)
  await db.query(`SELECT bob.proj_ensure_partition('bob.proj_metric_counts'::regclass, '2026-11-01')`)
  const { rows } = await db.query(`
    SELECT w.metric, w.actor_type
      FROM bob.bob_cell_state($1, ARRAY[$2]::uuid[], $3, $4) w
      JOIN bob.cell_catalog k ON k.metric = w.metric
     WHERE k.source = 'proj_metric_counts' AND w.actor_type IS NOT NULL AND NOT k.degenerate
       AND w.state IN ('pending', 'not_observed')
     ORDER BY w.metric, w.actor_type LIMIT 1`, [TENANT_A, WHATSAPP, at(0), at(1)])
  assert.ok(rows.length, 'no count metric configured on WhatsApp')
  ;({ metric: METRIC, actor_type: ACTOR } = rows[0])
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

// One sealed breaching row (50 against a bound of 10) at T0.
async function breachAtT0() {
  await db.query(`
    INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
      bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
    VALUES ($1, $2, $3, $4, $5, 50, 50, true, $6, 'bob-50-test')`,
  [TENANT_A, WHATSAPP, ACTOR, METRIC, at(0), at(1)])
}

async function threshold(cols = {}) {
  const c = { org_id: TENANT_A, metric_id: METRIC, upper_bound: 10, scope_kind: 'entity',
    scope_ref: WHATSAPP, peak_mode: 'manual', ...cols }
  if (c.peak_windows !== undefined) c.peak_windows = JSON.stringify(c.peak_windows)
  const keys = Object.keys(c)
  const { rows: [r] } = await db.query(
    `INSERT INTO bob.threshold_configs (${keys.join(', ')})
     VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(c))
  return r.id
}

// Is T0's bucket inside the threshold's peak window? One threshold per scope
// (F-48), so each probe is undone before the next.
const inPeak = async (cols) => {
  await db.query('SAVEPOINT peak')
  try { return await probePeak(cols) } finally { await db.query('ROLLBACK TO SAVEPOINT peak') }
}
const probePeak = async (cols) => {
  const t = await threshold(cols)
  const { rows: [s] } = await db.query(`
    SELECT status, in_peak_window, reasons FROM bob.bob_threshold_status($1, ARRAY[$2]::uuid[], $3, $4)
     WHERE threshold_id = $5 AND actor_type = $6`, [TENANT_A, WHATSAPP, at(0), at(1), t, ACTOR])
  assert.equal(s.status, 'breach', JSON.stringify(s))
  assert.deepEqual(s.reasons, s.in_peak_window ? ['suppressed_peak_window'] : [])
  return s.in_peak_window
}

describe('3.5 · the windows saved before keep working the same', () => {
  test('a threshold written without a time zone gets UTC', async () => {
    await inTx(async () => {
      const t = await threshold({ peak_windows: [{ start: '10:00', end: '11:00' }] })
      const { rows: [r] } = await db.query(
        'SELECT peak_timezone FROM bob.threshold_configs WHERE id = $1', [t])
      assert.equal(r.peak_timezone, 'UTC')
    })
  })

  const OLD = [
    ['10:00-11:00 holds 10:00 UTC', [{ start: '10:00', end: '11:00' }], true],
    ['09:00-10:00 ends before it', [{ start: '09:00', end: '10:00' }], false],
    ['23:00-10:05 crosses midnight and holds it', [{ start: '23:00', end: '10:05' }], true],
    ['22:00-02:00 crosses midnight and misses it', [{ start: '22:00', end: '02:00' }], false],
  ]
  for (const [what, w, expected] of OLD) {
    test(`old window, no days, UTC · ${what}`, async () => {
      await inTx(async () => {
        await breachAtT0()
        assert.equal(await inPeak({ peak_windows: w }), expected)
      })
    })
  }
})

describe('3.5 · the time zone', () => {
  test('05:00-06:00 in Bogotá holds 10:00 UTC; the same window in UTC does not', async () => {
    await inTx(async () => {
      await breachAtT0()
      const w = [{ start: '05:00', end: '06:00' }]
      assert.equal(await inPeak({ peak_windows: w, peak_timezone: 'America/Bogota' }), true)
      assert.equal(await inPeak({ peak_windows: w }), false)
    })
  })

  test('daylight saving is followed: in November 10:00 UTC is 11:00 in Madrid, not 12:00', async () => {
    await inTx(async () => {
      await breachAtT0()
      // CET in November (UTC+1): 10:00 UTC is 11:00 local.
      assert.equal(await inPeak({ peak_windows: [{ start: '11:00', end: '12:00' }],
        peak_timezone: 'Europe/Madrid' }), true)
      assert.equal(await inPeak({ peak_windows: [{ start: '12:00', end: '13:00' }],
        peak_timezone: 'Europe/Madrid' }), false)
    })
  })

  test('an unknown time zone is refused; a known one is accepted', async () => {
    await inTx(async () => {
      const e = await refusal(`INSERT INTO bob.threshold_configs (org_id, metric_id, upper_bound,
        scope_kind, scope_ref, peak_timezone) VALUES ($1, $2, 10, 'entity', $3, 'Mars/Olympus')`,
      [TENANT_A, METRIC, WHATSAPP])
      assert.equal(e?.code, '23514', e?.message ?? 'accepted')
      const t = await threshold({ peak_timezone: 'America/Bogota' })
      const u = await refusal(`UPDATE bob.threshold_configs SET peak_timezone = 'Nowhere' WHERE id = $1`, [t])
      assert.equal(u?.code, '23514', u?.message ?? 'accepted')
    })
  })
})

describe('3.5 · the days of the week (ISO, 1 = Monday)', () => {
  test('a window on Wednesday holds it; one on Monday and Tuesday does not', async () => {
    await inTx(async () => {
      await breachAtT0()
      assert.equal(await inPeak({ peak_windows: [{ start: '10:00', end: '11:00', days: [3] }] }), true)
      assert.equal(await inPeak({ peak_windows: [{ start: '10:00', end: '11:00', days: [1, 2] }] }), false)
    })
  })

  test('the day is the local one: Wednesday 10:00 UTC is Thursday in Kiritimati (UTC+14)', async () => {
    await inTx(async () => {
      await breachAtT0()
      const tz = 'Pacific/Kiritimati'   // local 00:00 Thursday
      assert.equal(await inPeak({ peak_windows: [{ start: '00:00', end: '01:00', days: [4] }], peak_timezone: tz }), true)
      assert.equal(await inPeak({ peak_windows: [{ start: '00:00', end: '01:00', days: [3] }], peak_timezone: tz }), false)
    })
  })

  test('a window that crosses midnight belongs to the day it starts', async () => {
    await inTx(async () => {
      await breachAtT0()
      const tz = 'Pacific/Kiritimati'   // local 00:00 Thursday: the tail of Wednesday 22:00-02:00
      assert.equal(await inPeak({ peak_windows: [{ start: '22:00', end: '02:00', days: [3] }], peak_timezone: tz }), true)
      assert.equal(await inPeak({ peak_windows: [{ start: '22:00', end: '02:00', days: [4] }], peak_timezone: tz }), false)
    })
  })

  const BAD_DAYS = [
    ['a day 0', [0]], ['a day 8', [8]], ['an empty list', []], ['a string day', ['3']],
    ['a fraction', [1.5]], ['a repeated day', [3, 3]], ['an object, not a list', { wed: true }],
  ]
  for (const [what, days] of BAD_DAYS) {
    test(`peak_windows refuses ${what}`, async () => {
      await inTx(async () => {
        const e = await refusal(`INSERT INTO bob.threshold_configs (org_id, metric_id, upper_bound,
          scope_kind, scope_ref, peak_windows) VALUES ($1, $2, 10, 'entity', $3, $4::jsonb)`,
        [TENANT_A, METRIC, WHATSAPP, JSON.stringify([{ start: '09:00', end: '10:00', days }])])
        assert.equal(e?.code, '23514', e?.message ?? 'accepted')
      })
    })
  }
})

describe('3.5 · observed is still not supported', () => {
  test('peak_mode observed is not_evaluated with peak_observed_unsupported, whatever the zone', async () => {
    await inTx(async () => {
      await breachAtT0()
      const t = await threshold({ peak_mode: 'observed', peak_timezone: 'America/Bogota' })
      const { rows: [s] } = await db.query(`
        SELECT status, reasons FROM bob.bob_threshold_status($1, ARRAY[$2]::uuid[], $3, $4)
         WHERE threshold_id = $5 AND actor_type = $6`, [TENANT_A, WHATSAPP, at(0), at(1), t, ACTOR])
      assert.deepEqual([s.status, s.reasons], ['not_evaluated', ['peak_observed_unsupported']])
    })
  })
})
