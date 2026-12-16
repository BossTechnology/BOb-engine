// F-109 · bob_cell_rollup without the frame's cells returns what F-102 did.
//
// 20261216140000 stopped building the frame's cells inside the rollup: the
// bucket-independent states are one fold per triple, the observed cells come
// from the rows the feeder wrote, and a triple with no row in the frame is
// not_observed from the first bucket and pending from the first unsealed one.
// The contract did not change, so it must return the same rows, the same
// reasons in the same order and the same excluded list as the F-102
// definition, which folds the live bob_cell_state.
//
// The F-102 definition is read from its own migration file and created under
// another name inside a transaction that rolls back. Because it reads
// bob_cell_state as it stands, this comparison is also the guard for later
// changes: a change to the cell that the rollup does not follow shows here.
//
// Two worlds, both as bob_app under each tenant's claim:
//   - the Slice 3 world, as the F-102 test reads it;
//   - the same world plus, inside the transaction, rows built to reach every
//     branch the rewrite has: zero rows, unsealed rows, a channel with no lag
//     declared, and gaps in the rows that frames fall inside of, sealed or
//     across the seal.
// Frames: aligned and not, one with no bucket at all, one wholly sealed, one
// that runs past the watermark, two inside the gaps. Rows are compared with EXCEPT ALL both ways;
// text[] and jsonb compare by order. The test also requires that the cells
// of the compared frames reached every state and reason the rewrite derives.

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
  sealed: { from: '2026-11-18T02:00:00Z', to: '2026-11-18T12:00:00Z' },
  unaligned: { from: '2026-11-18T09:02:30Z', to: '2026-11-18T14:57:30Z' },
  past_watermark: { from: '2026-11-17T20:00:00Z', to: '2026-11-19T02:00:00Z' },
  inside_gap: { from: '2026-11-18T08:30:00Z', to: '2026-11-18T11:30:00Z' },
  across_seal: { from: '2026-11-18T14:40:00Z', to: '2026-11-18T15:00:00Z' },
  no_bucket: { from: '2026-11-18T10:01:00Z', to: '2026-11-18T10:04:00Z' },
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

const F102 = 'supabase/migrations/20261216100000_cell_rollup_single_pass.sql'
const SIG = '(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)'

// What the cells of the compared frames must have reached, as (state, reason
// list): every branch the rewrite derives on its own.
const BRANCHES = [
  ['not_applicable', '{}'],
  ['observed', '{actor_not_present}'],
  ['observed', '{}'],
  ['observed', '{none_observed}'],
  ['observed', '{not_sealed}'],
  ['observed', '{lag_not_declared}'],
  ['observed', '{none_observed,not_sealed}'],
  ['pending', '{not_sealed}'],
  ['pending', '{lag_not_declared}'],
  ['not_observed', '{no_liveness}'],
]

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

// The F-102 body, verbatim, under another name.
function f102Definition() {
  const sql = readFileSync(resolve(REPO_ROOT, F102), 'utf8')
  const head = 'CREATE OR REPLACE FUNCTION bob.bob_cell_rollup('
  assert.equal(sql.split(head).length, 2, `${F102} defines bob_cell_rollup once`)
  return sql.replace(head, 'CREATE FUNCTION bob.bob_cell_rollup_f102(')
}

// Rows that reach the rewrite's branches, on tenant A, inside the caller's
// transaction. Every bucket of 2026-11-18 from 00:00 to 16:00 for two live
// triples gets a row or not by a fixed pattern: a gap at the start, short and
// long gaps in the middle, one across the seal at 14:50, none after 15:30;
// one in seven rows is a zero and one in five is not sealed. The chat channel
// loses its lag, so its rows and gaps carry lag_not_declared. The rows keep
// the fixture's watermark, so the seal does not move.
async function addBranchRows() {
  await db.query(`UPDATE bob.channels SET lag_seconds = NULL WHERE id = $1`, [CHAT])
  await db.query(`
    INSERT INTO bob.proj_metric_counts
           (org_id, channel_id, actor_type, metric_id, bucket_start, event_count,
            session_count, sealed, source_watermark, feeder_version)
    SELECT $1::uuid, t.channel_id, t.actor_type, t.metric_id, b.at,
           CASE WHEN b.i % 7 = 3 THEN 0 ELSE 1 + b.i % 3 END, 1,
           b.i % 5 <> 2, $2::timestamptz, 'rollup-month-test'
      FROM (VALUES ($3::uuid, 'human', 'resolved'), ($3::uuid, 'asa', 'escalations'),
                   ($4::uuid, 'user', 'abandoned')) t(channel_id, actor_type, metric_id)
     CROSS JOIN LATERAL (
             SELECT g.i, TIMESTAMPTZ '2026-11-18T00:00:00Z' + g.i * interval '5 minutes' AS at
               FROM generate_series(0, 191) g(i)) b
     WHERE b.i >= 2                                    -- a gap at the start
       AND b.i NOT BETWEEN 30 AND 31                   -- short gaps in the middle
       AND b.i NOT BETWEEN 100 AND 140                 -- a long one
       AND b.i NOT BETWEEN 176 AND 179                 -- one across the seal
       AND b.i < 186                                   -- none at the end
       AND (b.i + length(t.metric_id)) % 11 <> 0       -- scattered single gaps
    ON CONFLICT DO NOTHING`, [TENANT_A, SLICE3.watermark, WHATSAPP, CHAT])
}

async function asApp(orgId, sql, args) {
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
    [JSON.stringify({ org_id: orgId })])
  await db.query('SET LOCAL ROLE bob_app')
  try {
    return (await db.query(sql, args)).rows
  } finally {
    await db.query('RESET ROLE')
  }
}

async function compare(orgId, channels, frame) {
  const [r] = await asApp(orgId, `
    WITH n AS (SELECT * FROM bob.bob_cell_rollup($1, $2::uuid[], $3, $4)),
         o AS (SELECT * FROM bob.bob_cell_rollup_f102($1, $2::uuid[], $3, $4))
    SELECT (SELECT count(*) FROM n)::int AS rows_new,
           (SELECT count(*) FROM o)::int AS rows_old,
           (SELECT count(*) FROM (SELECT * FROM n EXCEPT ALL SELECT * FROM o) d)::int AS only_new,
           (SELECT count(*) FROM (SELECT * FROM o EXCEPT ALL SELECT * FROM n) d)::int AS only_old`,
  [orgId, channels, frame.from, frame.to])
  const seen = await asApp(orgId, `
    SELECT DISTINCT c.state, c.reasons::text AS reasons
      FROM bob.bob_cell_state($1, $2::uuid[], $3, $4) c`,
  [orgId, channels, frame.from, frame.to])
  return { ...r, seen }
}

async function compareAll(label) {
  const seen = new Set()
  let rows = 0
  for (const [orgId, selections] of Object.entries(SELECTIONS)) {
    for (const [sel, channels] of Object.entries(selections)) {
      for (const [name, frame] of Object.entries(FRAMES)) {
        await db.query('SAVEPOINT probe')
        const r = await compare(orgId, channels, frame)
        await db.query('ROLLBACK TO SAVEPOINT probe')
        const where = `${label}, ${orgId} ${sel} ${name}`
        assert.equal(r.rows_new, r.rows_old, `row count, ${where}`)
        assert.equal(r.only_new, 0, `rows only the new rollup returns, ${where}`)
        assert.equal(r.only_old, 0, `rows only the F-102 rollup returns, ${where}`)
        rows += r.rows_new
        for (const s of r.seen) seen.add(`${s.state} ${s.reasons}`)
      }
    }
  }
  return { rows, seen }
}

test('F-109 · the rollup without cells returns the F-102 rollup, row for row, reasons in order', async () => {
  await db.query('BEGIN')
  try {
    await db.query(f102Definition())
    await db.query(`GRANT EXECUTE ON FUNCTION bob.bob_cell_rollup_f102${SIG} TO bob_app`)

    const slice3 = await compareAll('Slice 3 world')
    assert.ok(slice3.rows > 0, 'the comparison saw rows')

    await addBranchRows()
    const branches = await compareAll('branch world')
    for (const [state, reasons] of BRANCHES) {
      assert.ok(branches.seen.has(`${state} ${reasons}`) || slice3.seen.has(`${state} ${reasons}`),
        `the compared cells reached ${state} ${reasons}`)
    }
    assert.ok([...branches.seen].some((s) => s.startsWith('not_configured ')),
      'the compared cells reached not_configured')
  } finally {
    await db.query('ROLLBACK')
  }
})

test('F-109 · the rewrite kept the signature, SECURITY INVOKER, search_path and who executes it', async () => {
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

test('F-109 · bob_cell_rollup no longer reads bob_cell_state', async () => {
  const { rows: [f] } = await db.query(`
    SELECT pg_get_functiondef('bob.bob_cell_rollup${SIG}'::regprocedure) AS def`)
  assert.ok(!/bob_cell_state\s*\(/.test(f.def),
    'the rollup folds the rows and the stretches, not the frame\'s cells')
})
