// PR B · the queue snapshot. A PBX sends one snapshot per queue every five
// minutes (Febor: pbx.cola.foto): who waits, and how many agents are logged in,
// free and on a call. bob.proj_queue_snapshot keeps it per queue and per
// bucket, and bob.bob_queue_state reads the latest one of each queue.
//
// Never a total across queues: an agent in two queues would count twice, the
// FR-20 defect. The Human «Disponibles» row stays FR-20's distinct count; the
// queue is a row of its own.
//
// On release/febor-v2 the feeder is not here: it is deployed from main, as an
// image, and main's suite tests what it writes. This branch tests the table and
// its reader: the rows are written as bob_feeder, as the feeder writes them.
// Every value is invented.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  connect, connectAs, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, asTenant,
  TENANT_A, TENANT_B,
} from './helpers/db.mjs'

const WHATSAPP_A = 'aaaaaaaa-2222-4000-8000-000000000001'   // declares queue (slice3_world)
const VOICE_A = 'aaaaaaaa-2222-4000-8000-00000000000a'      // does not

let db, feeder

// [queue, observed_at, waiting, agents_available]: logged in 6, on a call 4.
const SNAPSHOTS = [
  ['servicio', '2026-11-18T14:05:10Z', 3, 2],
  ['servicio', '2026-11-18T14:10:10Z', 5, 2],
  ['ventas', '2026-11-18T14:10:10Z', 3, 1],
]

const stored = async () => (await db.query(`
  SELECT channel_id, queue_ref, bucket_start, observed_at, waiting, agents_logged_in,
         agents_available, agents_on_call
    FROM bob.proj_queue_snapshot WHERE org_id = ANY($1::uuid[])
   ORDER BY channel_id, queue_ref, bucket_start`, [[TENANT_A, TENANT_B]])).rows

async function writeAsFeeder() {
  await feeder.query('BEGIN')
  try {
    // The tenant's claim, as the feeder sets it for each tenant's transaction.
    await feeder.query('SELECT set_config($1, $2, true)',
      ['request.jwt.claims', JSON.stringify({ org_id: TENANT_A })])
    await feeder.query(`SELECT bob.proj_ensure_partition('bob.proj_queue_snapshot'::regclass, '2026-11-01'::date)`)
    for (const [queue, at, waiting, available] of SNAPSHOTS) {
      await feeder.query(`
        INSERT INTO bob.proj_queue_snapshot (org_id, channel_id, queue_ref, bucket_start, observed_at,
               waiting, agents_logged_in, agents_available, agents_on_call, sealed, source_watermark, feeder_version)
        VALUES ($1, $2, $3, to_timestamp(floor(extract(epoch FROM $4::timestamptz) / 300) * 300), $4,
               $5, 6, $6, 4, true, '2026-11-18T14:30:00Z', 'test')
        ON CONFLICT (org_id, channel_id, queue_ref, bucket_start) DO UPDATE
          SET observed_at = EXCLUDED.observed_at, waiting = EXCLUDED.waiting,
              agents_available = EXCLUDED.agents_available`,
        [TENANT_A, WHATSAPP_A, queue, at, waiting, available])
    }
    await feeder.query('COMMIT')
  } catch (e) { await feeder.query('ROLLBACK'); throw e }
}

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await db.query('GRANT bob_feeder TO current_user')
  feeder = await connectAs('bob_feeder')
  await writeAsFeeder()
})
after(async () => {
  await feeder?.end()
  await db?.query('REVOKE bob_feeder FROM current_user')
  await db?.end()
})

describe('bob_feeder writes the snapshot', () => {
  test('per queue and bucket, the partition made by proj_ensure_partition', async () => {
    const rows = await stored()
    assert.deepEqual(rows.map((r) => [r.channel_id, r.queue_ref, r.bucket_start.toISOString(),
      r.waiting, r.agents_available]), [
      [WHATSAPP_A, 'servicio', '2026-11-18T14:05:00.000Z', 3, 2],
      [WHATSAPP_A, 'servicio', '2026-11-18T14:10:00.000Z', 5, 2],
      [WHATSAPP_A, 'ventas', '2026-11-18T14:10:00.000Z', 3, 1],
    ])
  })

  test('writing the same window again gives the same rows', async () => {
    const before = await stored()
    await writeAsFeeder()
    assert.deepEqual(await stored(), before)
  })
})

describe('the table refuses what is not a snapshot', () => {
  const insert = (over) => {
    const r = {
      org_id: TENANT_A, channel_id: WHATSAPP_A, queue_ref: 'prueba',
      bucket_start: '2026-11-18T14:20:00Z', observed_at: '2026-11-18T14:21:00Z',
      waiting: 1, agents_logged_in: 1, agents_available: 1, agents_on_call: 0,
      source_watermark: '2026-11-18T14:30:00Z', feeder_version: 'test', ...over,
    }
    const cols = Object.keys(r)
    return db.query(`INSERT INTO bob.proj_queue_snapshot (${cols.join(', ')})
      VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => r[c]))
  }
  const refused = async (over) => {
    await db.query('BEGIN')
    try {
      await db.query(`SELECT bob.proj_ensure_partition('bob.proj_queue_snapshot'::regclass, '2026-11-01'::date)`)
      await db.query('SAVEPOINT s')
      try { await insert(over); return null } catch (e) { return e.code }
    } finally { await db.query('ROLLBACK') }
  }

  test('a well-formed row is accepted, NULL figures included', async () => {
    assert.equal(await refused({}), null)
    assert.equal(await refused({ agents_available: null }), null)
  })
  test('a negative figure, an empty queue, an instant outside its bucket, a bucket off the grain', async () => {
    assert.equal(await refused({ waiting: -1 }), '23514')
    assert.equal(await refused({ agents_on_call: -2 }), '23514')
    assert.equal(await refused({ queue_ref: '' }), '23514')
    assert.equal(await refused({ observed_at: '2026-11-18T14:25:00Z' }), '23514')
    assert.equal(await refused({ bucket_start: '2026-11-18T14:21:00Z' }), '23514')
  })
})

describe('bob_queue_state · the latest snapshot of each queue', () => {
  // orgId is the org of the caller's claim; pOrg, the org it asks for.
  const state = (orgId, channels, at, pOrg = orgId) => asTenant(db, orgId, async () => (await db.query(
    `SELECT channel_id, queue_ref, state, reasons, observed_at, waiting, agents_logged_in,
            agents_available, agents_on_call
       FROM bob.bob_queue_state($1, $2::uuid[], $3) ORDER BY queue_ref`,
    [pOrg, channels, at])).rows)

  test('fresh: observed, one row per queue, the latest figures, never a total', async () => {
    const rows = await state(TENANT_A, [WHATSAPP_A, VOICE_A], '2026-11-18T14:12:00Z')
    assert.deepEqual(rows.map((r) => [r.queue_ref, r.state, r.reasons, r.waiting, r.agents_available]), [
      ['servicio', 'observed', [], 5, 2],
      ['ventas', 'observed', [], 3, 1],
    ])
  })

  test('an instant before the snapshot reads the one before it', async () => {
    const rows = await state(TENANT_A, [WHATSAPP_A], '2026-11-18T14:06:00Z')
    assert.deepEqual(rows.map((r) => [r.queue_ref, r.waiting]), [['servicio', 3]])
  })

  test('older than two snapshots: not_observed, snapshot_stale, no figures', async () => {
    const rows = await state(TENANT_A, [WHATSAPP_A], '2026-11-18T14:21:00Z')
    assert.deepEqual(rows.map((r) => [r.queue_ref, r.state, r.reasons, r.waiting, r.agents_available]), [
      ['servicio', 'not_observed', ['snapshot_stale'], null, null],
      ['ventas', 'not_observed', ['snapshot_stale'], null, null],
    ])
  })

  test('only the selected channels', async () => {
    assert.deepEqual(await state(TENANT_A, [VOICE_A], '2026-11-18T14:12:00Z'), [])
  })

  // The claim is B's and p_org asks for A: the WHERE on p_org lets A's rows
  // through, so only RLS can hide them. This is the test of RLS, not the filter.
  test('only the caller tenant: B asking for A by p_org sees nothing', async () => {
    assert.equal((await state(TENANT_A, [WHATSAPP_A], '2026-11-18T14:12:00Z', TENANT_A)).length, 2)
    assert.deepEqual(await state(TENANT_B, [WHATSAPP_A], '2026-11-18T14:12:00Z', TENANT_A), [])
  })

  test('runs as its caller, executable by bob_app and authenticated, not by anon', async () => {
    const { rows: [f] } = await db.query(`
      SELECT p.prosecdef,
             has_function_privilege('bob_app', p.oid, 'EXECUTE') AS app,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'bob' AND p.proname = 'bob_queue_state'`)
    assert.deepEqual(f, { prosecdef: false, app: true, auth: true, anon: false })
  })
})
