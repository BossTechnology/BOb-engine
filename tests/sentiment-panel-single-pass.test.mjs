// F-108 · the sentiment panel and rollup without the frame squared return what
// the previous definitions did.
//
// 20261216130000 gave bob_cell_state a five-argument form that resolves only
// the metrics asked for (the four-argument one is it with NULL), made
// bob_sentiment_panel ask for ORGA and MECA only, and built the blend in one
// GROUP BY instead of a self-join. The contract did not change, so the panel,
// the rollup and the cell must return the same rows as before.
//
// The previous definitions are read from their own migration files (the cell
// of D55-a, the panel and the rollup of Slice 4), created under other names
// inside a transaction that rolls back, and compared as bob_app under the
// tenant's claim with EXCEPT ALL in both directions. text[] compares by order.
// The world is the Slice 4 one: abstention, the classifier down, a missing
// label, an accounting gap, a provisional bucket, a bucket with no MECA, the
// switch on and off, and the weight unset, 0 and 0.3.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  connect, loadFixture, loadRoster, loadFeederWorld, loadSlice3World, loadBr3Rulings,
  REPO_ROOT, TENANT_A, USER_A,
} from './helpers/db.mjs'

const WHATSAPP = 'aaaaaaaa-2222-4000-8000-000000000001'  // lag 0, orga, no meca_rum
const VOICE = 'aaaaaaaa-2222-4000-8000-00000000000a'     // no orga, no meca_rum
const WEBSITE = 'aaaaaaaa-2222-4000-8000-00000000000b'   // lag NULL, orga and meca_rum
const CHAT = 'aaaaaaaa-2222-4000-8000-00000000000d'      // lag 60, orga and meca_rum
const ALL = [WHATSAPP, VOICE, WEBSITE, CHAT]
const T0 = Date.parse('2026-11-25T10:00:00Z')
const at = (i) => new Date(T0 + i * 300_000).toISOString()
const WATERMARK = at(40)
const SIG = '(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ)'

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

// One CREATE FUNCTION block of a migration, verbatim, renamed.
function definition(file, name, renames) {
  const sql = readFileSync(resolve(REPO_ROOT, 'supabase/migrations', file), 'utf8')
  const head = sql.match(new RegExp(`CREATE (OR REPLACE )?FUNCTION bob\\.${name}\\(`, 'g'))
  assert.equal(head?.length, 1, `${file} defines ${name} once`)
  const start = sql.indexOf(head[0])
  const end = sql.indexOf('\nEND;', start) + '\nEND;'.length
  let body = sql.slice(start, end).replace(head[0], `CREATE FUNCTION bob.${name}_prev(`)
  for (const [from, to] of renames) body = body.split(from).join(to)
  return body
}

async function sent(channel, source, i, reading, { sealed = true } = {}) {
  for (const [s, n] of Object.entries(reading)) {
    await db.query(`
      INSERT INTO bob.proj_sentiment (org_id, channel_id, source, state, bucket_start,
        reading_count, closing_count, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'f108-test')`,
    [TENANT_A, channel, source, s, at(i), n, source === 'orga' ? n : 0, sealed, WATERMARK])
  }
}

async function fail(channel, i, counts, turns) {
  for (const [metric, n] of Object.entries(counts)) {
    await db.query(`
      INSERT INTO bob.proj_metric_counts (org_id, channel_id, actor_type, metric_id,
        bucket_start, event_count, session_count, sealed, source_watermark, feeder_version)
      VALUES ($1, $2, 'user', $3, $4, $5, $6, true, $7, 'f108-test')`,
    [TENANT_A, channel, metric, at(i), n, turns, WATERMARK])
  }
}

async function world() {
  // Written by the table's owner under an admin's claim, so the trigger stamps who.
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
    [JSON.stringify({ org_id: TENANT_A, sub: USER_A, role: 'authenticated', app_role: 'admin' })])
  for (const ch of [CHAT, WEBSITE]) {
    await db.query(`INSERT INTO bob.sentiment_switch (org_id, channel_id, switched_on, acceptance_ref)
      VALUES ($1, $2, true, 'F108-TEST-ACCEPT')
      ON CONFLICT (org_id, channel_id) DO UPDATE SET switched_on = true, acceptance_ref = EXCLUDED.acceptance_ref`,
    [TENANT_A, ch])
  }
  for (const ch of [CHAT, WEBSITE]) {
    // a clean bucket: 10 turns, 8 labelled, one abstained, one label missing
    await sent(ch, 'orga', 0, { s0: 5, s2: 3 })
    await fail(ch, 0, { abstained: 1, classifier_down: 0, label_missing: 1 }, 10)
    await sent(ch, 'meca', 0, { s1: 4, s3: 2 })
    // the classifier down for most of the bucket
    await sent(ch, 'orga', 1, { s1: 3, s3: 1 })
    await fail(ch, 1, { abstained: 0, classifier_down: 6, label_missing: 0 }, 10)
    await sent(ch, 'meca', 1, { s0: 1 })
    // off the whole bucket: an observed zero
    await sent(ch, 'orga', 2, { s0: 0 })
    await fail(ch, 2, { abstained: 0, classifier_down: 7, label_missing: 0 }, 7)
    // abstention heavy, and no MECA reading: the blend says which source is absent
    await sent(ch, 'orga', 3, { s4: 2 })
    await fail(ch, 3, { abstained: 6, classifier_down: 0, label_missing: 2 }, 10)
    // an accounting gap: the counts do not close
    await sent(ch, 'orga', 4, { s2: 4 })
    await fail(ch, 4, { abstained: 1, classifier_down: 1, label_missing: 1 }, 12)
    // a label missing with no failure rows at all
    await sent(ch, 'orga', 5, { s0: 2 })
    // provisional
    await sent(ch, 'orga', 6, { s3: 2 }, { sealed: false })
    await sent(ch, 'meca', 6, { s3: 1 }, { sealed: false })
  }
  await sent(WHATSAPP, 'orga', 0, { s0: 1, s1: 1 })
  await fail(WHATSAPP, 0, { abstained: 1, classifier_down: 0, label_missing: 0 }, 3)
}

async function compare(fn, channels, from, to) {
  const args = [TENANT_A, channels, from, to]
  const { rows: [r] } = await db.query(`
    WITH n AS (SELECT * FROM bob.${fn}($1, $2::uuid[], $3, $4)),
         o AS (SELECT * FROM bob.${fn}_prev($1, $2::uuid[], $3, $4))
    SELECT (SELECT count(*) FROM n)::int AS rows_new,
           (SELECT count(*) FROM o)::int AS rows_old,
           (SELECT count(*) FROM (SELECT * FROM n EXCEPT ALL SELECT * FROM o) d)::int AS only_new,
           (SELECT count(*) FROM (SELECT * FROM o EXCEPT ALL SELECT * FROM n) d)::int AS only_old`, args)
  return r
}

test('F-108 · the panel, the rollup and the cell return what the previous definitions did', async () => {
  await db.query('BEGIN')
  try {
    await db.query(definition('20261130100100_slice4_d55_cell_state_switch.sql', 'bob_cell_state', []))
    await db.query(definition('20261128110200_slice4_sentiment_panel.sql', 'bob_sentiment_panel',
      [['bob.bob_cell_state(', 'bob.bob_cell_state_prev(']]))
    await db.query(definition('20261128110200_slice4_sentiment_panel.sql', 'bob_sentiment_rollup',
      [['bob.bob_sentiment_panel(', 'bob.bob_sentiment_panel_prev(']]))
    for (const f of ['bob_cell_state', 'bob_sentiment_panel', 'bob_sentiment_rollup']) {
      await db.query(`GRANT EXECUTE ON FUNCTION bob.${f}_prev${SIG} TO bob_app`)
    }
    await world()

    const seen = { blended: 0, gap: 0, absent: 0, down: 0, abstained: 0, missing: 0, provisional: 0 }
    for (const w of [null, 0, 0.3]) {
      if (w === null) await db.query('DELETE FROM bob.sentiment_config WHERE org_id = $1', [TENANT_A])
      else {
        await db.query(`INSERT INTO bob.sentiment_config (org_id, mechanical_weight) VALUES ($1, $2)
          ON CONFLICT (org_id) DO UPDATE SET mechanical_weight = EXCLUDED.mechanical_weight`, [TENANT_A, w])
      }
      for (const [sel, channels] of Object.entries({ all: ALL, chat: [CHAT], voice: [VOICE], none: [] })) {
        for (const [frame, [from, to]] of Object.entries({ frame: [at(0), at(12)], late: [at(5), at(9)] })) {
          await db.query('SAVEPOINT probe')
          await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ org_id: TENANT_A })])
          await db.query('SET LOCAL ROLE bob_app')
          const where = `weight ${w}, ${sel}, ${frame}`
          for (const fn of ['bob_sentiment_panel', 'bob_sentiment_rollup', 'bob_cell_state']) {
            const r = await compare(fn, channels, from, to)
            assert.equal(r.rows_new, r.rows_old, `${fn} row count, ${where}`)
            assert.equal(r.only_new, 0, `${fn} rows only the new definition returns, ${where}`)
            assert.equal(r.only_old, 0, `${fn} rows only the previous definition returns, ${where}`)
          }
          const { rows } = await db.query('SELECT * FROM bob.bob_sentiment_panel($1, $2::uuid[], $3, $4)',
            [TENANT_A, channels, from, to])
          for (const p of rows) {
            if (p.source === 'blended' && p.state === 'observed') seen.blended++
            if (p.reasons.includes('accounting_gap')) seen.gap++
            if (p.reasons.some((x) => x.startsWith('blend_source_absent:'))) seen.absent++
            if (Number(p.classifier_down) > 0) seen.down++
            if (Number(p.abstained) > 0) seen.abstained++
            if (Number(p.label_missing) > 0) seen.missing++
            if (p.provisional) seen.provisional++
          }
          await db.query('ROLLBACK TO SAVEPOINT probe')
        }
      }
    }
    // Not vacuous: every case the comparison is meant to cover was in it.
    for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `the comparison saw no ${k} row`)
  } finally {
    await db.query('ROLLBACK')
  }
})

test('F-108 · the cell of named metrics is invoker, SQL-bodied, granted as the cell, and the panel reads it', async () => {
  const { rows: [f] } = await db.query(`
    SELECT p.prosecdef, p.provolatile, p.proconfig, p.prosqlbody IS NOT NULL AS atomic,
           has_function_privilege('bob_app', p.oid, 'EXECUTE') AS app,
           has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
           has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
           has_function_privilege('bob_feeder', p.oid, 'EXECUTE') AS feeder,
           has_function_privilege('bob_ai_ro', p.oid, 'EXECUTE') AS ai
      FROM pg_proc p
     WHERE p.oid = 'bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ, TEXT[])'::regprocedure`)
  assert.deepEqual([f.prosecdef, f.provolatile, f.atomic], [false, 's', true])
  assert.deepEqual(f.proconfig, ['search_path=bob, public'])
  assert.deepEqual([f.app, f.authenticated, f.anon, f.feeder, f.ai], [true, true, false, false, false])
  // The four-argument cell and the panel both read it: one implementation.
  for (const from of [`bob.bob_cell_state${SIG}`, `bob.bob_sentiment_panel${SIG}`]) {
    const { rows: [d] } = await db.query(`
      SELECT EXISTS (SELECT 1 FROM pg_depend
                      WHERE classid = 'pg_proc'::regclass AND objid = $1::regprocedure
                        AND refobjid = 'bob.bob_cell_state(UUID, UUID[], TIMESTAMPTZ, TIMESTAMPTZ, TEXT[])'::regprocedure) AS reads`,
    [from])
    assert.equal(d.reads, true, `${from} does not read the five-argument cell`)
  }
})
