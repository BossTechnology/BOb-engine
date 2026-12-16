// Slice 4 · sentiment, against docs/slice-4-sentiment.md §8 (tests 1 to 21)
// and §9 (D55, signed by Henry on Relevo task 14: tests 22 and 23 of the
// switch, at the end of this file, from release/febor-v2; and test 23 of the
// auto-off period through the reference feeder, from main). Each guard was
// seen failing before it was trusted: first against the chain without the
// Slice 4 migrations, then by sabotage. The table is in
// contract-amendments.md, "Slice 4 · built".
//
// The world is the two-tenant fixture, the roster, the feeder's world and the
// Slice 3 world. Every projection row is written here, by hand, inside a
// transaction that rolls back, so each bucket's count and seal is chosen by the
// test. The figures are invented. The panel is read as bob_app holding a
// tenant's claim, the way bob-web reads it.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { MemoryTruthStore } from '../feeder/memory-truth-store.mjs'
import { runFeeder, project, readMaps } from '../feeder/reference-feeder.mjs'
import { kindOf } from '../feeder/event-mapping.mjs'
import {
  connect, connectAs, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, loadBr3Rulings,
  TENANT_A, TENANT_B,
} from './helpers/db.mjs'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // lag 0, orga, no meca_rum
const VOICE = 'aaaaaaaa-2222-4000-8000-00000000000a'     // lag 900, no orga, no meca_rum
const WEBSITE = 'aaaaaaaa-2222-4000-8000-00000000000b'   // lag NULL, orga and meca_rum
const CHAT = 'aaaaaaaa-2222-4000-8000-00000000000d'      // lag 60, orga and meca_rum
const B_CHAT = 'bbbbbbbb-2222-4000-8000-00000000000c'    // tenant B, orga
const ALL = [WHATSAPP, VOICE, WEBSITE, CHAT]
const STATES = ['s0', 's1', 's2', 's3', 's4']
const T0 = Date.parse('2026-11-25T10:00:00Z')
const BUCKET = 300_000
const at = (i) => new Date(T0 + i * BUCKET).toISOString()
const FROM = at(0)
const TO = at(12)
// Late enough to seal every frame bucket of every channel that declares a lag.
const WATERMARK = at(40)

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await loadBr3Rulings(db)
  await db.query('GRANT bob_app TO current_user')
  for (const t of ['bob.proj_sentiment', 'bob.proj_metric_counts', 'bob.proj_rum_signals']) {
    await db.query(`SELECT bob.proj_ensure_partition('${t}'::regclass, '2026-11-01')`)
  }
})
after(async () => {
  await db?.query('REVOKE bob_app FROM current_user')
  await db?.end()
})

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// Read as bob_app holding a tenant's claim, inside the transaction that wrote
// the rows. The role and the claim end with the transaction.
async function read(sql, params = [], org = TENANT_A) {
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
    [JSON.stringify({ org_id: org })])
  await db.query('SET LOCAL ROLE bob_app')
  try { return (await db.query(sql, params)).rows } finally { await db.query('RESET ROLE') }
}

// A statement as bob_app that is expected to be refused. The savepoint puts the
// role back.
async function appRefusal(sql, params = [], org = TENANT_A) {
  await db.query('SAVEPOINT probe')
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
    [JSON.stringify({ org_id: org })])
  await db.query('SET LOCAL ROLE bob_app')
  try {
    await db.query(params.length ? { text: sql, values: params } : sql)
    await db.query('RESET ROLE')
    await db.query('RELEASE SAVEPOINT probe')
    return null
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT probe')
    return e
  }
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

// ── Seeding, by hand ────────────────────────────────────────────────────────
// One proj_sentiment row per state named in `reading` or `closing`. A state
// given 0 is a row with a zero (an observed bucket with nothing in it); a state
// not named has no row.
async function sent(channel, source, i, reading = {}, { closing = {}, sealed = true, org = TENANT_A } = {}) {
  for (const s of new Set([...Object.keys(reading), ...Object.keys(closing)])) {
    await db.query(`
      INSERT INTO bob.proj_sentiment (org_id, channel_id, source, state, bucket_start,
        reading_count, closing_count, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'slice4-test')`,
    [org, channel, source, s, at(i), reading[s] ?? 0, closing[s] ?? 0, sealed, WATERMARK])
  }
}

// The three failure counts of a bucket, each with the true denominator in its
// session_count. A count left `undefined` writes no row for that metric.
async function fail(channel, i, { abstained, classifier_down, label_missing, turns, sealed = true, org = TENANT_A }) {
  for (const [metric, n] of Object.entries({ abstained, classifier_down, label_missing })) {
    if (n === undefined) continue
    await db.query(`
      INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
        bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, 'user', $3, $4, $5, $6, $7, $8, 'slice4-test')`,
    [org, channel, metric, at(i), n, turns, sealed, WATERMARK])
  }
}

async function rum(channel, i, { sealed = true, signals = ['rage_click', 'clean_session'] } = {}) {
  for (const signal of signals) {
    await db.query(`
      INSERT INTO bob.proj_rum_signals (org_id, channel_id, signal, bucket_start,
        signal_count, session_count, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, $3, $4, 2, 5, $5, $6, 'slice4-test')`,
    [TENANT_A, channel, signal, at(i), sealed, WATERMARK])
  }
}

const weight = (w, org = TENANT_A) => db.query(`
  INSERT INTO bob.sentiment_config (org_id, mechanical_weight) VALUES ($1, $2)
  ON CONFLICT (org_id) DO UPDATE SET mechanical_weight = EXCLUDED.mechanical_weight`, [org, w])

// A full ORGA bucket whose accounting closes: 10 turns, 8 labelled.
const orgaClean = async (channel, i) => {
  await sent(channel, 'orga', i, { s0: 5, s2: 3 })
  await fail(channel, i, { abstained: 1, classifier_down: 0, label_missing: 1, turns: 10 })
}

const COUNTS = ['s0_count', 's1_count', 's2_count', 's3_count', 's4_count', 'labelled',
  'closing_s0_count', 'closing_s1_count', 'closing_s2_count', 'closing_s3_count',
  'closing_s4_count', 'abstained', 'classifier_down', 'label_missing', 'customer_turns']
const SHARES = ['s0_share', 's1_share', 's2_share', 's3_share', 's4_share']
const num = (v) => (v === null || v === undefined ? null : Number(v))
const norm = (r) => {
  const out = { ...r, bucket_start: r.bucket_start ? new Date(r.bucket_start).toISOString() : null }
  for (const k of [...COUNTS, ...SHARES]) if (k in r) out[k] = num(r[k])
  return out
}

const panel = async (channels, { org = TENANT_A, from = FROM, to = TO } = {}) =>
  (await read(`SELECT * FROM bob.bob_sentiment_panel($1, $2::uuid[], $3, $4)
                ORDER BY channel_id, bucket_start, source`,
  [org, channels, from, to], org)).map(norm)

const rollup = async (channels, { org = TENANT_A, from = FROM, to = TO } = {}) =>
  (await read(`SELECT * FROM bob.bob_sentiment_rollup($1, $2::uuid[], $3, $4) ORDER BY source`,
    [org, channels, from, to], org)).map(norm)

const cells = async (channels, org = TENANT_A) => (await read(`
  SELECT * FROM bob.bob_cell_state($1, $2::uuid[], $3, $4)
   WHERE metric IN ('orga', 'meca') ORDER BY channel_id, metric, bucket_start`,
[org, channels, FROM, TO], org)).map((r) => ({
  ...r, bucket_start: new Date(r.bucket_start).toISOString(), value: num(r.value),
}))

const pick = (rows, channel, source, i) =>
  rows.find((r) => r.channel_id === channel && r.source === source && r.bucket_start === at(i))

// ── Vocabulary (FR-35, UI-03) · tests 1 to 5 ───────────────────────────────
describe('Vocabulary · observed, not observed, not configured', () => {
  test('1 · FR-35: no channel declares meca_rum, MECA is not_configured and never a 0; ORGA still shows', async () => {
    await inTx(async () => {
      await orgaClean(WHATSAPP, 0)
      const rows = await panel([WHATSAPP])
      const meca = rows.filter((r) => r.source === 'meca')
      assert.equal(meca.length, 12)
      for (const r of meca) {
        assert.equal(r.state, 'not_configured')
        assert.deepEqual(r.reasons, ['capability_not_declared:meca_rum'])
        for (const c of [...COUNTS.slice(0, 6), 'customer_turns']) assert.equal(r[c], null, c)
      }
      const orga = pick(rows, WHATSAPP, 'orga', 0)
      assert.equal(orga.state, 'observed')
      assert.equal(orga.labelled, 8)
      const [m] = (await rollup([WHATSAPP])).filter((r) => r.source === 'meca')
      assert.equal(m.state, 'not_configured')
      assert.deepEqual(m.reasons, ['capability_not_declared:meca_rum'])
      assert.equal(m.labelled, null)
    })
  })

  test('2 · a declared channel, a sealed bucket and no ORGA row is not_observed, never a zero distribution', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)          // the tenant's watermark seals the frame
      const r = pick(await panel([CHAT]), CHAT, 'orga', 5)
      assert.equal(r.state, 'not_observed')
      assert.deepEqual(r.reasons, ['no_liveness'])
      for (const c of [...STATES.map((s) => `${s}_count`), 'labelled', 'abstained',
        'classifier_down', 'label_missing', 'customer_turns']) assert.equal(r[c], null, c)
    })
  })

  test('3 · a voice channel (no orga_conversation) is ORGA not_configured, not not_observed', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      const rows = (await panel([VOICE])).filter((r) => r.source === 'orga')
      assert.equal(rows.length, 12)
      for (const r of rows) {
        assert.equal(r.state, 'not_configured')
        assert.deepEqual(r.reasons, ['capability_not_declared:orga_conversation'])
        assert.equal(r.labelled, null)
        assert.equal(r.abstained, null)
      }
    })
  })

  test('4 · customer_turns = 0 on an observed bucket is a real zero with none_observed, and no shares', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 1, { s0: 0 })
      await fail(CHAT, 1, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 0 })
      const r = pick(await panel([CHAT]), CHAT, 'orga', 1)
      assert.equal(r.state, 'observed')
      assert.ok(r.reasons.includes('none_observed'), JSON.stringify(r.reasons))
      assert.equal(r.labelled, 0)
      assert.equal(r.customer_turns, 0)
      assert.deepEqual(r.reasons.filter((x) => x === 'accounting_gap'), [])
      for (const c of SHARES) assert.equal(r[c], null, c)
    })
  })

  test('5 · UI-03: every cell whose figure is NULL or 0 carries at least one reason, over the whole frame', async () => {
    await inTx(async () => {
      await orgaClean(WHATSAPP, 0)
      await sent(CHAT, 'orga', 1, { s0: 0 })
      await fail(CHAT, 1, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 0 })
      await sent(CHAT, 'meca', 2, { s1: 4 })
      const rows = await panel(ALL)
      assert.ok(rows.length >= 4 * 2 * 12)
      const bare = rows.filter((r) => (r.labelled === null || r.labelled === 0) && r.reasons.length === 0)
      assert.deepEqual(bare.map((r) => `${r.channel_id} ${r.source} ${r.bucket_start} ${r.state}`), [])
    })
  })
})

// ── Distribution · tests 6 to 9 ────────────────────────────────────────────
describe('Distribution · counts, never percentages', () => {
  test('6 · the five counts are proj_sentiment.reading_count per state, and labelled is their sum', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 3, { s0: 7, s1: 4, s2: 0, s3: 2, s4: 1 })
      await fail(CHAT, 3, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 14 })
      const r = pick(await panel([CHAT]), CHAT, 'orga', 3)
      assert.deepEqual(STATES.map((s) => r[`${s}_count`]), [7, 4, 0, 2, 1])
      assert.equal(r.labelled, 14)
      assert.equal(r.customer_turns, 14)
    })
  })

  test('7 · a state with no row is 0 when the source is observed, NULL when it is not', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 3, { s0: 3 })
      await fail(CHAT, 3, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 3 })
      const rows = await panel([CHAT])
      const seen = pick(rows, CHAT, 'orga', 3)
      assert.deepEqual(STATES.map((s) => seen[`${s}_count`]), [3, 0, 0, 0, 0])
      const absent = pick(rows, CHAT, 'orga', 4)
      assert.equal(absent.state, 'not_observed')
      assert.deepEqual(STATES.map((s) => absent[`${s}_count`]), [null, null, null, null, null])
    })
  })

  test('8 · closing counts come back per state, never summed, ORGA only; MECA returns none', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 3, { s0: 5, s1: 2 }, { closing: { s0: 2, s3: 1 } })
      await fail(CHAT, 3, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 7 })
      await sent(CHAT, 'meca', 3, { s1: 4 })
      const rows = await panel([CHAT])
      const o = pick(rows, CHAT, 'orga', 3)
      assert.deepEqual([0, 1, 2, 3, 4].map((i) => o[`closing_s${i}_count`]), [2, 0, 0, 1, 0])
      assert.ok(!('closing_total' in o) && !('closing_count' in o), 'a summed closing column exists')
      const m = pick(rows, CHAT, 'meca', 3)
      for (let i = 0; i < 5; i++) assert.equal(m[`closing_s${i}_count`], null)
      // the table refuses what the panel would never return
      const e = await refusal(`INSERT INTO bob.proj_sentiment (org_id, channel_id, source, state,
        bucket_start, reading_count, closing_count, sealed, source_watermark, feeder_version)
        VALUES ($1, $2, 'meca', 's2', $3, 1, 1, true, $3, 'x')`, [TENANT_A, CHAT, at(7)])
      assert.ok(e, 'a MECA row with closing_count > 0 was accepted')
    })
  })

  test('9 · state and reasons equal bob_cell_state for every bucket (one implementation), MECA included', async () => {
    await inTx(async () => {
      await orgaClean(WHATSAPP, 0)
      await orgaClean(CHAT, 1)
      await sent(CHAT, 'orga', 2, { s0: 0 })
      await sent(CHAT, 'meca', 2, { s3: 3 })
      await sent(CHAT, 'meca', 3, { s1: 2 }, { sealed: false })
      await rum(CHAT, 3)
      await rum(CHAT, 4)
      await sent(WEBSITE, 'meca', 0, { s2: 1 })
      await rum(WEBSITE, 1)
      const p = await panel(ALL)
      const c = await cells(ALL)
      const src = p.filter((r) => r.source !== 'blended')
      assert.equal(src.length, c.length)
      for (const cell of c) {
        const r = pick(p, cell.channel_id, cell.metric, (Date.parse(cell.bucket_start) - T0) / BUCKET)
        assert.ok(r, `no panel row for ${cell.channel_id} ${cell.metric} ${cell.bucket_start}`)
        assert.equal(r.state, cell.state, `${cell.channel_id} ${cell.metric} ${cell.bucket_start}`)
        // the panel may add accounting_gap after the cell's own reasons, never remove one
        assert.deepEqual(r.reasons.filter((x) => x !== 'accounting_gap'), cell.reasons)
      }
    })
  })
})

// ── F-60 · the MECA branches of bob_cell_state ─────────────────────────────
describe('F-60 · the two MECA branches of bob_cell_state meet in one cell', () => {
  test('readings and a RUM row in one bucket: one cell, its figure the readings', async () => {
    await inTx(async () => {
      await sent(CHAT, 'meca', 2, { s0: 3, s3: 1 })
      await rum(CHAT, 2)
      const cell = (await cells([CHAT])).filter((x) => x.metric === 'meca' && x.bucket_start === at(2))
      assert.equal(cell.length, 1)
      assert.equal(cell[0].state, 'observed')
      assert.equal(cell[0].value, 4)
      assert.deepEqual(cell[0].reasons, [])
    })
  })

  test('a RUM row and no MECA reading is not an observed zero distribution (absent, not zero)', async () => {
    await inTx(async () => {
      await rum(CHAT, 2)
      const cell = (await cells([CHAT])).find((x) => x.metric === 'meca' && x.bucket_start === at(2))
      assert.notEqual(cell.state, 'observed', `MECA observed with value ${cell.value} from RUM alone`)
      assert.equal(cell.value, null)
    })
  })

  test('RUM rows do not move the figure or the seal of a bucket that has readings', async () => {
    await inTx(async () => {
      await sent(CHAT, 'meca', 2, { s1: 2 }, { sealed: true })
      await rum(CHAT, 2, { sealed: false })
      const cell = (await cells([CHAT])).find((x) => x.metric === 'meca' && x.bucket_start === at(2))
      assert.equal(cell.value, 2)
      assert.equal(cell.provisional, false)
    })
  })
})

// ── Label failures · tests 10 to 12 ────────────────────────────────────────
describe('Label failures beside the distribution', () => {
  test('10 · labelled + abstained + classifier_down + label_missing = customer_turns on a sealed observed ORGA bucket; a sabotaged row returns accounting_gap', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      const ok = pick(await panel([CHAT]), CHAT, 'orga', 0)
      assert.equal(ok.labelled + ok.abstained + ok.classifier_down + ok.label_missing, ok.customer_turns)
      assert.ok(!ok.reasons.includes('accounting_gap'))

      await db.query(`UPDATE bob.proj_metric_counts SET event_count = event_count + 1
                       WHERE metric_id = 'abstained' AND channel_id = $1 AND bucket_start = $2`, [CHAT, at(0)])
      const bad = pick(await panel([CHAT]), CHAT, 'orga', 0)
      assert.ok(bad.reasons.includes('accounting_gap'), JSON.stringify(bad.reasons))
      assert.equal(bad.labelled, 8, 'nothing renormalised')
      assert.equal(bad.abstained, 2, 'nothing renormalised')
    })
  })

  test('10b · a missing denominator or a missing failure row on a sealed bucket with readings is a gap, not a zero', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 0, { s0: 4 })                       // no failure rows at all
      await sent(CHAT, 'orga', 1, { s0: 4 })
      await fail(CHAT, 1, { abstained: 0, classifier_down: 0, turns: 4 })  // no label_missing row
      await sent(CHAT, 'orga', 2, { s0: 4 }, { sealed: false })    // provisional: label_missing exists only at seal
      await fail(CHAT, 2, { abstained: 0, classifier_down: 0, turns: 4, sealed: false })
      const rows = await panel([CHAT])
      for (const i of [0, 1]) assert.ok(pick(rows, CHAT, 'orga', i).reasons.includes('accounting_gap'), `bucket ${i}`)
      const open = pick(rows, CHAT, 'orga', 2)
      assert.ok(!open.reasons.includes('accounting_gap'))
      assert.equal(open.label_missing, null)
    })
  })

  test('11 · the failure counts are not_applicable for asa, human and arep, and not_configured without orga_conversation', async () => {
    await inTx(async () => {
      const metrics = ['abstained', 'classifier_down', 'label_missing']
      for (const actor of ['asa', 'human', 'arep']) {
        const rows = (await read(`SELECT * FROM bob.bob_cell_state($1, $2::uuid[], $3, $4)
          WHERE metric = ANY ($5) AND actor_type = $6`,
        [TENANT_A, [CHAT], FROM, at(1), metrics, actor]))
        assert.equal(rows.length, 3, actor)
        assert.deepEqual([...new Set(rows.map((r) => r.state))], ['not_applicable'], actor)
      }
      const voice = (await panel([VOICE])).filter((r) => r.source === 'orga')
      for (const r of voice) {
        assert.equal(r.state, 'not_configured')
        assert.deepEqual([r.abstained, r.classifier_down, r.label_missing, r.customer_turns], [null, null, null, null])
      }
      await orgaClean(CHAT, 0)            // failure rows exist for the bucket, and MECA has readings in it
      await sent(CHAT, 'meca', 0, { s0: 2 })
      const meca = (await panel([CHAT])).filter((r) => r.source === 'meca')
      assert.equal(pick(meca, CHAT, 'meca', 0).state, 'observed')
      for (const r of meca) assert.deepEqual([r.abstained, r.classifier_down, r.label_missing], [null, null, null], 'MECA carries no label failure')
    })
  })

  test('12 · no column of the panel is a sixth state (discovered from the function\'s output)', async () => {
    const { rows } = await db.query(`
      SELECT p.proname AS fn, a.name
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace,
             LATERAL unnest(p.proargnames, p.proargmodes) a(name, mode)
       WHERE n.nspname = 'bob' AND p.proname LIKE 'bob\\_sentiment\\_%' AND a.mode = 't'`)
    const fns = new Set(rows.map((r) => r.fn))
    assert.ok(fns.has('bob_sentiment_panel') && fns.has('bob_sentiment_rollup'), [...fns].join())
    const sixth = rows.filter((r) => /^(closing_)?s\d+(_|$)/.test(r.name)
      && !/^(closing_)?s[0-4](_|$)/.test(r.name))
    assert.deepEqual(sixth, [])
    for (const f of ['abstained', 'classifier_down', 'label_missing']) {
      assert.ok(rows.some((r) => r.name === f), `${f} is not a column`)
    }
    // the failures are columns of their own, never a state value
    const { rows: rowsOfStateCol } = await db.query(`
      SELECT 1 FROM bob.cell_catalog WHERE metric IN ('abstained', 'classifier_down', 'label_missing')
         AND source = 'proj_sentiment'`)
    assert.equal(rowsOfStateCol.length, 0)
  })
})

// ── The blend · tests 13 to 17 ─────────────────────────────────────────────
describe('The blend · on shares, read when the function runs', () => {
  async function chatBlendWorld() {
    await sent(CHAT, 'orga', 0, { s0: 5, s2: 5 })
    await fail(CHAT, 0, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 10 })
    await sent(CHAT, 'meca', 0, { s0: 1, s3: 3 })
  }
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`)

  test('13 · w = 0.25: blended_share is 0.75·orga + 0.25·meca per state, computed on shares', async () => {
    await inTx(async () => {
      await chatBlendWorld()
      await weight(0.25)
      const rows = await panel([CHAT])
      const b = pick(rows, CHAT, 'blended', 0)
      assert.equal(b.state, 'observed')
      // orga shares .5 .0 .5 .0 .0, meca shares .25 .0 .0 .75 .0 (4 readings, not 10)
      const want = [0.75 * 0.5 + 0.25 * 0.25, 0, 0.75 * 0.5, 0.25 * 0.75, 0]
      STATES.forEach((s, i) => near(b[`${s}_share`], want[i]))
      near(STATES.reduce((t, s) => t + b[`${s}_share`], 0), 1)
      assert.deepEqual(STATES.map((s) => b[`${s}_count`]), [null, null, null, null, null], 'a blend has no counts')
    })
  })

  test('14 · changing w changes the blended row and changes no proj_sentiment row', async () => {
    await inTx(async () => {
      await chatBlendWorld()
      const sum = async () => (await db.query(`
        SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS m, count(*)::int AS n
          FROM bob.proj_sentiment t`)).rows[0]
      await weight(0.25)
      const before = await sum()
      const a = pick(await panel([CHAT]), CHAT, 'blended', 0)
      await weight(0.75)
      const b = pick(await panel([CHAT]), CHAT, 'blended', 0)
      assert.notEqual(a.s0_share, b.s0_share)
      near(b.s0_share, 0.25 * 0.5 + 0.75 * 0.25)
      assert.deepEqual(await sum(), before)
      assert.ok(before.n >= 4)
    })
  })

  test('15 · MECA not observed, or labelled = 0: no blended figure, blend_source_absent:meca, ORGA not renormalised', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 0, { s0: 5, s2: 5 })
      await fail(CHAT, 0, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 10 })
      await sent(CHAT, 'orga', 1, { s0: 5, s2: 5 })
      await fail(CHAT, 1, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 10 })
      await sent(CHAT, 'meca', 1, { s0: 0 })                       // observed, labelled = 0
      await weight(0.25)
      const rows = await panel([CHAT])
      for (const i of [0, 1]) {
        const b = pick(rows, CHAT, 'blended', i)
        assert.deepEqual(b.reasons, ['blend_source_absent:meca'], `bucket ${i}`)
        assert.notEqual(b.state, 'observed')
        for (const c of SHARES) assert.equal(b[c], null, `${c} in bucket ${i}`)
      }
      // the ORGA row alone is what it was
      assert.equal(pick(rows, CHAT, 'orga', 0).labelled, 10)
    })
  })

  test('15b · ORGA missing names orga; both missing names both; WhatsApp (no meca_rum) cannot blend', async () => {
    await inTx(async () => {
      await sent(CHAT, 'meca', 0, { s0: 2 })
      await weight(0.5)
      const rows = await panel([CHAT, WHATSAPP])
      assert.deepEqual(pick(rows, CHAT, 'blended', 0).reasons, ['blend_source_absent:orga'])
      assert.deepEqual(pick(rows, CHAT, 'blended', 1).reasons, ['blend_source_absent:orga', 'blend_source_absent:meca'])
      const w = pick(rows, WHATSAPP, 'blended', 0)
      assert.equal(w.state, 'not_configured')
      assert.ok(w.reasons.includes('blend_source_absent:meca'))
    })
  })

  test('16 · w = 0 is all ORGA; w NULL, or no config row, gives no blended row at all', async () => {
    await inTx(async () => {
      await chatBlendWorld()
      await weight(0)
      const b = pick(await panel([CHAT]), CHAT, 'blended', 0)
      assert.equal(b.state, 'observed')
      STATES.forEach((s, i) => near(b[`${s}_share`], [0.5, 0, 0.5, 0, 0][i]))

      await weight(null)
      assert.equal((await panel([CHAT])).filter((r) => r.source === 'blended').length, 0)
      await db.query('DELETE FROM bob.sentiment_config WHERE org_id = $1', [TENANT_A])
      assert.equal((await panel([CHAT])).filter((r) => r.source === 'blended').length, 0)
      assert.equal((await rollup([CHAT])).filter((r) => r.source === 'blended').length, 0)
    })
  })

  test('17 · a rollup sums counts across channels before shares, and blend_partial names the channel left out', async () => {
    await inTx(async () => {
      await sent(CHAT, 'orga', 0, { s0: 8, s2: 2 })
      await fail(CHAT, 0, { abstained: 0, classifier_down: 0, label_missing: 0, turns: 10 })
      await sent(CHAT, 'meca', 0, { s0: 1, s3: 1 })
      await sent(WEBSITE, 'orga', 0, { s1: 10 })
      await sent(WEBSITE, 'meca', 0, { s0: 5, s3: 5 })
      await sent(WHATSAPP, 'orga', 0, { s4: 9 })                    // no meca_rum: cannot blend
      await weight(0.25)
      const r = await rollup([CHAT, WEBSITE, WHATSAPP])
      const by = Object.fromEntries(r.map((x) => [x.source, x]))
      assert.deepEqual(STATES.map((s) => by.orga[`${s}_count`]), [8, 10, 2, 0, 9])
      assert.deepEqual(STATES.map((s) => by.meca[`${s}_count`]), [6, 0, 0, 6, 0])
      assert.equal(by.orga.state, 'observed')
      // orga over CHAT and WEBSITE: .4 .5 .1 0 0; meca: .5 0 0 .5 0
      const want = [0.75 * 0.4 + 0.25 * 0.5, 0.75 * 0.5, 0.75 * 0.1, 0.25 * 0.5, 0]
      STATES.forEach((s, i) => near(by.blended[`${s}_share`], want[i]))
      assert.deepEqual(by.blended.blend_partial, [WHATSAPP])
      assert.equal(by.orga.blend_partial ?? null, null)
    })
  })

  test('17b · a rollup with every channel blendable has no blend_partial', async () => {
    await inTx(async () => {
      await chatBlendWorld()
      await weight(0.25)
      const b = (await rollup([CHAT])).find((x) => x.source === 'blended')
      assert.equal(b.blend_partial, null)
      assert.equal(b.state, 'observed')
    })
  })
})

// ── Security · tests 18 to 21 ──────────────────────────────────────────────
describe('Security', () => {
  test('18 · the functions are invoker with a BEGIN ATOMIC body, in bob, found by name and by prosecdef', async () => {
    const { rows } = await db.query(`
      SELECT n.nspname, p.proname, p.prosecdef, p.prosqlbody IS NOT NULL AS atomic,
             p.prorettype = 'trigger'::regtype AS trigger
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.proname LIKE 'bob\\_sentiment\\_%' OR p.proname LIKE '%sentiment%'`)
    const names = rows.map((r) => r.proname)
    assert.ok(names.includes('bob_sentiment_panel') && names.includes('bob_sentiment_rollup'), names.join())
    assert.deepEqual(rows.filter((r) => r.nspname !== 'bob'), [], 'a sentiment function outside bob (F-51)')
    assert.deepEqual(rows.filter((r) => r.prosecdef), [], 'a sentiment function is a definer')
    // a trigger function cannot have a SQL-standard body; it reads nothing in bob
    assert.deepEqual(rows.filter((r) => !r.atomic && !r.trigger).map((r) => r.proname), [])
  })

  test('18b · the panel and the rollup read bob_cell_state, found in pg_depend', async () => {
    for (const fn of ['bob_sentiment_panel', 'bob_sentiment_rollup']) {
      const { rows: [r] } = await db.query(`
        WITH RECURSIVE reach(oid) AS (
          SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'bob' AND p.proname = $1
          UNION
          SELECT d.refobjid FROM pg_depend d JOIN reach r ON d.objid = r.oid
           WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_proc'::regclass)
        SELECT EXISTS (SELECT 1 FROM reach r JOIN pg_proc p ON p.oid = r.oid
                        WHERE p.proname = 'bob_cell_state') AS reaches`, [fn])
      assert.equal(r.reaches, true, `${fn} does not read bob_cell_state`)
    }
  })

  test('18c · only bob_app and authenticated execute them; bob_ai_ro, bob_feeder and anon do not', async () => {
    for (const fn of ['bob_sentiment_panel', 'bob_sentiment_rollup']) {
      const { rows: [r] } = await db.query(`
        SELECT p.oid AS oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'bob' AND p.proname = $1`, [fn])
      for (const [role, want] of [['bob_app', true], ['authenticated', true], ['bob_ai_ro', false],
        ['bob_feeder', false], ['bob_evaluador', false], ['anon', false], ['service_role', false]]) {
        const { rows: [x] } = await db.query('SELECT has_function_privilege($1, $2::oid, \'EXECUTE\') AS ok', [role, r.oid])
        assert.equal(x.ok, want, `${role} on ${fn}`)
      }
    }
  })

  test('19 · tenant B\'s rows never reach tenant A\'s panel, and B\'s weight is never read for A', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      await sent(CHAT, 'meca', 0, { s0: 4 })
      await sent(B_CHAT, 'orga', 0, { s4: 99 }, { org: TENANT_B })
      await weight(null, TENANT_A)
      await weight(0.9, TENANT_B)
      const a = await panel([CHAT, B_CHAT])
      assert.deepEqual([...new Set(a.map((r) => r.channel_id))], [CHAT])
      assert.equal(a.filter((r) => r.source === 'blended').length, 0, 'B\'s weight blended A\'s rows')
      assert.deepEqual(a.map((r) => r.s4_count).filter((v) => v), [])
      // A's claim asking for B's organization gets nothing
      const cross = await read(`SELECT * FROM bob.bob_sentiment_panel($1, $2::uuid[], $3, $4)`,
        [TENANT_B, [B_CHAT], FROM, TO], TENANT_A)
      assert.deepEqual(cross, [], 'tenant A\'s claim read tenant B\'s panel')
      const asA = await read('SELECT org_id FROM bob.sentiment_config')
      assert.deepEqual(asA.map((r) => r.org_id), [TENANT_A], 'A reads its own row and not B\'s')
      const asB = await read('SELECT * FROM bob.bob_sentiment_panel($1, $2::uuid[], $3, $4)',
        [TENANT_B, [B_CHAT], FROM, TO], TENANT_B)
      assert.ok(asB.every((r) => r.org_id === TENANT_B))
    })
  })

  test('20 · bob_app inserts and updates its own organization\'s weight and nothing else', async () => {
    await inTx(async () => {
      assert.equal(await appRefusal(`INSERT INTO bob.sentiment_config (org_id, mechanical_weight) VALUES ($1, 0.3)`, [TENANT_A]), null)
      assert.equal(await appRefusal(`UPDATE bob.sentiment_config SET mechanical_weight = 0.4, updated_at = now() WHERE org_id = $1`, [TENANT_A]), null)
      assert.ok(await appRefusal(`INSERT INTO bob.sentiment_config (org_id, mechanical_weight) VALUES ($1, 0.3)`, [TENANT_B]), 'bob_app wrote another organization\'s row')
      await weight(0.1, TENANT_B)
      await db.query('SAVEPOINT s')
      await db.query(`SET LOCAL ROLE bob_app`)
      await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ org_id: TENANT_A })])
      const upd = await db.query(`UPDATE bob.sentiment_config SET mechanical_weight = 1 WHERE org_id = $1`, [TENANT_B])
      assert.equal(upd.rowCount, 0, 'bob_app moved another organization\'s weight')
      await db.query('ROLLBACK TO SAVEPOINT s')
      const del = await appRefusal(`DELETE FROM bob.sentiment_config WHERE org_id = $1`, [TENANT_A])
      assert.ok(del && /permission denied/.test(del.message), 'DELETE: ' + del?.message)
      const trunc = await appRefusal(`TRUNCATE bob.sentiment_config`)
      assert.ok(trunc && /permission denied/.test(trunc.message), 'TRUNCATE: ' + trunc?.message)
      for (const role of ['bob_feeder', 'bob_ai_ro', 'bob_evaluador', 'anon']) {
        const { rows: [r] } = await db.query(
          `SELECT has_table_privilege($1, 'bob.sentiment_config', 'SELECT,INSERT,UPDATE,DELETE') AS any`, [role])
        assert.equal(r.any, false, role)
      }
      const { rows: [a] } = await db.query(`SELECT has_table_privilege('authenticated', 'bob.sentiment_config', 'SELECT') AS r,
        has_table_privilege('authenticated', 'bob.sentiment_config', 'INSERT') AS w`)
      assert.deepEqual([a.r, a.w], [true, false])
    })
  })

  test('21 · a weight of 1.5 or -0.1 is refused; 0, 1 and NULL are accepted', async () => {
    await inTx(async () => {
      for (const w of [1.5, -0.1]) {
        assert.ok(await refusal(`INSERT INTO bob.sentiment_config (org_id, mechanical_weight) VALUES ($1, $2)`, [TENANT_A, w]), `${w} accepted`)
      }
      for (const w of [0, 1, null]) {
        await db.query('SAVEPOINT w')
        await db.query(`INSERT INTO bob.sentiment_config (org_id, mechanical_weight) VALUES ($1, $2)
          ON CONFLICT (org_id) DO UPDATE SET mechanical_weight = EXCLUDED.mechanical_weight`, [TENANT_A, w])
        await db.query('RELEASE SAVEPOINT w')
      }
    })
  })

  test('21b · a new organization has no blend: the weight is NULL by default', async () => {
    await inTx(async () => {
      await db.query('INSERT INTO bob.sentiment_config (org_id) VALUES ($1)', [TENANT_A])
      const { rows: [r] } = await db.query('SELECT mechanical_weight FROM bob.sentiment_config WHERE org_id = $1', [TENANT_A])
      assert.equal(r.mechanical_weight, null)
    })
  })
})

// ── D55 · test 23 ───────────────────────────────────────────────────────────
// A period switched off by itself (stale bench, different model version, the
// drone or the provider not answering) reads as classifier_down and never as
// abstained, and the §5 identity still closes. The reference feeder writes it
// from fictitious labels: every customer turn of the period carries
// orga.outcome = classifier_down (producer spec §4.4). The feeder commits (F-22),
// so the window is cleared afterwards in every projection, and a leftover fails.
describe('D55 · an auto-off period (test 23)', () => {
  const SRC = 'tenant-a.whatsapp'
  const WIN_FROM = '2026-11-25T10:00:00Z'
  const WIN_TO = '2026-11-25T10:20:00Z'
  const turn = (t, id) => ({ event_time: t, 'bzzz.tenant': 'tenant-a', source_key: SRC,
    correlation_id: 'c-off', event_name: 'turn', attributes: { side: 'customer', turn_id: id } })
  const label = (t, id, attributes) => ({ event_time: t, 'bzzz.tenant': 'tenant-a', source_key: SRC,
    correlation_id: 'c-off', event_name: 'orga_label', attributes: { turn_id: id, ...attributes } })
  // 10:00 bucket: mixed, two turns lost to the auto-off and one labelled.
  // 10:05: working, one labelled and one genuinely abstained, so abstained is
  // not trivially zero everywhere. 10:10: off by itself for the whole bucket.
  const down = (t, id) => [turn(t, id), label(t.replace(/:30Z$/, ':40Z'), id, { 'orga.outcome': 'classifier_down' })]
  const events = [
    ...down('2026-11-25T10:00:30Z', 'o1'), ...down('2026-11-25T10:01:30Z', 'o2'),
    turn('2026-11-25T10:02:30Z', 'o3'), label('2026-11-25T10:02:40Z', 'o3', { 'orga.state': 's1' }),
    turn('2026-11-25T10:05:30Z', 'o4'), label('2026-11-25T10:05:40Z', 'o4', { 'orga.state': 's2' }),
    turn('2026-11-25T10:06:30Z', 'o5'), label('2026-11-25T10:06:40Z', 'o5', { 'orga.outcome': 'abstained' }),
    ...down('2026-11-25T10:10:30Z', 'o6'), ...down('2026-11-25T10:11:30Z', 'o7'), ...down('2026-11-25T10:12:30Z', 'o8'),
  ]
  let feeder
  // Every bucketed projection the feeder can write to, found, not listed: the
  // partitioned proj_* tables of `bob` with an org_id and a bucket_start.
  const projections = async () => (await db.query(`
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'bob' AND c.relkind = 'p' AND c.relname LIKE 'proj\\_%'
       AND (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = c.oid AND NOT a.attisdropped
              AND a.attname IN ('org_id', 'bucket_start')) = 2
     ORDER BY 1`)).rows.map((r) => r.name)
  const leftovers = async () => {
    const out = {}
    for (const t of await projections()) {
      const { rows: [r] } = await db.query(
        `SELECT count(*)::int AS n FROM bob.${t} WHERE org_id = $1 AND bucket_start >= $2 AND bucket_start < $3`,
        [TENANT_A, WIN_FROM, WIN_TO])
      if (r.n) out[t] = r.n
    }
    return out
  }
  const wipe = async () => {
    for (const t of await projections()) {
      await db.query(`DELETE FROM bob.${t} WHERE org_id = $1 AND bucket_start >= $2 AND bucket_start < $3`,
        [TENANT_A, WIN_FROM, WIN_TO])
    }
  }

  before(async () => {
    assert.deepEqual(await leftovers(), {}, 'the window is not clean before the run')
    await db.query('GRANT bob_feeder TO current_user')
    feeder = await connectAs('bob_feeder')
    await runFeeder(feeder, new MemoryTruthStore({ events, watermark: '2026-11-25T12:00:00Z' }),
      { from: WIN_FROM, to: WIN_TO, orgIds: [TENANT_A] })
  })
  after(async () => {
    try {
      await wipe()
      // The guard: a row left in any projection fails the run.
      assert.deepEqual(await leftovers(), {}, 'the feeder run left rows behind')
    } finally {
      await feeder?.end()
      await db.query('REVOKE bob_feeder FROM current_user')
    }
  })

  const orgaRows = async () => (await panel([WHATSAPP], { from: WIN_FROM, to: WIN_TO }))
    .filter((r) => r.source === 'orga')

  test('23 · an auto-off period is classifier_down, never abstained, and labelled + failures = customer_turns', async () => {
    await inTx(async () => {
      const rows = await orgaRows()
      const mixed = rows.find((r) => r.bucket_start === at(0))
      assert.equal(mixed.state, 'observed')
      assert.equal(mixed.classifier_down, 2)
      assert.equal(mixed.abstained, 0, 'an off period is never read as abstained')
      assert.equal(mixed.labelled, 1)
      assert.equal(mixed.label_missing, 0)
      assert.equal(mixed.customer_turns, 3)
      assert.ok(!mixed.reasons.includes('accounting_gap'), JSON.stringify(mixed.reasons))

      const on = rows.find((r) => r.bucket_start === at(1))
      assert.equal(on.abstained, 1, 'a real abstention is still abstained')
      assert.equal(on.classifier_down, 0)

      for (const r of rows.filter((x) => x.state === 'observed')) {
        assert.equal(r.labelled + r.abstained + r.classifier_down + r.label_missing, r.customer_turns,
          `${r.bucket_start}: the §5 identity`)
      }
      // Whatever the cell reads, the three counts of a fully off bucket are
      // right and nothing is counted as abstained.
      const off = rows.find((r) => r.bucket_start === at(2))
      assert.equal(off.classifier_down, 3)
      assert.equal(off.abstained, 0)
      assert.equal(off.customer_turns, 3)
    })
  })

  // Open, F-96: producer spec §4.4 says a period off by itself is `observed`.
  // The reference feeder writes no proj_sentiment row for a bucket with no
  // labelled turn, so bob_cell_state returns not_observed / no_liveness. Which
  // side moves is Henry's call. A todo: visible, and it does not turn CI red.
  test('23b · a bucket off by itself for every turn reads observed (producer spec §4.4)', { todo: 'F-96, awaiting Henry' }, async () => {
    await inTx(async () => {
      const off = (await orgaRows()).find((r) => r.bucket_start === at(2))
      assert.equal(off.state, 'observed')
      assert.equal(off.labelled, 0)
      assert.equal(off.labelled + off.abstained + off.classifier_down + off.label_missing, off.customer_turns)
    })
  })
})
// ── D55 · tests 22 and 23, and the switch's guards ────────────────────────
// D55, signed by Henry on Relevo task 14: the `sentimiento` switch is turned on only
// with the customer's written acceptance, and the signature turns nothing on.
// So the switch is off unless a row of bob.sentiment_switch says on, with the
// reference of that acceptance. Off, the channel's ORGA cell and its three
// label failures are not_configured, reason sentiment_switch_off, and carry no
// figure (test 22). The auto-off when the bench is stale is not the switch: it
// is an operations failure, counted as classifier_down on a cell that stays
// observed, which a Slice 5 threshold sees the same day (test 23, D55-b).
// The fixtures turn the switch on for every channel that declares
// orga_conversation, so tests 1 to 21 read what they read before.
const LABEL_METRICS = ['abstained', 'classifier_down', 'label_missing']
const ACCEPTANCE = 'aceptacion-demo-0001'

// An organization's admin, as the access-token hook writes the claim
// (two_orgs.sql: A Admin and B Admin).
const ADMIN = { [TENANT_A]: 'aaaaaaaa-1111-4000-8000-000000000001', [TENANT_B]: 'bbbbbbbb-1111-4000-8000-000000000002' }
const claim = (org, appRole = 'admin', sub = ADMIN[org]) => db.query(
  `SELECT set_config('request.jwt.claims', $1, true)`,
  [JSON.stringify({ org_id: org, sub, role: 'authenticated', ...(appRole ? { app_role: appRole } : {}) })])

// Written by the table's owner under an admin's claim, so the trigger stamps who.
const switchTo = async (channel, on, { org = TENANT_A, ref = on ? ACCEPTANCE : null } = {}) => {
  await claim(org)
  await db.query(`
    INSERT INTO bob.sentiment_switch (org_id, channel_id, switched_on, acceptance_ref)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (org_id, channel_id) DO UPDATE
       SET switched_on = EXCLUDED.switched_on, acceptance_ref = EXCLUDED.acceptance_ref`,
  [org, channel, on, ref])
}

// A statement as `role` under a claim, in a savepoint: the rows, or the error.
async function as(role, claims, sql, params = []) {
  await db.query('SAVEPOINT as_role')
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
  await db.query(`SET LOCAL ROLE ${role}`)
  try {
    const r = await db.query(sql, params)
    await db.query('RESET ROLE')
    await db.query('RELEASE SAVEPOINT as_role')
    return { rows: r.rows, rowCount: r.rowCount, error: null }
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT as_role')
    return { rows: null, rowCount: null, error: e }
  }
}
const adminOf = (org) => ({ org_id: org, sub: ADMIN[org], role: 'authenticated', app_role: 'admin' })
const viewerOf = (org) => ({ org_id: org, sub: ADMIN[org], role: 'authenticated', app_role: 'viewer' })

const labelCells = async (channels, org = TENANT_A) => (await read(`
  SELECT * FROM bob.bob_cell_state($1, $2::uuid[], $3, $4)
   WHERE metric = ANY ($5) ORDER BY channel_id, metric, actor_type, bucket_start`,
[org, channels, FROM, TO, LABEL_METRICS], org)).map((r) => ({
  ...r, bucket_start: new Date(r.bucket_start).toISOString(), value: num(r.value),
}))

describe('D55 · the sentimiento switch', () => {
  test('22 · switch off: ORGA and its label failures are not_configured, sentiment_switch_off, and a figure is never shown', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      await orgaClean(WHATSAPP, 0)
      await sent(CHAT, 'meca', 0, { s1: 2 })
      await switchTo(CHAT, false)                       // a row that says off
      await db.query('DELETE FROM bob.sentiment_switch WHERE channel_id = $1', [WHATSAPP])  // no row: off
      const rows = await panel([CHAT, WHATSAPP])
      for (const ch of [CHAT, WHATSAPP]) {
        const orga = rows.filter((r) => r.channel_id === ch && r.source === 'orga')
        assert.equal(orga.length, 12, ch)
        for (const r of orga) {
          assert.equal(r.state, 'not_configured', `${ch} ${r.bucket_start}`)
          assert.deepEqual(r.reasons, ['sentiment_switch_off'], `${ch} ${r.bucket_start}`)
          for (const c of COUNTS) assert.equal(r[c], null, `${c} shown with the switch off: ${ch} ${r.bucket_start}`)
        }
      }
      // the three failures of the customer turn, the cells a threshold reads
      const cells = await labelCells([CHAT, WHATSAPP])
      const user = cells.filter((c) => c.actor_type === 'user')
      assert.equal(user.length, 2 * 3 * 12)
      for (const c of user) {
        assert.deepEqual([c.state, c.reasons, c.value], ['not_configured', ['sentiment_switch_off'], null],
          `${c.channel_id} ${c.metric} ${c.bucket_start}`)
      }
      for (const c of cells.filter((x) => x.actor_type !== 'user')) assert.equal(c.state, 'not_applicable')
      // MECA is not the switch's
      assert.equal(pick(rows, CHAT, 'meca', 0).state, 'observed')
      assert.equal(pick(rows, CHAT, 'meca', 0).labelled, 2)
      // a channel that declares no orga_conversation keeps its own reason, alone
      for (const r of (await panel([VOICE])).filter((x) => x.source === 'orga')) {
        assert.deepEqual(r.reasons, ['capability_not_declared:orga_conversation'])
      }
    })
  })

  test('22b · on, with the acceptance, the same rows read observed again; nothing in proj_sentiment moved', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      const sum = async () => (await db.query(`
        SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS m FROM bob.proj_sentiment t`)).rows[0].m
      const before = await sum()
      await switchTo(CHAT, false)
      assert.equal(pick(await panel([CHAT]), CHAT, 'orga', 0).labelled, null)
      await switchTo(CHAT, true)
      const r = pick(await panel([CHAT]), CHAT, 'orga', 0)
      assert.equal(r.state, 'observed')
      assert.equal(r.labelled, 8)
      assert.ok(!r.reasons.includes('sentiment_switch_off'))
      assert.equal(await sum(), before)
    })
  })

  test('22c · on only with an acceptance reference of 8 characters or more, and a person behind the write', async () => {
    await inTx(async () => {
      await claim(TENANT_A)
      for (const ref of [null, '', '   ', 'abc', '1234567', '   1234567   ']) {
        const e = await refusal(`INSERT INTO bob.sentiment_switch (org_id, channel_id, switched_on, acceptance_ref)
          VALUES ($1, $2, true, $3)
          ON CONFLICT (org_id, channel_id) DO UPDATE SET switched_on = true, acceptance_ref = EXCLUDED.acceptance_ref`,
        [TENANT_A, CHAT, ref])
        assert.ok(e, `switched on with acceptance_ref ${JSON.stringify(ref)}`)
      }
      // a claim with no sub: nobody to record, so it does not switch on
      await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ org_id: TENANT_A, app_role: 'admin' })])
      const nobody = await refusal(`UPDATE bob.sentiment_switch SET switched_on = true, acceptance_ref = $2
        WHERE channel_id = $1`, [CHAT, ACCEPTANCE])
      assert.ok(nobody, 'switched on with no sub in the claim')
      // off needs nothing, and a new row is off by default
      await db.query('DELETE FROM bob.sentiment_switch WHERE channel_id = $1', [CHAT])
      await db.query('INSERT INTO bob.sentiment_switch (org_id, channel_id) VALUES ($1, $2)', [TENANT_A, CHAT])
      const { rows: [r] } = await db.query('SELECT switched_on FROM bob.sentiment_switch WHERE channel_id = $1', [CHAT])
      assert.equal(r.switched_on, false)
    })
  })

  test('22d · M2: only an admin of the organization writes the switch, and the row records who and when', async () => {
    await inTx(async () => {
      await switchTo(CHAT, false)
      const set = `UPDATE bob.sentiment_switch SET switched_on = true, acceptance_ref = $2, changed_by = $3,
                     changed_at = '2000-01-01' WHERE channel_id = $1`
      for (const [who, claims] of [['viewer', viewerOf(TENANT_A)],
        ['no app_role', { org_id: TENANT_A, sub: ADMIN[TENANT_A], role: 'authenticated' }]]) {
        const u = await as('bob_app', claims, set, [CHAT, ACCEPTANCE, ADMIN[TENANT_B]])
        assert.ok(u.error || u.rowCount === 0, `${who} switched it on`)
        const i = await as('bob_app', claims, `INSERT INTO bob.sentiment_switch (org_id, channel_id, switched_on, acceptance_ref)
          VALUES ($1, $2, false, NULL)`, [TENANT_A, VOICE])          // VOICE has no switch row: no conflict to hide behind
        assert.ok(i.error, `${who} inserted a switch row`)
        const d = await as('bob_app', claims, 'DELETE FROM bob.sentiment_switch WHERE channel_id = $1', [WHATSAPP])
        assert.ok(d.error || d.rowCount === 0, `${who} deleted a switch row`)
      }
      const { rows: [{ t0 }] } = await db.query('SELECT now() AS t0')
      const ok = await as('bob_app', adminOf(TENANT_A), set, [CHAT, ACCEPTANCE, ADMIN[TENANT_B]])
      assert.equal(ok.error, null, ok.error?.message)
      assert.equal(ok.rowCount, 1)
      const { rows: [r] } = await db.query(
        'SELECT switched_on, changed_by, changed_at FROM bob.sentiment_switch WHERE channel_id = $1', [CHAT])
      assert.equal(r.switched_on, true)
      assert.equal(r.changed_by, ADMIN[TENANT_A], 'who is the claim\'s sub, not what the statement wrote')
      assert.ok(r.changed_at >= t0, 'when is now, not what the statement wrote')
      // an admin of A writes nothing of B's
      const b = await as('bob_app', adminOf(TENANT_A), `INSERT INTO bob.sentiment_switch (org_id, channel_id, switched_on, acceptance_ref)
        VALUES ($1, $2, true, $3)`, [TENANT_B, B_CHAT, ACCEPTANCE])
      assert.ok(b.error, 'an admin of A wrote B\'s switch')
      const trunc = await appRefusal('TRUNCATE bob.sentiment_switch')
      assert.ok(trunc && /permission denied/.test(trunc.message), 'TRUNCATE: ' + trunc?.message)
    })
  })

  test('22f · Low 5: a channel of another organization, or none, is refused alike, so ids cannot be probed', async () => {
    await inTx(async () => {
      const ins = (claims, channel) => as('bob_app', claims, `INSERT INTO bob.sentiment_switch
        (org_id, channel_id, switched_on, acceptance_ref) VALUES ($1, $2, false, NULL)`, [TENANT_A, channel])
      const foreign = await ins(adminOf(TENANT_A), B_CHAT)
      const missing = await ins(adminOf(TENANT_A), 'aaaaaaaa-9999-4000-8000-0000000000ff')
      assert.ok(foreign.error && missing.error)
      assert.deepEqual([foreign.error.code, foreign.error.message], [missing.error.code, missing.error.message])
      // even the owner, who is not under RLS, cannot pair an organization with another's channel
      await claim(TENANT_A)
      const owner = await refusal(`INSERT INTO bob.sentiment_switch (org_id, channel_id, switched_on, acceptance_ref)
        VALUES ($1, $2, true, $3)`, [TENANT_A, B_CHAT, ACCEPTANCE])
      assert.ok(owner, 'a row paired tenant A with tenant B\'s channel')
      assert.equal(owner.code, foreign.error.code)
      const moved = await refusal('UPDATE bob.sentiment_switch SET channel_id = $2 WHERE channel_id = $1', [CHAT, B_CHAT])
      assert.ok(moved, 'an update moved a switch onto another organization\'s channel')
    })
  })

  test('22g · Low 6: authenticated reads on/off and when, never the acceptance reference or who; the cells still read the switch', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      const col = async (role, c) => (await db.query(
        `SELECT has_column_privilege($1, 'bob.sentiment_switch', $2, 'SELECT') AS ok`, [role, c])).rows[0].ok
      for (const c of ['org_id', 'channel_id', 'switched_on', 'changed_at']) assert.equal(await col('authenticated', c), true, c)
      for (const c of ['acceptance_ref', 'changed_by']) {
        assert.equal(await col('authenticated', c), false, c)
        assert.equal(await col('bob_app', c), true, c)
      }
      const { rows: [t] } = await db.query(
        `SELECT has_table_privilege('authenticated', 'bob.sentiment_switch', 'SELECT') AS whole`)
      assert.equal(t.whole, false)
      for (const claims of [viewerOf(TENANT_A), adminOf(TENANT_A)]) {
        const ref = await as('authenticated', claims, 'SELECT acceptance_ref FROM bob.sentiment_switch')
        assert.equal(ref.error?.code, '42501', `${claims.app_role} read acceptance_ref`)
        const onoff = await as('authenticated', claims, 'SELECT org_id, switched_on FROM bob.sentiment_switch')
        assert.equal(onoff.error, null, onoff.error?.message)
        assert.ok(onoff.rows.length > 0 && onoff.rows.every((r) => r.org_id === TENANT_A))
        const p = await as('authenticated', claims, `SELECT state, labelled FROM bob.bob_sentiment_panel($1, $2::uuid[], $3, $4)
          WHERE source = 'orga' AND bucket_start = $3`, [TENANT_A, [CHAT], FROM, TO])
        assert.equal(p.error, null, p.error?.message)
        assert.deepEqual([p.rows[0].state, Number(p.rows[0].labelled)], ['observed', 8], claims.app_role)
      }
      // the grants, as a whole: nobody else, nothing to PUBLIC
      for (const [role, want] of [['bob_app', 'SELECT,INSERT,UPDATE,DELETE'], ['authenticated', ''],
        ['bob_feeder', ''], ['bob_ai_ro', ''], ['anon', ''], ['service_role', ''], ['public', '']]) {
        const { rows } = await db.query(`
          SELECT string_agg(p, ',' ORDER BY o) AS held
            FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) WITH ORDINALITY u(p, o)
           WHERE CASE WHEN $1 = 'public'
                      THEN EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                                    WHERE c.oid = 'bob.sentiment_switch'::regclass AND a.grantee = 0
                                      AND a.privilege_type = u.p)
                      ELSE has_table_privilege($1, 'bob.sentiment_switch', u.p) END`, [role])
        assert.equal(rows[0].held ?? '', want, role)
      }
      const { rows: pub } = await db.query(`
        SELECT a.attname FROM pg_attribute a, aclexplode(a.attacl) x
         WHERE a.attrelid = 'bob.sentiment_switch'::regclass AND a.attacl IS NOT NULL
           AND x.grantee IN (0, (SELECT oid FROM pg_roles WHERE rolname = 'anon'))`)
      assert.deepEqual(pub, [], 'a column of the switch is granted to PUBLIC or anon')
    })
  })

  test('22e · sentiment_switch_off is written in one place: bob_cell_state, found in the catalog', async () => {
    const { rows } = await db.query(`
      SELECT n.nspname || '.' || p.proname AS fn
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         AND p.prokind IN ('f', 'p')
         AND pg_get_functiondef(p.oid) LIKE '%sentiment\\_switch\\_off%'
       ORDER BY 1`)
    assert.deepEqual(rows.map((r) => r.fn), ['bob.bob_cell_state'])
  })

  test('23 · an auto-off period reads as classifier_down, never as abstained, the identity holds, and a threshold on classifier_down sees it the same day', async () => {
    await inTx(async () => {
      await switchTo(CHAT, true)
      await orgaClean(CHAT, 0)                                  // before: 8 labelled, 1 abstained, 1 missing
      await sent(CHAT, 'orga', 1, { s1: 3, s3: 1 })               // the bench goes stale inside the bucket
      await fail(CHAT, 1, { abstained: 0, classifier_down: 6, label_missing: 0, turns: 10 })
      await sent(CHAT, 'orga', 2, { s0: 0 })                      // off the whole bucket: the observed zero
      await fail(CHAT, 2, { abstained: 0, classifier_down: 7, label_missing: 0, turns: 7 })
      const rows = await panel([CHAT])
      for (const [i, down] of [[1, 6], [2, 7]]) {
        const r = pick(rows, CHAT, 'orga', i)
        assert.equal(r.state, 'observed', `bucket ${i}`)
        assert.ok(!r.reasons.includes('sentiment_switch_off'), `bucket ${i}: the auto-off read as the switch`)
        assert.ok(!r.reasons.includes('accounting_gap'), `bucket ${i}: ${JSON.stringify(r.reasons)}`)
        assert.equal(r.classifier_down, down, `bucket ${i}`)
        assert.equal(r.abstained, 0, `bucket ${i}: the auto-off was added to abstained`)
        assert.equal(r.labelled + r.abstained + r.classifier_down + r.label_missing, r.customer_turns, `bucket ${i}`)
      }
      const down = (await labelCells([CHAT])).find((c) => c.metric === 'classifier_down'
        && c.actor_type === 'user' && c.bucket_start === at(2))
      assert.deepEqual([down.state, down.value], ['observed', 7])

      // Loud: a Slice 5 threshold on classifier_down breaches in the buckets of
      // the auto-off. The switch turned off by hand is not a failure and does not.
      await db.query(`INSERT INTO bob.threshold_configs (org_id, metric_id, upper_bound, scope_kind, scope_ref)
        VALUES ($1, 'classifier_down', 1, 'entity', $2)`, [TENANT_A, CHAT])
      const status = async () => (await read(`
        SELECT bucket_start, status, reasons FROM bob.bob_threshold_status($1, $2::uuid[], $3, $4)
         WHERE metric = 'classifier_down' AND actor_type = 'user' ORDER BY bucket_start`,
      [TENANT_A, [CHAT], FROM, TO])).map((r) => ({ ...r, bucket_start: new Date(r.bucket_start).toISOString() }))
      const on = await status()
      assert.deepEqual(on.filter((r) => r.status === 'breach').map((r) => r.bucket_start), [at(1), at(2)])
      await switchTo(CHAT, false)
      const off = await status()
      assert.deepEqual(off.filter((r) => r.status === 'breach'), [])
      assert.ok(off.every((r) => r.reasons.includes('sentiment_switch_off')), JSON.stringify(off.slice(0, 2)))
    })
  })
})

// ── F-62 · no MECA state from RUM signals, and never a zero ────────────────
// F-62, version A, «propuesto, aceptado por Henry (29 nov)»: until Federico
// gives the rule from proj_rum_signals to a state, no function of the database
// or of the feeder derives a MECA state. MECA reads not_observed where meca_rum
// is declared and the bucket is sealed, pending where no lag is declared, and
// not_configured where meca_rum is not declared: never a 0. The blend has no
// figure (blend_source_absent:meca) and is not renormalised. The code already
// behaves so (F-60, §7); these pin it, across the panel, the cells, the
// rollup, the actor cells, the thresholds and BObee's view. The feeder has no
// RUM path to cover: F-62b says so and pins the absence.
describe('F-62 · MECA derives no state from RUM', () => {
  test('F-62a · RUM rows alone give MECA no figure and no 0, in the panel, the cells, the blend and the rollup', async () => {
    await inTx(async () => {
      await orgaClean(CHAT, 0)
      for (const ch of [CHAT, WEBSITE, WHATSAPP]) {
        for (let i = 0; i < 3; i++) await rum(ch, i)
      }
      await weight(0.5)
      const rows = await panel([CHAT, WEBSITE, WHATSAPP])
      const want = {
        [CHAT]: ['not_observed', ['no_liveness']],
        [WEBSITE]: ['pending', ['lag_not_declared']],
        [WHATSAPP]: ['not_configured', ['capability_not_declared:meca_rum']],
      }
      for (const ch of [CHAT, WEBSITE, WHATSAPP]) {
        for (let i = 0; i < 3; i++) {
          const m = pick(rows, ch, 'meca', i)
          assert.deepEqual([m.state, m.reasons], want[ch], `${ch} bucket ${i}`)
          for (const c of [...COUNTS, ...SHARES]) assert.equal(m[c], null, `${c} on MECA from RUM: ${ch} bucket ${i}`)
        }
      }
      const b = pick(rows, CHAT, 'blended', 0)
      assert.notEqual(b.state, 'observed')
      assert.ok(b.reasons.includes('blend_source_absent:meca'), JSON.stringify(b.reasons))
      for (const c of SHARES) assert.equal(b[c], null, `${c}: the blend was renormalised onto ORGA`)
      for (const c of (await cells([CHAT, WEBSITE, WHATSAPP])).filter((x) => x.metric === 'meca')) {
        assert.equal(c.value, null, `${c.channel_id} ${c.bucket_start}`)
        assert.notEqual(c.state, 'observed', `${c.channel_id} ${c.bucket_start}`)
      }
      const r = Object.fromEntries((await rollup([CHAT, WEBSITE, WHATSAPP])).map((x) => [x.source, x]))
      assert.notEqual(r.meca.state, 'observed')
      for (const c of [...STATES.map((s) => `${s}_count`), 'labelled']) assert.equal(r.meca[c], null, c)
      if (r.blended) for (const c of SHARES) assert.equal(r.blended[c], null, c)

      // The actor cells (Slice 7): MECA is channel grain, so no actor cell
      // carries it, and none carries a figure from RUM.
      const actor = await read(`SELECT * FROM bob.bob_actor_cell_state($1, $2::uuid[], $3, $4)
        WHERE metric = 'meca'`, [TENANT_A, [CHAT, WEBSITE, WHATSAPP], FROM, TO])
      assert.deepEqual(actor.filter((c) => c.state === 'observed' || c.value !== null), [])

      // The threshold status (Slice 5): a threshold on MECA is never evaluated
      // on RUM alone, and never reads a 0.
      for (const ch of [CHAT, WEBSITE, WHATSAPP]) {
        await db.query(`INSERT INTO bob.threshold_configs (org_id, metric_id, lower_bound, scope_kind, scope_ref)
          VALUES ($1, 'meca', 1, 'entity', $2)`, [TENANT_A, ch])
      }
      const st = await read(`SELECT channel_id, status, value FROM bob.bob_threshold_status($1, $2::uuid[], $3, $4)
        WHERE metric = 'meca'`, [TENANT_A, [CHAT, WEBSITE, WHATSAPP], FROM, TO])
      assert.equal(st.length, 3 * 12)
      assert.deepEqual(st.filter((x) => x.status !== 'not_evaluated' || x.value !== null), [])
    })
  })

  test('F-62a · BObee\'s view: RUM rows of today give MECA no figure and no 0', async () => {
    await inTx(async () => {
      const { rows: [{ b }] } = await db.query(
        `SELECT date_bin('5 minutes', now() - interval '10 minutes', TIMESTAMPTZ '1970-01-01 00:00:00+00') AS b`)
      await db.query(`SELECT bob.proj_ensure_partition('bob.proj_rum_signals'::regclass, date_trunc('month', $1::timestamptz)::date)`, [b])
      // the current day, as BObee reads it; a bucket before midnight is not in it
      const { rows: [{ today }] } = await db.query(`SELECT $1::timestamptz >= date_trunc('day', now(), 'UTC') AS today`, [b])
      for (const ch of [CHAT, WEBSITE, WHATSAPP]) {
        await db.query(`
          INSERT INTO bob.proj_rum_signals (org_id, channel_id, signal, bucket_start,
            signal_count, session_count, sealed, source_watermark, feeder_version)
          VALUES ($1, $2, 'rage_click', $3, 2, 5, true, now(), 'slice4-test')`, [TENANT_A, ch, b])
      }
      await db.query('GRANT bob_ai_ro TO current_user')
      // Since BOb-39 the v_ai_* views read the tenant from bob.ai_org(), which
      // wants this transaction's seal in the claim (bobee-inference §6.1).
      const { rows: [{ seal }] } = await db.query('SELECT bob.ai_tx_seal() AS seal')
      const r = await as('bob_ai_ro', { org_id: TENANT_A, bob_tx: seal }, `SELECT channel_id, bucket_start, state, value
        FROM bob.v_ai_cell_state WHERE metric = 'meca' AND channel_id = ANY ($1::uuid[])`, [[CHAT, WEBSITE, WHATSAPP]])
      assert.equal(r.error, null, r.error?.message)
      assert.ok(r.rows.length > 0, 'BObee\'s view returned no MECA cell')
      if (today) assert.ok(r.rows.some((x) => new Date(x.bucket_start).getTime() === new Date(b).getTime()))
      assert.deepEqual(r.rows.filter((x) => x.state === 'observed' || x.value !== null), [])
    })
  })

  // There is no RUM input path in the reference feeder today, and this test
  // does not pretend to cover one. kindOf maps no event to a RUM signal or a
  // MECA label, rowsOf has no proj_rum_signals writer, and every proj_sentiment
  // row it builds is source 'orga' by construction (reference-feeder.mjs).
  // What this pins is that absence: the day a RUM or MECA path is added to the
  // feeder, this test goes red and F-62 has to be read again. Review of #84, M4.
  test('F-62b · the reference feeder has no RUM or MECA input path: such events map to nothing and write nothing', async () => {
    const load = (f) => JSON.parse(readFileSync(resolve(import.meta.dirname, '../supabase/tests/fixtures', f), 'utf8'))
    const a = load('feeder_events.json')
    const b = load('slice3_events.json')
    // Events a RUM source or a MECA labeller could send, on the website, which
    // declares meca_rum.
    const rumLike = [
      { event_name: 'rum_signal', attributes: { signal: 'rage_click', session_id: 'r1' } },
      { event_name: 'rum_signal', attributes: { signal: 'clean_session', session_id: 'r2' } },
      { event_name: 'rum', attributes: { signal: 'dead_click' } },
      { event_name: 'meca_label', attributes: { turn_id: 'r3', 'meca.state': 's0' } },
    ].map((e, i) => ({ event_time: `2026-11-18T14:0${i}:00Z`, 'bzzz.tenant': 'tenant-a',
      source_key: 'tenant-a.web', correlation_id: `rum-${i}`, ...e }))
    for (const e of rumLike) assert.equal(kindOf(e), 'other', `${e.event_name} has a path into the feeder`)
    const maps = await readMaps(db)
    const window = { from: '2026-11-01T00:00:00Z', to: '2026-12-01T00:00:00Z' }
    const base = project([...a.events, ...b.events], maps, a.watermark, window)
    const out = project([...a.events, ...b.events, ...rumLike], maps, a.watermark, window)
    assert.ok(out.tenants.some((t) => t.proj_sentiment.length > 0), 'the feeder wrote no sentiment at all')
    for (const t of out.tenants) {
      assert.deepEqual(t.proj_sentiment.filter((r) => r.source !== 'orga'), [], 'a non-ORGA sentiment row')
      assert.ok(!('proj_rum_signals' in t), 'the feeder builds RUM signal rows')
    }
    // The RUM-like events change no row at all: they are not even traffic.
    assert.deepEqual(JSON.stringify(out.tenants), JSON.stringify(base.tenants))
  })
})
