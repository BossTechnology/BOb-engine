// BOb-50 · M5 · Sesiones in a period: conversations attended and closed
// (option B, Henry, 16 Dec). Spec: docs/sesiones.md; finding F-110.
//
// bob_sessions(org, channels[], from, to) is bob_cell_row_total's row for
// `resolved`: every close counted once, for the actor type that closed it,
// summed over actor types, channels and buckets. `escalations` is not added:
// an ASA that hands off and the human who closes would make one conversation
// two. Read as bob_app under the tenant's claim, as bob-web reads it.
//
// The world is the two-tenant fixture, the roster, the feeder's world and the
// Slice 3 world. Rows are written inside a transaction that rolls back.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  connect, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, TENANT_A, TENANT_B,
} from './helpers/db.mjs'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // resolution, escalation; human and asa present; lag 0
const VOICE = 'aaaaaaaa-2222-4000-8000-00000000000a'     // resolution; human and asa present
const T0 = Date.parse('2026-11-25T10:00:00Z')
const B = 300_000
const at = (i) => new Date(T0 + i * B).toISOString()
const FN = `'bob.bob_sessions(uuid, uuid[], timestamptz, timestamptz)'::regprocedure::oid`

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await db.query(`SELECT bob.proj_ensure_partition('bob.proj_metric_counts'::regclass, '2026-11-01')`)
  // postgres is not a superuser in the Supabase image: it borrows bob_app to
  // read as the screen does, and gives it back after.
  await db.query('GRANT bob_app TO current_user')
})
after(async () => {
  await db?.query('REVOKE bob_app FROM current_user')
  await db?.end()
})

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// Sealed proj_metric_counts rows: [bucket index, channel, actor_type, metric, n].
// session_count is every close of the bucket on the channel, as the feeder
// writes it.
async function counts(rows) {
  const closes = new Map()
  for (const [i, ch, , m, n] of rows) {
    if (m === 'resolved' || m === 'escalations') closes.set(`${i}|${ch}`, (closes.get(`${i}|${ch}`) ?? 0) + n)
  }
  for (const [i, ch, actor, metric, n] of rows) {
    await db.query(`
      INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
        bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, 'bob-50-m5-test')`,
    [TENANT_A, ch, actor, metric, at(i), n, closes.get(`${i}|${ch}`) ?? 0, at(i + 1)])
  }
}

// As bob_app with the tenant's claim, inside the caller's transaction. Under a
// savepoint, so a refusal leaves the transaction usable and the role restored.
async function sessions(org, channels, from, to, claim = org) {
  await db.query('SAVEPOINT as_app')
  try {
    await db.query('SELECT set_config($1, $2, true)',
      ['request.jwt.claims', JSON.stringify({ org_id: claim })])
    await db.query('SET LOCAL ROLE bob_app')
    const { rows } = await db.query('SELECT * FROM bob.bob_sessions($1, $2::uuid[], $3, $4)',
      [org, channels, from, to])
    await db.query('RESET ROLE')
    await db.query('RELEASE SAVEPOINT as_app')
    return rows.map((r) => ({ ...r, value: r.value === null ? null : Number(r.value) }))
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT as_app')
    throw e
  }
}

describe('M5 · Sesiones = conversations attended and closed in the period', () => {
  test('every close counts once, whoever closed it: human and ASA are summed', async () => {
    await inTx(async () => {
      await counts([
        [0, WHATSAPP, 'human', 'resolved', 3],
        [0, WHATSAPP, 'asa', 'resolved', 5],
        [1, WHATSAPP, 'asa', 'resolved', 2],
      ])
      const [s] = await sessions(TENANT_A, [WHATSAPP], at(0), at(2))
      assert.equal(s.org_id, TENANT_A)
      assert.deepEqual([s.state, s.value, s.provisional], ['observed', 10, false], JSON.stringify(s))
    })
  })

  test('an escalation is not a second session: the ASA hands off, the human closes, one conversation', async () => {
    await inTx(async () => {
      await counts([
        [0, WHATSAPP, 'asa', 'escalations', 4],
        [0, WHATSAPP, 'human', 'resolved', 4],
        [0, WHATSAPP, 'asa', 'resolved', 1],
      ])
      const [s] = await sessions(TENANT_A, [WHATSAPP], at(0), at(1))
      assert.equal(s.value, 5)
    })
  })

  test('the period is [from, to): a close outside it does not count', async () => {
    await inTx(async () => {
      await counts([
        [0, WHATSAPP, 'human', 'resolved', 1],
        [1, WHATSAPP, 'human', 'resolved', 2],
        [2, WHATSAPP, 'human', 'resolved', 4],
      ])
      assert.equal((await sessions(TENANT_A, [WHATSAPP], at(1), at(2)))[0].value, 2)
      assert.equal((await sessions(TENANT_A, [WHATSAPP], at(0), at(3)))[0].value, 7)
    })
  })

  test('channels are summed, and coverage says n of m', async () => {
    await inTx(async () => {
      await counts([
        [0, WHATSAPP, 'human', 'resolved', 3],
        [0, VOICE, 'human', 'resolved', 6],
      ])
      const [s] = await sessions(TENANT_A, [WHATSAPP, VOICE], at(0), at(1))
      assert.equal(s.value, 9)
      assert.deepEqual([s.coverage.n, s.coverage.m], [2, 2])
    })
  })

  test('the queue is not a session: a queue abandonment adds nothing', async () => {
    await inTx(async () => {
      await counts([
        [0, WHATSAPP, 'human', 'resolved', 2],
        [0, WHATSAPP, 'user', 'abandoned_in_queue', 7],
      ])
      assert.equal((await sessions(TENANT_A, [WHATSAPP], at(0), at(1)))[0].value, 2)
    })
  })

  test('it is the row total of resolved, nothing restated', async () => {
    await inTx(async () => {
      await counts([
        [0, WHATSAPP, 'human', 'resolved', 3],
        [1, WHATSAPP, 'asa', 'resolved', 1],
        [0, VOICE, 'asa', 'resolved', 2],
      ])
      for (const chans of [[WHATSAPP], [WHATSAPP, VOICE], [VOICE]]) {
        const got = await sessions(TENANT_A, chans, at(0), at(3))
        await db.query('SELECT set_config($1, $2, true)',
          ['request.jwt.claims', JSON.stringify({ org_id: TENANT_A })])
        await db.query('SET LOCAL ROLE bob_app')
        const { rows: want } = await db.query(`
          SELECT org_id, state, reasons, value, provisional, coverage
            FROM bob.bob_cell_row_total($1, $2::uuid[], $3, $4) WHERE metric = 'resolved'`,
        [TENANT_A, chans, at(0), at(3)])
        await db.query('RESET ROLE')
        assert.equal(want.length, 1)
        assert.deepEqual(got, want.map((r) => ({ ...r, value: r.value === null ? null : Number(r.value) })))
      }
    })
  })

  test('absent is not zero: with no close and no liveness there is no value', async () => {
    await inTx(async () => {
      // A row elsewhere moves the watermark, so the frame is sealed.
      await counts([[5, VOICE, 'human', 'resolved', 1]])
      const [s] = await sessions(TENANT_A, [WHATSAPP], at(0), at(2))
      assert.notEqual(s.state, 'observed', JSON.stringify(s))
      assert.equal(s.value, null)
      assert.ok(s.reasons.length > 0, 'an absent figure says why')
    })
  })

  test('R7 · an empty selection: not_applicable, no_channels_selected, one row', async () => {
    await inTx(async () => {
      const rows = await sessions(TENANT_A, [], at(0), at(1))
      assert.equal(rows.length, 1, JSON.stringify(rows))
      assert.equal(rows[0].state, 'not_applicable')
      assert.ok(rows[0].reasons.includes('no_channels_selected'), JSON.stringify(rows[0]))
    })
  })

  test('another tenant\'s organization is refused (22023), and its channels give nothing', async () => {
    await inTx(async () => {
      await counts([[0, WHATSAPP, 'human', 'resolved', 3]])
      await assert.rejects(sessions(TENANT_A, [WHATSAPP], at(0), at(1), TENANT_B), { code: '22023' })
      const rows = await sessions(TENANT_B, [WHATSAPP], at(0), at(1))
      assert.ok(rows.every((r) => r.value === null || r.value === 0), JSON.stringify(rows))
    })
  })
})

describe('M5 · bob_sessions as a panel function', () => {
  test('invoker, BEGIN ATOMIC, and it reads bob_cell_row_total (pg_depend)', async () => {
    const { rows: [f] } = await db.query(`
      SELECT prosqlbody IS NOT NULL AS atomic, prosecdef AS definer, provolatile AS vol
        FROM pg_proc WHERE oid = ${FN}`)
    assert.deepEqual(f, { atomic: true, definer: false, vol: 's' })
    const { rows: [d] } = await db.query(`
      SELECT EXISTS (SELECT 1 FROM pg_depend
                      WHERE classid = 'pg_proc'::regclass AND objid = ${FN}
                        AND refclassid = 'pg_proc'::regclass
                        AND refobjid = 'bob.bob_cell_row_total(uuid, uuid[], timestamptz, timestamptz)'::regprocedure)
             AS reads`)
    assert.equal(d.reads, true)
  })

  test('bob_app and authenticated execute it; PUBLIC, anon, bob_feeder and bob_ai_ro do not', async () => {
    const { rows } = await db.query(`
      SELECT r, has_function_privilege(r, ${FN}, 'EXECUTE') AS can
        FROM unnest(ARRAY['bob_app', 'authenticated', 'anon', 'bob_feeder', 'bob_ai_ro']) r`)
    assert.deepEqual(Object.fromEntries(rows.map((x) => [x.r, x.can])),
      { bob_app: true, authenticated: true, anon: false, bob_feeder: false, bob_ai_ro: false })
    const { rows: [{ pub }] } = await db.query(`
      SELECT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      WHERE p.oid = ${FN} AND a.grantee = 0) AS pub`)
    assert.equal(pub, false)
  })
})
