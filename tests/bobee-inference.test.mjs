// BObee in the base · docs/bobee-inference.md §6 and §8.1 (BQ-2, F-80).
//
// The base defends itself from a tenant jump instead of trusting the service
// to set the claim: bob.ai_org() reads the plural claim only, refuses the
// session when the singular carries anything, and asks for the seal of the
// transaction in progress. Every v_ai_* view reads its tenant from it.
//
// Each test was seen failing before it was trusted; the table is in
// contract-amendments.md, "BOb-39 · T-1 · BObee en la base". The second half of
// BI-3 (after the LOGIN step of §6.3) is BOb-44's, in its section there.
//
// Everything that changes something does so inside a transaction and rolls
// back, except BI-1 b, which sets a session claim on purpose and clears it.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { connect, loadFixture, TENANT_A, TENANT_B, REPO_ROOT } from './helpers/db.mjs'
import { restoreCycleFindings } from '../scripts/box-checks.mjs'

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
})
after(async () => { await db?.end() })

// As bob_ai_ro, in one transaction that rolls back. `setup` fixes the claims
// as the role itself, the way the service does (§5).
async function asAiRo(setup, fn) {
  await db.query('BEGIN')
  try {
    await db.query('GRANT bob_ai_ro TO current_user')
    await db.query('SET LOCAL ROLE bob_ai_ro')
    if (setup) await setup()
    return await fn()
  } finally {
    await db.query('ROLLBACK')
  }
}

// The claim of §5: the singular emptied, the plural local and sealed.
async function sealedClaim(orgId) {
  await db.query(`SELECT set_config('request.jwt.claim', '', true)`)
  await db.query(`SELECT set_config('request.jwt.claims',
    json_build_object('org_id', $1::text, 'bob_tx', bob.ai_tx_seal())::text, true)`, [orgId])
}

async function orgsSeen() {
  const { rows } = await db.query(`SELECT org_id::text AS org_id, count(*)::int AS n
    FROM bob.v_ai_cell_state GROUP BY 1 ORDER BY 1`)
  return rows
}

describe('BI-1 · the tenant jump falls (the base test of ADR 0003)', () => {
  test('a. the plural claim of A and the singular of B: nothing', async () => {
    const rows = await asAiRo(async () => {
      await sealedClaim(TENANT_A)
      await db.query(`SELECT set_config('request.jwt.claim', $1, true)`,
        [JSON.stringify({ org_id: TENANT_B })])
    }, orgsSeen)
    assert.deepEqual(rows, [])
  })

  test('b. a claim of A left on the session by a transaction that ended: nothing', async () => {
    // Unsealed, and sealed by the transaction that set it. Set in autocommit,
    // so the setting outlives its statement, as it would on a pooled connection.
    const claims = [
      [`SELECT set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ org_id: TENANT_A })]],
      [`SELECT set_config('request.jwt.claims',
          json_build_object('org_id', $1::text, 'bob_tx', bob.ai_tx_seal())::text, false)`, [TENANT_A]],
    ]
    try {
      for (const [sql, params] of claims) {
        await db.query(sql, params)
        const rows = await asAiRo(null, orgsSeen)
        assert.deepEqual(rows, [], sql)
      }
    } finally {
      await db.query(`SELECT set_config('request.jwt.claims', '', false)`)
    }
  })

  test('c. a claim set right sees only its own tenant, and sees some', async () => {
    for (const [mine, other] of [[TENANT_A, TENANT_B], [TENANT_B, TENANT_A]]) {
      const rows = await asAiRo(() => sealedClaim(mine), orgsSeen)
      assert.deepEqual(rows.map((r) => r.org_id), [mine], JSON.stringify(rows))
      assert.ok(rows[0].n > 0, `${mine} sees nothing, so it proves nothing`)
      assert.ok(!rows.some((r) => r.org_id === other))
    }
  })
})

describe('BI-2 · the seal is this transaction\'s', () => {
  test('the bob_tx of another transaction, copied by hand: nothing', async () => {
    const old = await asAiRo(null, async () =>
      (await db.query('SELECT bob.ai_tx_seal() AS s')).rows[0].s)
    const rows = await asAiRo(async () => {
      const now = (await db.query('SELECT bob.ai_tx_seal() AS s')).rows[0].s
      assert.notEqual(now, old, 'two transactions share a seal')
      await db.query(`SELECT set_config('request.jwt.claim', '', true)`)
      await db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ org_id: TENANT_A, bob_tx: old })])
    }, orgsSeen)
    assert.deepEqual(rows, [])
  })

  test('a claim without bob_tx: nothing', async () => {
    const rows = await asAiRo(() => db.query(`SELECT set_config('request.jwt.claims', $1, true)`,
      [JSON.stringify({ org_id: TENANT_A })]), orgsSeen)
    assert.deepEqual(rows, [])
  })
})

describe('BI-3 (first half) · the chain leaves bob_ai_ro as it was', () => {
  // NOLOGIN after the chain. The limit is 0 where the alta made the role
  // (supabase/provision/alta-ci.sql) and the default where the CLI's reset
  // made it; neither lets it connect, and only §6.3 gives it 4.
  test('bob_ai_ro cannot log in, and holds no positive connection limit', async () => {
    const { rows: [r] } = await db.query(`SELECT rolcanlogin, rolconnlimit FROM pg_roles
      WHERE rolname = 'bob_ai_ro'`)
    assert.equal(r.rolcanlogin, false)
    assert.ok(r.rolconnlimit <= 0, `rolconnlimit ${r.rolconnlimit}`)
  })

  // The chain touches no role's login, read from every migration, not a list.
  test('no migration gives bob_ai_ro LOGIN, a password or a connection limit', async () => {
    const dir = join(REPO_ROOT, 'supabase/migrations')
    const found = []
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      const sql = readFileSync(join(dir, f), 'utf8').replace(/--[^\n]*/g, '')
      for (const m of sql.matchAll(/ALTER\s+ROLE\s+"?bob_ai_ro"?\b[^;]*;/gi)) {
        if (/\b(LOGIN|PASSWORD|CONNECTION\s+LIMIT)\b/i.test(m[0])) found.push(`${f}: ${m[0]}`)
      }
    }
    assert.deepEqual(found, [])
  })

  test('bob_ai_ro still reads no base table', async () => {
    const { rows } = await db.query(`
      SELECT format('%I.%I', n.nspname, c.relname) AS t
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p')
         AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         AND has_table_privilege('bob_ai_ro', c.oid, 'SELECT')
       ORDER BY 1`)
    assert.deepEqual(rows.map((r) => r.t), [])
  })
})

// The second half of BI-3 (BOb-44): after the LOGIN step of §6.3,
// supabase/provision/bob-ai-ro-login.sql, run as postgres after the chain. It
// runs only where a CI job has applied that step and asks for it with
// BOB_AI_RO_LOGIN_APPLIED=1; everywhere else the first half above holds, and
// this one would contradict it. Seen red with the variable set and the step
// not applied. pg_authid needs a superuser, so the job connects as one.
const LOGIN_APPLIED = process.env.BOB_AI_RO_LOGIN_APPLIED === '1'

describe('BI-3 (second half) · after the LOGIN step of §6.3', { skip: !LOGIN_APPLIED && 'the LOGIN step of §6.3 was not applied here' }, () => {
  test('bob_ai_ro logs in, with no password and a connection limit of 4', async () => {
    const { rows: [r] } = await db.query(`SELECT rolcanlogin, rolconnlimit, rolpassword IS NULL AS no_password
      FROM pg_authid WHERE rolname = 'bob_ai_ro'`)
    assert.deepEqual(r, { rolcanlogin: true, rolconnlimit: 4, no_password: true })
  })

  test('bob_ai_ro still reads no base table, and reads every v_ai_* view', async () => {
    const { rows } = await db.query(`
      SELECT format('%I.%I', n.nspname, c.relname) AS t
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p')
         AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         AND has_table_privilege('bob_ai_ro', c.oid, 'SELECT')
       ORDER BY 1`)
    assert.deepEqual(rows.map((r) => r.t), [])
    const { rows: views } = await db.query(`
      SELECT format('%I.%I', n.nspname, c.relname) AS v,
             has_table_privilege('bob_ai_ro', c.oid, 'SELECT') AS reads
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND c.relname LIKE 'v\\_ai\\_%'
       ORDER BY 1`)
    assert.ok(views.length > 0, 'no v_ai_* view found, so this proves nothing')
    assert.deepEqual(views.filter((x) => !x.reads).map((x) => x.v), [])
  })

  test('the step refuses to give LOGIN to a bob_ai_ro that reads a base table', async () => {
    const step = readFileSync(join(REPO_ROOT, 'supabase/provision/bob-ai-ro-login.sql'), 'utf8')
    await db.query('BEGIN')
    try {
      await db.query('ALTER ROLE bob_ai_ro NOLOGIN CONNECTION LIMIT 0')
      await db.query('GRANT SELECT ON bob.proj_queue_snapshot TO bob_ai_ro')
      await assert.rejects(db.query(step), /reads base tables, so it gets no LOGIN: bob\.proj_queue_snapshot/)
    } finally {
      await db.query('ROLLBACK')
    }
  })
})

// §6.4. Every v_ai_* view, in any schema, found in pg_class. The definer
// functions its rewrite rule reads, found in pg_depend. Each must have an
// atomic body (a plpgsql body records no dependency, so it could read
// anything unseen), depend on bob.ai_org(), and not on auth.jwt(); the view
// itself must not read auth.jwt() either.
async function aiTenancyFindings(client) {
  const { rows } = await client.query(`
    WITH views AS (
      SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS view
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND c.relname LIKE 'v\\_ai\\_%'
    ),
    reads AS (
      SELECT v.view, p.oid AS fn, p.prosecdef, p.prosqlbody IS NOT NULL AS atomic,
             format('%I.%I(%s)', pn.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS fn_name
        FROM views v
        JOIN pg_rewrite r ON r.ev_class = v.oid
        JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
                        AND d.refclassid = 'pg_proc'::regclass
        JOIN pg_proc p ON p.oid = d.refobjid
        JOIN pg_namespace pn ON pn.oid = p.pronamespace
    ),
    fn_reads AS (
      SELECT d.objid AS fn, d.refobjid AS reads
        FROM pg_depend d
       WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_proc'::regclass
    )
    SELECT v.view || ' reads no SECURITY DEFINER function' AS finding
      FROM views v WHERE NOT EXISTS (SELECT 1 FROM reads r WHERE r.view = v.view AND r.prosecdef)
    UNION ALL
    SELECT r.view || ' reads auth.jwt() directly'
      FROM (SELECT DISTINCT view FROM reads WHERE fn = 'auth.jwt()'::regprocedure) r
    UNION ALL
    SELECT r.view || ': ' || r.fn_name || ' has no atomic body, so its reads cannot be seen'
      FROM reads r WHERE r.prosecdef AND NOT r.atomic
    UNION ALL
    SELECT r.view || ': ' || r.fn_name || ' does not read bob.ai_org()'
      FROM reads r WHERE r.prosecdef AND r.atomic AND NOT EXISTS (
        SELECT 1 FROM fn_reads f WHERE f.fn = r.fn AND f.reads = to_regprocedure('bob.ai_org()'))
    UNION ALL
    SELECT r.view || ': ' || r.fn_name || ' reads auth.jwt()'
      FROM reads r WHERE r.prosecdef AND EXISTS (
        SELECT 1 FROM fn_reads f WHERE f.fn = r.fn AND f.reads = 'auth.jwt()'::regprocedure)
    ORDER BY 1`)
  return rows.map((r) => r.finding)
}

describe('BI-4 · every v_ai_* view reads its tenant from bob.ai_org()', () => {
  test('discovery finds v_ai_cell_state, so the guard has something to check', async () => {
    const { rows } = await db.query(`SELECT 1 FROM pg_class WHERE oid = to_regclass('bob.v_ai_cell_state')`)
    assert.equal(rows.length, 1)
  })

  test('no findings', async () => {
    assert.deepEqual(await aiTenancyFindings(db), [])
  })

  test('sabotage: a v_ai_prueba whose function reads auth.jwt() turns it red', async () => {
    await db.query('BEGIN')
    try {
      await db.query(`CREATE FUNCTION bob.ai_prueba_fn() RETURNS TABLE (org_id uuid)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = bob, pg_catalog
        BEGIN ATOMIC SELECT nullif(auth.jwt() ->> 'org_id', '')::uuid; END`)
      await db.query('CREATE VIEW bob.v_ai_prueba AS SELECT org_id FROM bob.ai_prueba_fn()')
      const found = (await aiTenancyFindings(db)).filter((f) => f.includes('v_ai_prueba'))
      assert.deepEqual(found, [
        'bob.v_ai_prueba: bob.ai_prueba_fn() does not read bob.ai_org()',
        'bob.v_ai_prueba: bob.ai_prueba_fn() reads auth.jwt()',
      ])
    } finally {
      await db.query('ROLLBACK')
    }
  })

  test('sabotage: a plpgsql body, whose reads pg_depend cannot see, turns it red', async () => {
    await db.query('BEGIN')
    try {
      await db.query(`CREATE FUNCTION bob.ai_prueba_fn() RETURNS TABLE (org_id uuid)
        LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = bob, pg_catalog
        AS $$ BEGIN RETURN QUERY SELECT nullif(auth.jwt() ->> 'org_id', '')::uuid; END $$`)
      await db.query('CREATE VIEW bob.v_ai_prueba AS SELECT org_id FROM bob.ai_prueba_fn()')
      const found = (await aiTenancyFindings(db)).filter((f) => f.includes('v_ai_prueba'))
      assert.deepEqual(found, ['bob.v_ai_prueba: bob.ai_prueba_fn() has no atomic body, so its reads cannot be seen'])
    } finally {
      await db.query('ROLLBACK')
    }
  })
})

describe('BI-5 · restoring bob alone still works, and §6.1 as written', () => {
  test('bob.ai_org() and bob.ai_tx_seal() live in bob with a BEGIN ATOMIC body', async () => {
    const { rows } = await db.query(`
      SELECT format('%I.%I()', n.nspname, p.proname) AS fn, p.prosecdef, p.provolatile,
             p.prosqlbody IS NOT NULL AS atomic, p.proconfig
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.oid IN (to_regprocedure('bob.ai_org()'), to_regprocedure('bob.ai_tx_seal()'))
       ORDER BY 1`)
    assert.deepEqual(rows, [
      { fn: 'bob.ai_org()', prosecdef: true, provolatile: 's', atomic: true, proconfig: ['search_path=bob, pg_catalog'] },
      { fn: 'bob.ai_tx_seal()', prosecdef: false, provolatile: 's', atomic: true, proconfig: ['search_path=bob, pg_catalog'] },
    ])
  })

  test('the bob-alone restore finds nothing outside bob that depends on bob', async () => {
    assert.deepEqual(await restoreCycleFindings(db), [])
  })

  // The owner is excluded by ownership, not by name (postgres, or bob_migrador).
  test('only the owner executes bob.ai_org(); bob_ai_ro executes bob.ai_tx_seal()', async () => {
    const who = async (fn) => (await db.query(`SELECT r.rolname FROM pg_roles r
      WHERE has_function_privilege(r.oid, $1::regprocedure, 'EXECUTE')
        AND NOT r.rolsuper AND r.rolname NOT LIKE 'pg\\_%'
        AND r.oid <> (SELECT proowner FROM pg_proc WHERE oid = $1::regprocedure)
      ORDER BY 1`, [fn])).rows.map((r) => r.rolname)
    assert.deepEqual(await who('bob.ai_org()'), [])
    assert.deepEqual(await who('bob.ai_tx_seal()'), ['bob_ai_ro'])
  })
})
