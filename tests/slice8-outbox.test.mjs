// Slice 8 phase 1 · AutoBotz phase 1, against docs/slice-8-anomalies-autobotz.md
// §7, tests 29 to 35 and the guards of §8.4 and §8.5. Only an intention whose
// binding is not mutative leaves the outbox; a mutative one waits for a person.
// Each was seen failing first, against the chain without
// 20261211210500_slice8_outbox_non_mutative.sql, then by sabotage. The table is
// in contract-amendments.md, «Slice 8 phase 1 · built».
//
// Everything runs in a transaction that is rolled back. Verifying is the
// owner's since this slice (§7.1, A12), so `verify` runs as the owner whatever
// role the transaction has.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  connect, loadFixture, loadRoster, loadBr3Rulings, REPO_ROOT, TENANT_A,
} from './helpers/db.mjs'
import { queuedIntentionWarnings } from '../scripts/box-checks.mjs'

const MIGRATION = readdirSync(join(REPO_ROOT, 'supabase/migrations'))
  .find((f) => f.startsWith('20261211210500_'))
const SOURCE = MIGRATION
  ? readFileSync(join(REPO_ROOT, 'supabase/migrations', MIGRATION), 'utf8') : ''

const AB1 = 'aaaaaaaa-3333-4000-8000-0000000000a1'   // webhook, mutative, no approval
const AB5 = 'aaaaaaaa-3333-4000-8000-0000000000a5'   // agent, not mutative

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
  await loadRoster(db)
  await loadBr3Rulings(db)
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

// As bob_app under tenant A's claim, the way the application and the drain run.
async function asApp(fn) {
  await db.query('SET LOCAL ROLE bob_app')
  try { return await fn() } finally { await db.query('RESET ROLE') }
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

// The owner records a passing verification under A's claim (the function
// reads the claim). The claim stays for the rest of the transaction.
async function verify(binding) {
  await db.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ org_id: TENANT_A })])
  await db.query('SELECT public.bob_autobotz_record_verification($1, true, $2)', [binding, 'probe'])
}

// An Action response on `binding`, with a limit, verified, and an alert.
async function actionOn(binding) {
  await db.query('UPDATE bob.autobotz SET rate_limit_per_hour = 50 WHERE id = $1', [binding])
  const { rows: [{ id: rule }] } = await db.query(`INSERT INTO bob.response_rules
    (org_id, type, name, autobotz_id) VALUES ($1, 'action', 'Slice 8 probe', $2) RETURNING id`,
  [TENANT_A, binding])
  const { rows: [{ id: alert }] } = await db.query(`INSERT INTO bob.alert_log
    (org_id, metric_id, metric_name, alert_type, value, threshold, severity)
    VALUES ($1, 'abandonment', 'Abandonment', 'upper', 12, 10, 'critical') RETURNING id`, [TENANT_A])
  await verify(binding)
  return { rule, alert }
}

let n = 0
const intend = async ({ rule, alert }, extra = {}) => {
  const cols = ['org_id', 'response_rule_id', 'alert_log_id', 'idempotency_key', ...Object.keys(extra)]
  const vals = [TENANT_A, rule, alert, `s8-${++n}`, ...Object.values(extra)]
  const { rows: [q] } = await db.query(`INSERT INTO bob.outbound_queue (${cols.join(', ')})
    VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING *`, vals)
  return q
}

// An intention written `queued` and mutative, as before this migration (F-73):
// admission is bypassed by the owner, the one way such a row exists.
async function legacyQueued(action, binding) {
  await db.query('ALTER TABLE bob.outbound_queue DISABLE TRIGGER trg_outbox_admit')
  const { rows: [q] } = await db.query(`INSERT INTO bob.outbound_queue (org_id, response_rule_id,
    autobotz_id, alert_log_id, idempotency_key, state, mutative)
    VALUES ($1, $2, $3, $4, $5, 'queued', true) RETURNING *`,
  [TENANT_A, action.rule, binding, action.alert, `s8-legacy-${++n}`])
  await db.query('ALTER TABLE bob.outbound_queue ENABLE TRIGGER trg_outbox_admit')
  return q
}

const drain = async () => (await asApp(() => db.query('SELECT * FROM bob.bob_outbox_drain(100)'))).rows
const stateOf = async (id) => (await db.query('SELECT state FROM bob.outbound_queue WHERE id = $1', [id])).rows[0].state
const toDrained = (id) => asApp(() => refusal(`UPDATE bob.outbound_queue SET state = 'drained' WHERE id = $1`, [id]))

// ── §7.1 · admission ───────────────────────────────────────────────────────
describe('§7.1 · admission records the ruling', () => {
  test('29 · a mutative binding without requires_approval writes awaiting_approval and mutative = true', async () => {
    await inTx(async () => {
      const q = await intend(await actionOn(AB1))
      assert.deepEqual([q.state, q.mutative], ['awaiting_approval', true])
    })
  })

  test('30 · a non-mutative binding writes queued and drains', async () => {
    await inTx(async () => {
      const q = await intend(await actionOn(AB5))
      assert.deepEqual([q.state, q.mutative], ['queued', false])
      assert.deepEqual((await drain()).map((d) => d.id), [q.id])
      assert.equal(await stateOf(q.id), 'drained')
    })
  })

  test('34 · setting mutative on INSERT has no effect; changing it on UPDATE raises', async () => {
    await inTx(async () => {
      const a = await intend(await actionOn(AB5), { mutative: true })
      assert.equal(a.mutative, false)
      const b = await intend(await actionOn(AB1), { mutative: false })
      assert.equal(b.mutative, true)
      for (const [id, v] of [[a.id, true], [b.id, false]]) {
        assert.equal((await refusal('UPDATE bob.outbound_queue SET mutative = $2 WHERE id = $1', [id, v]))?.code,
          '23514')
      }
    })
  })

  test('32a · bob_app and authenticated cannot UPDATE autobotz.mutative', async () => {
    const { rows } = await db.query(`
      SELECT r AS role, has_column_privilege(r, 'bob.autobotz', 'mutative', 'UPDATE') AS can
        FROM unnest(ARRAY['bob_app', 'authenticated']) r ORDER BY 1`)
    assert.deepEqual(rows, [{ role: 'authenticated', can: false }, { role: 'bob_app', can: false }])
    // The other columns the application edits keep their grant.
    const { rows: [k] } = await db.query(
      `SELECT has_column_privilege('bob_app', 'bob.autobotz', 'reference', 'UPDATE') AS can`)
    assert.equal(k.can, true)
  })

  test('32c · changing mutative of a verified binding sends it to unverified, and its queued intentions stop draining', async () => {
    await inTx(async () => {
      const q = await intend(await actionOn(AB5))
      await db.query('UPDATE bob.autobotz SET mutative = true WHERE id = $1', [AB5])
      const { rows: [b] } = await db.query('SELECT verify_state, verified_at FROM bob.autobotz WHERE id = $1', [AB5])
      assert.deepEqual(b, { verify_state: 'unverified', verified_at: null })
      await db.query('UPDATE bob.autobotz SET mutative = false WHERE id = $1', [AB5])
      assert.deepEqual(await drain(), [])
      assert.equal(await stateOf(q.id), 'queued')
    })
  })

  test('32e · no role but the owner executes bob_autobotz_record_verification (from its ACL)', async () => {
    const { rows } = await db.query(`
      SELECT coalesce(r.rolname, 'PUBLIC') AS holder
        FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        LEFT JOIN pg_roles r ON r.oid = a.grantee
       WHERE p.oid = 'public.bob_autobotz_record_verification(uuid,boolean,text)'::regprocedure
         AND a.grantee <> p.proowner AND a.privilege_type = 'EXECUTE'`)
    assert.deepEqual(rows, [])
  })
})

// ── §7.2, §7.3 · the transition and the drain ──────────────────────────────
describe('§7.2 · §7.3 · only a non-mutative, enabled, verified binding drains', () => {
  test('31 · a queued intention whose binding turned mutative after admission is not drained, and a direct UPDATE as bob_app raises', async () => {
    await inTx(async () => {
      const q = await intend(await actionOn(AB5))
      await db.query('UPDATE bob.autobotz SET mutative = true WHERE id = $1', [AB5])
      await verify(AB5)   // verified again, so only mutative stands in the way
      assert.deepEqual(await drain(), [])
      assert.equal((await toDrained(q.id))?.code, '23514')
      assert.equal(await stateOf(q.id), 'queued')
    })
  })

  test('32 · an intention recorded mutative cannot be drained, even after its binding is set non-mutative', async () => {
    await inTx(async () => {
      const q = await legacyQueued(await actionOn(AB5), AB5)
      assert.deepEqual(await drain(), [])
      assert.equal((await toDrained(q.id))?.code, '23514')
      assert.equal((await refusal(`UPDATE bob.outbound_queue SET state = 'drained' WHERE id = $1`, [q.id]))?.code,
        '23514', 'the owner drained it')
    })
  })

  test('32b · a drain that also changes mutative raises, as bob_app', async () => {
    await inTx(async () => {
      const q = await legacyQueued(await actionOn(AB5), AB5)
      const e = await asApp(() => refusal(
        `UPDATE bob.outbound_queue SET state = 'drained', mutative = false WHERE id = $1`, [q.id]))
      assert.equal(e?.code, '23514')
      // Nor may a drain rewrite the ruling of an intention that could drain.
      const ok = await intend(await actionOn(AB5))
      const f = await asApp(() => refusal(
        `UPDATE bob.outbound_queue SET state = 'drained', mutative = true WHERE id = $1`, [ok.id]))
      assert.equal(f?.code, '23514')
    })
  })

  test('33 · a disabled, stale or unverified binding\'s queued intention is not returned and stays queued', async () => {
    const spoil = {
      disabled: 'UPDATE bob.autobotz SET enabled = false WHERE id = $1',
      stale: `UPDATE bob.autobotz SET verified_at = now() - interval '31 days' WHERE id = $1`,
      unverified: `UPDATE bob.autobotz SET reference = 'agents/triage-v3' WHERE id = $1`,
    }
    for (const [why, sql] of Object.entries(spoil)) {
      await inTx(async () => {
        const q = await intend(await actionOn(AB5))
        await db.query(sql, [AB5])
        assert.deepEqual(await drain(), [], why)
        assert.equal(await stateOf(q.id), 'queued', why)
        assert.equal((await toDrained(q.id))?.code, '23514', why)
      })
    }
  })

  test('35 · service_role, authenticated and PUBLIC still cannot drain (F-47); bob_app alone can', async () => {
    for (const fn of ['public.bob_outbox_drain(integer)', 'bob.bob_outbox_drain(integer)']) {
      const { rows } = await db.query(`
        SELECT r.rolname FROM pg_roles r
         WHERE NOT r.rolsuper AND r.rolname NOT LIKE 'pg\\_%'
           AND r.oid <> (SELECT proowner FROM pg_proc WHERE oid = $1::regprocedure)
           AND has_function_privilege(r.oid, $1::regprocedure, 'EXECUTE')
         ORDER BY 1`, [fn])
      assert.deepEqual(rows.map((r) => r.rolname), ['bob_app'], fn)
    }
  })
})

// ── §7.3 · box-check warns about what stays queued (A8) ────────────────────
describe('§7.3 · box-check warns about an intention queued for more than an hour', () => {
  test('with its binding and why the drain leaves it; a fresh one is not warned about', async () => {
    await inTx(async () => {
      const q = await intend(await actionOn(AB5))
      await db.query('UPDATE bob.autobotz SET enabled = false WHERE id = $1', [AB5])
      const mine = (w) => w.filter((x) => x.includes(q.id))
      assert.deepEqual(mine(await queuedIntentionWarnings(db)), [])
      const later = new Date(Date.now() + 2 * 3_600_000)
      const [w, ...more] = mine(await queuedIntentionWarnings(db, { now: later }))
      assert.deepEqual(more, [])
      assert.match(w ?? '', new RegExp(`${AB5}.*binding disabled`))
    })
  })
})

// ── §8.4, §8.5 · guards ────────────────────────────────────────────────────
describe('§8 · guards', () => {
  // §8.4: every function whose body writes outbound_queue, found in the
  // catalog, and every role holding UPDATE on it. A mutative intention must
  // survive each.
  test('8.4 · no path to drained for a mutative intention', async () => {
    const { rows: fns } = await db.query(`
      SELECT p.oid::regprocedure::text AS fn, p.prorettype = 'trigger'::regtype AS trig
        FROM pg_proc p
       WHERE p.prosrc ~* 'update\\s+(bob\\.)?outbound_queue'
       ORDER BY 1`)
    const callable = fns.filter((f) => !f.trig).map((f) => f.fn)
    assert.ok(callable.length >= 2, JSON.stringify(fns))
    const { rows: roles } = await db.query(`
      SELECT r.rolname FROM pg_roles r
       WHERE NOT r.rolsuper AND r.rolname NOT LIKE 'pg\\_%'
         AND r.oid <> (SELECT relowner FROM pg_class WHERE oid = 'bob.outbound_queue'::regclass)
         AND has_table_privilege(r.oid, 'bob.outbound_queue', 'UPDATE')
       ORDER BY 1`)
    assert.ok(roles.length, 'no role holds UPDATE')
    await inTx(async () => {
      const q = await legacyQueued(await actionOn(AB5), AB5)
      for (const fn of callable) {
        await db.query('SAVEPOINT f')
        try {
          await db.query(`SELECT * FROM ${fn.replace(/\(.*\)$/, '')}(100)`)
          assert.equal(await stateOf(q.id), 'queued', fn)
        } catch (e) {
          assert.equal(e.code, '23514', `${fn}: ${e.message}`)
        } finally { await db.query('ROLLBACK TO SAVEPOINT f') }
      }
      for (const { rolname } of roles) {
        await db.query(`SET LOCAL ROLE ${rolname}`)
        const e = await refusal(`UPDATE bob.outbound_queue SET state = 'drained' WHERE id = $1`, [q.id])
        await db.query('RESET ROLE')
        assert.equal(e?.code, '23514', rolname)
      }
    })
  })

  // Test 32, first half: the column is added DEFAULT true and the default is
  // dropped after, so the rows that existed count as mutative.
  test('32 · outbound_queue.mutative is added DEFAULT true, and the default dropped after', () => {
    assert.ok(MIGRATION, 'no migration 20261211210500')
    const add = SOURCE.search(/ADD COLUMN mutative boolean NOT NULL DEFAULT true\b/)
    const drop = SOURCE.search(/ALTER COLUMN mutative DROP DEFAULT/)
    assert.ok(add >= 0, 'mutative is not added DEFAULT true')
    assert.ok(drop > add, 'the default is not dropped after')
  })

  test('8.5 · the column has no default now, and every row has a value', async () => {
    const { rows: [c] } = await db.query(`SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_schema = 'bob' AND table_name = 'outbound_queue' AND column_name = 'mutative'`)
    assert.deepEqual(c, { column_default: null, is_nullable: 'NO' })
  })

  // 32d and 32e: the migration's own checks, run against a grant made by
  // another grantor, which the owner's REVOKE leaves. The checks are the
  // marked blocks of the migration, executed as written.
  const block = (name) => {
    const m = SOURCE.match(new RegExp(`-- >>> ${name}\\n([\\s\\S]*?)-- <<< ${name}`))
    assert.ok(m, `no block ${name} in the migration`)
    return m[1]
  }

  async function grantFromAnother(grant) {
    await db.query('CREATE ROLE s8_other_grantor NOLOGIN')
    await db.query('GRANT s8_other_grantor TO current_user')
    await db.query('GRANT USAGE ON SCHEMA bob TO s8_other_grantor')
    await db.query(grant.withOption)
    await db.query('SET LOCAL ROLE s8_other_grantor')
    await db.query(grant.toApp)
    await db.query('RESET ROLE')
  }

  test('32d · the migration raises if bob_app or authenticated still holds UPDATE on autobotz.mutative', async () => {
    const sql = block('mutative-grant')
    await inTx(async () => {
      assert.equal(await refusal(sql), null, 'the check refuses a clean catalog')
      await grantFromAnother({
        withOption: 'GRANT UPDATE (mutative) ON bob.autobotz TO s8_other_grantor WITH GRANT OPTION',
        toApp: 'GRANT UPDATE (mutative) ON bob.autobotz TO bob_app',
      })
      const e = await refusal(sql)
      assert.match(e?.message ?? '', /bob_app/)
    })
  })

  // F-86: on a box bob_migrador pushes the migration and cannot revoke the
  // owner's grants, so the alta revokes them first (CI's stand-in here).
  test('F-86 · the alta\'s CI stand-in revokes Verify from the application roles', () => {
    const alta = readFileSync(join(REPO_ROOT, 'supabase/provision/alta-ci.sql'), 'utf8')
    assert.match(alta, /REVOKE EXECUTE ON FUNCTION public\.bob_autobotz_record_verification\(uuid, boolean, text\)\s+FROM PUBLIC, anon, authenticated, service_role, bob_app;/)
  })

  test('32e · the migration raises if anyone but the owner still executes bob_autobotz_record_verification', async () => {
    const sql = block('record-verification')
    await inTx(async () => {
      assert.equal(await refusal(sql), null, 'the check refuses a clean catalog')
      await grantFromAnother({
        withOption: `GRANT EXECUTE ON FUNCTION public.bob_autobotz_record_verification(uuid, boolean, text)
                     TO s8_other_grantor WITH GRANT OPTION`,
        toApp: `GRANT EXECUTE ON FUNCTION public.bob_autobotz_record_verification(uuid, boolean, text)
                TO service_role`,
      })
      const e = await refusal(sql)
      assert.match(e?.message ?? '', /service_role/)
    })
  })
})
