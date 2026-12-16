// F-102 · bob_cell_rollup in one pass returns what the F-76 definition did.
//
// 20261216100000 rewrote bob_cell_rollup so the reasons, n / m and
// coverage.excluded come from one unnest of the cells and plain joins instead
// of a correlated subquery per group (6.5 s on a customer box for a 3-day
// frame; bob-web reads it under 5 s). The contract did not change, so the
// rewrite must return the same rows, the same reasons in the same order and
// the same excluded list as the definition it replaced.
//
// The F-76 definition is read from its own migration file, created under
// another name inside a transaction that rolls back, and both are read as
// bob_app under each tenant's claim, the way bob-web reads them, over the
// Slice 3 world. Rows are compared with EXCEPT ALL in both directions:
// text[] and jsonb compare by order, so a reason or an excluded channel out
// of place is a difference.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  connect, connectAs, loadFixture, loadRoster, loadFeederWorld, loadSlice3World,
  REPO_ROOT, TENANT_A, TENANT_B,
} from './helpers/db.mjs'
import { MemoryTruthStore } from '../feeder/memory-truth-store.mjs'
import { runFeeder } from '../feeder/reference-feeder.mjs'

const read = (f) => JSON.parse(readFileSync(resolve(REPO_ROOT, f), 'utf8'))
const SLICE2 = read('supabase/tests/fixtures/feeder_events.json')
const SLICE3 = read('supabase/tests/fixtures/slice3_events.json')
const EVENTS = [...SLICE2.events, ...SLICE3.events]
const RUN = { from: '2026-11-18T00:00:00Z', to: '2026-11-18T15:00:00Z' }

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'
const VOICE = 'aaaaaaaa-2222-4000-8000-00000000000a'
const WEBSITE = 'aaaaaaaa-2222-4000-8000-00000000000b'
const CHAT = 'aaaaaaaa-2222-4000-8000-00000000000d'
const APP = 'aaaaaaaa-2222-4000-8000-00000000000e'
const VOICE_B = 'bbbbbbbb-2222-4000-8000-000000000002'
const CHAT_B = 'bbbbbbbb-2222-4000-8000-00000000000c'

const FRAMES = {
  day: { from: '2026-11-18T00:00:00Z', to: '2026-11-18T15:00:00Z' },
  afternoon: { from: '2026-11-18T14:00:00Z', to: '2026-11-18T15:00:00Z' },
  empty: { from: '2026-10-01T00:00:00Z', to: '2026-10-02T00:00:00Z' },
}
const SELECTIONS = {
  [TENANT_A]: {
    all: [WHATSAPP, VOICE, WEBSITE, CHAT, APP],
    two: [WHATSAPP, VOICE],
    one: [CHAT],
    none: [],
    foreign: [VOICE_B],
  },
  [TENANT_B]: {
    all: [VOICE_B, CHAT_B],
    one: [CHAT_B],
    none: [],
  },
}

const F76 = 'supabase/migrations/20261211200000_cell_rollup_reason_order.sql'
const SIG = '(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)'

let db, feeder

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadFeederWorld(db)
  await loadSlice3World(db)
  await db.query('GRANT bob_feeder, bob_app TO current_user')
  feeder = await connectAs('bob_feeder')
  const truth = new MemoryTruthStore({ events: EVENTS, watermark: SLICE3.watermark })
  await runFeeder(feeder, truth, { ...RUN, orgIds: [TENANT_A, TENANT_B] })
})
after(async () => {
  await feeder?.end()
  await db?.query('REVOKE bob_feeder, bob_app FROM current_user')
  await db?.end()
})

// The F-76 body, verbatim, under another name.
function f76Definition() {
  const sql = readFileSync(resolve(REPO_ROOT, F76), 'utf8')
  const head = 'CREATE OR REPLACE FUNCTION bob.bob_cell_rollup('
  assert.equal(sql.split(head).length, 2, `${F76} defines bob_cell_rollup once`)
  return sql.replace(head, 'CREATE FUNCTION bob.bob_cell_rollup_f76(')
}

async function compare(orgId, channels, frame) {
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
    [JSON.stringify({ org_id: orgId })])
  await db.query('SET LOCAL ROLE bob_app')
  try {
    const args = [orgId, channels, frame.from, frame.to]
    const { rows: [r] } = await db.query(`
      WITH n AS (SELECT * FROM bob.bob_cell_rollup($1, $2::uuid[], $3, $4)),
           o AS (SELECT * FROM bob.bob_cell_rollup_f76($1, $2::uuid[], $3, $4))
      SELECT (SELECT count(*) FROM n)::int AS rows_new,
             (SELECT count(*) FROM o)::int AS rows_old,
             (SELECT count(*) FROM (SELECT * FROM n EXCEPT ALL SELECT * FROM o) d)::int AS only_new,
             (SELECT count(*) FROM (SELECT * FROM o EXCEPT ALL SELECT * FROM n) d)::int AS only_old,
             (SELECT count(*) FROM n WHERE cardinality(reasons) > 1)::int AS multi_reason,
             (SELECT count(*) FROM n WHERE jsonb_array_length(coverage->'excluded') > 1)::int AS multi_excluded,
             (SELECT count(*) FROM n WHERE state = 'observed')::int AS observed`, args)
    return r
  } finally {
    await db.query('RESET ROLE')
  }
}

test('F-102 · the one-pass rollup returns the F-76 rollup, row for row, reasons in order', async () => {
  await db.query('BEGIN')
  try {
    await db.query(f76Definition())
    await db.query(`GRANT EXECUTE ON FUNCTION bob.bob_cell_rollup_f76${SIG} TO bob_app`)
    let seen = { rows: 0, multi_reason: 0, multi_excluded: 0, observed: 0 }
    for (const [orgId, selections] of Object.entries(SELECTIONS)) {
      for (const [sel, channels] of Object.entries(selections)) {
        for (const [name, frame] of Object.entries(FRAMES)) {
          await db.query('SAVEPOINT probe')
          const r = await compare(orgId, channels, frame)
          await db.query('ROLLBACK TO SAVEPOINT probe')
          const where = `${orgId} ${sel} ${name}`
          assert.equal(r.rows_new, r.rows_old, `row count, ${where}`)
          assert.equal(r.only_new, 0, `rows only the new rollup returns, ${where}`)
          assert.equal(r.only_old, 0, `rows only the F-76 rollup returns, ${where}`)
          seen = {
            rows: seen.rows + r.rows_new,
            multi_reason: seen.multi_reason + r.multi_reason,
            multi_excluded: seen.multi_excluded + r.multi_excluded,
            observed: seen.observed + r.observed,
          }
        }
      }
    }
    // Not vacuous: the world has rows, observed cells, reason lists whose
    // order is at stake, and more than one excluded channel to order.
    assert.ok(seen.rows > 0, 'the comparison saw rows')
    assert.ok(seen.observed > 0, 'the comparison saw observed cells')
    assert.ok(seen.multi_reason > 0, 'the comparison saw a rollup with more than one reason')
    assert.ok(seen.multi_excluded > 0, 'the comparison saw more than one excluded channel')
  } finally {
    await db.query('ROLLBACK')
  }
})

test('F-102 · the rewrite kept the signature, SECURITY INVOKER, search_path and who executes it', async () => {
  const { rows: [f] } = await db.query(`
    SELECT p.prosecdef, p.provolatile, p.proconfig, p.prosqlbody IS NOT NULL AS atomic,
           pg_get_function_result(p.oid) AS result,
           has_function_privilege('bob_app', p.oid, 'EXECUTE') AS app,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
           has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
           has_function_privilege('bob_feeder', p.oid, 'EXECUTE') AS feeder
      FROM pg_proc p WHERE p.oid = 'bob.bob_cell_rollup${SIG}'::regprocedure`)
  assert.equal(f.prosecdef, false)
  assert.equal(f.provolatile, 's')
  assert.deepEqual(f.proconfig, ['search_path=bob, public'])
  assert.equal(f.atomic, true)
  assert.equal(f.result, 'TABLE(org_id uuid, metric text, actor_type text, state text, '
    + 'reasons text[], value numeric, provisional boolean, coverage jsonb)')
  assert.deepEqual([f.app, f.authenticated, f.anon, f.feeder], [true, true, false, false])
})
