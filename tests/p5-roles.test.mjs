// P5 (D62) §6.3 · the role guards Slice 2 did not build, and the box check of
// §8, objection 3. Since ADR 0004 (9 Dec), four roles: the fourth,
// bob_evaluador, and the timer that runs bob_evaluate as it, are at the end.
//
// Each was seen failing on purpose before it was trusted; the table is in
// contract-amendments.md, "P5 · The role guards, built". The queries live in
// scripts/box-checks.mjs, so the box runs the same SQL that is tested here.
//
// Everything that changes something does so inside a transaction and rolls
// back.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import pg from 'pg'
import { execFile, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  connect, loadFixture, tenantTables, TENANCY_FLOOR, TENANT_A, DB_URL, REPO_ROOT,
} from './helpers/db.mjs'
import {
  BOB_ROLES, rolesWithPrivilegeInBob, bobRolesFindings, egressFunctions,
  egressFindings, oneOrganizationFindings, restoreCycleFindings,
  EVALUADOR, EVALUADOR_FUNCTION, evaluadorFindings,
} from '../scripts/box-checks.mjs'

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
})
after(async () => { await db?.end() })

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// Run `sql` and return the SQLSTATE it raised, or null. Inside a savepoint, so
// the caller's transaction survives the error.
async function refusal(sql) {
  await db.query('SAVEPOINT probe')
  try {
    await db.query(sql)
    await db.query('RELEASE SAVEPOINT probe')
    return null
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT probe')
    return e.code || e.message
  }
}

// ── Four roles, no more (three until ADR 0004) ─────────────────────────────
describe('P5 §6.3 · four roles, no more', () => {
  test('the roles holding anything in bob are Supabase\'s and the four, and none is privileged', async () => {
    assert.deepEqual(await bobRolesFindings(db), [])
  })

  // The guard compares a discovered set with the four. These keep it honest:
  // the discovery sees each of the four, and sees a fifth when there is one.
  test('discovery finds each of the four by itself', async () => {
    const found = (await rolesWithPrivilegeInBob(db)).map((r) => r.rolname)
    for (const role of BOB_ROLES) assert.ok(found.includes(role), `${role} not found`)
  })

  test('a fifth role, LOGIN or not, granted directly or by membership, is reported', async () => {
    await inTx(async () => {
      await db.query('CREATE ROLE p5_probe_direct NOLOGIN')
      await db.query('GRANT SELECT ON bob.channels TO p5_probe_direct')
      await db.query('CREATE ROLE p5_probe_member LOGIN NOINHERIT')
      await db.query('GRANT bob_app TO p5_probe_member')
      const findings = await bobRolesFindings(db)
      assert.ok(findings.some((f) => f.startsWith('p5_probe_direct ')), findings.join('\n'))
      assert.ok(findings.some((f) => f.startsWith('p5_probe_member (LOGIN)')), findings.join('\n'))
    })
  })

  test('the empty discovery is an error, not a green set', async () => {
    await assert.rejects(rolesWithPrivilegeInBob(db, 'p5_no_such_schema'), /no role holds anything/)
  })
})

// ── bob_ai_ro reads views only (IR-1) ──────────────────────────────────────
// Every base table and partition in every schema BOb or Supabase made, found.
async function baseTables() {
  const { rows } = await db.query(`
    SELECT format('%I.%I', n.nspname, c.relname) AS qualified, c.relname,
           (SELECT format('%I', a.attname) FROM pg_attribute a
             WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum LIMIT 1) AS first_column
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
     ORDER BY 1`)
  return rows
}

async function aiViews() {
  const { rows } = await db.query(`
    SELECT format('%I.%I', n.nspname, c.relname) AS qualified
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('v', 'm') AND c.relname LIKE 'v\\_ai\\_%'
     ORDER BY 1`)
  return rows.map((r) => r.qualified)
}

describe('P5 §6.3 · bob_ai_ro reads views only (IR-1)', () => {
  // A discovery that finds nothing passes every loop over what it found. The
  // tenancy floor must be in the set, and every org_id table with it.
  test('the base tables found include every tenant table', async () => {
    const found = new Set((await baseTables()).map((t) => t.qualified))
    const tenant = await tenantTables(db)
    for (const name of TENANCY_FLOOR) {
      assert.ok(tenant.some((t) => t.table_name === name), `${name} is not a tenant table`)
    }
    for (const t of tenant) assert.ok(found.has(t.qualified), `${t.qualified} not found`)
  })

  test('as bob_ai_ro, every base table refuses SELECT', async () => {
    const tables = await baseTables()
    await inTx(async () => {
      await db.query('GRANT bob_ai_ro TO current_user')
      await db.query('SET LOCAL ROLE bob_ai_ro')
      const readable = []
      for (const t of tables) {
        if (await refusal(`SELECT 1 FROM ${t.qualified} LIMIT 1`) === null) readable.push(t.qualified)
      }
      assert.deepEqual(readable, [], 'bob_ai_ro reads a base table')
    })
  })

  test('as bob_ai_ro, every base table refuses UPDATE', async () => {
    const tables = await baseTables()
    await inTx(async () => {
      await db.query('GRANT bob_ai_ro TO current_user')
      await db.query('SET LOCAL ROLE bob_ai_ro')
      const accepted = []
      for (const t of tables.filter((x) => x.first_column)) {
        // SET to DEFAULT and WHERE false read no column, so the UPDATE grant
        // is all that is asked for. `SET c = c` also needs SELECT on c, and
        // was refused for that even with UPDATE granted (seen blind).
        const code = await refusal(
          `UPDATE ${t.qualified} SET ${t.first_column} = DEFAULT WHERE false`)
        if (code !== '42501') accepted.push(`${t.qualified}: ${code ?? 'accepted'}`)
      }
      assert.deepEqual(accepted, [], 'bob_ai_ro is not refused an UPDATE')
    })
  })

  // The UPDATE above probes one column per table. A grant on another column,
  // or of INSERT, DELETE or TRUNCATE, is read from the catalog instead.
  test('bob_ai_ro holds no write privilege on any relation, on any column', async () => {
    const { rows } = await db.query(`
      SELECT format('%I.%I', n.nspname, c.relname) AS qualified
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         AND (has_any_column_privilege('bob_ai_ro', c.oid, 'UPDATE')
              OR has_table_privilege('bob_ai_ro', c.oid, 'INSERT, DELETE, TRUNCATE'))
       ORDER BY 1`)
    assert.deepEqual(rows.map((r) => r.qualified), [], 'bob_ai_ro can write')
  })

  // An absent set must not pass as a checked one: bob_ai_ro reads the v_ai_*
  // views (P5 §3.2) and nothing else. Slice 3 added the first,
  // bob.v_ai_cell_state (R6); the test asks for exactly the views found.
  test('bob_ai_ro reads exactly the v_ai_* views', async (t) => {
    const views = await aiViews()
    const { rows } = await db.query(`
      SELECT format('%I.%I', n.nspname, c.relname) AS qualified
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
         AND n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
         AND has_table_privilege('bob_ai_ro', c.oid, 'SELECT')
         AND has_schema_privilege('bob_ai_ro', n.oid, 'USAGE')
       ORDER BY 1`)
    t.diagnostic(`v_ai_* views: ${views.length}`)
    assert.deepEqual(rows.map((r) => r.qualified), views)
  })
})

// ── No egress from the database ────────────────────────────────────────────
describe('P5 §6.3 · no egress from the database', () => {
  test('nothing outside the approved list is installed: extensions, foreign servers, untrusted languages', async (t) => {
    const fns = await egressFunctions(db)
    t.diagnostic(`egress functions installed: ${fns.length}`)
    assert.deepEqual(await egressFindings(db), [])
  })

  // Neither extension is installed in CI, so the test above reads an empty
  // set. Installed here and rolled back: pg_net where it always goes, http in
  // a schema nobody would guess, so "wherever they are installed" is tried.
  const installed = (fn) => inTx(async () => {
    await db.query('CREATE EXTENSION pg_net')
    await db.query('CREATE SCHEMA p5_odd')
    await db.query('CREATE EXTENSION http SCHEMA p5_odd')
    return fn()
  })

  test('the guard sees both extensions\' functions, wherever they are installed', async () => {
    await installed(async () => {
      const fns = await egressFunctions(db)
      const where = [...new Set(fns.map((f) => `${f.extname}:${f.schema}`))].sort()
      assert.deepEqual(where, ['http:p5_odd', 'pg_net:net'])
    })
  })

  // F-27, closed by (c). Installing either one hands EXECUTE on every function
  // to PUBLIC, so all three can call them; pg_net also hands out its queue
  // tables. "Not granted" (P5 §3.2) does not hold once installed, only "not
  // installed", so the guard refuses the install itself, wherever it lands.
  test('installed anywhere, the guard reports each extension', async () => {
    await installed(async () => {
      const findings = await egressFindings(db)
      // pg_net's own schema is wherever CREATE EXTENSION ran (its functions go
      // to `net` regardless), so only http's is pinned.
      for (const where of ['http is installed (in p5_odd)', 'pg_net is installed (in ']) {
        assert.ok(findings.some((f) => f.startsWith(where)),
          `"${where}" went unreported: ${JSON.stringify(findings.slice(0, 3))}`)
      }
    })
  })

  // The review of PR #44: naming two extensions leaves every other way out
  // open. The guard fails closed on what is not approved, so each of these is
  // installed for real and rolled back.
  test('dblink, installed, fails the guard', async () => {
    await inTx(async () => {
      await db.query('CREATE EXTENSION dblink')
      const findings = await egressFindings(db)
      assert.ok(findings.some((f) => f.startsWith('dblink is installed')),
        `dblink went unreported: ${JSON.stringify(findings.slice(0, 3))}`)
    })
  })

  // Not named anywhere as egress. Outside the approved list is enough.
  test('an extension nobody named, outside the approved list, fails the guard', async () => {
    await inTx(async () => {
      await db.query('CREATE EXTENSION fuzzystrmatch')
      const findings = await egressFindings(db)
      assert.ok(findings.some((f) => f.startsWith('fuzzystrmatch is installed')),
        `an unapproved extension went unreported: ${JSON.stringify(findings.slice(0, 3))}`)
    })
  })

  test('a foreign server fails the guard', async () => {
    await inTx(async () => {
      await db.query('CREATE EXTENSION postgres_fdw')
      await db.query(`CREATE SERVER p5_probe_srv FOREIGN DATA WRAPPER postgres_fdw
                        OPTIONS (host 'example.invalid')`)
      const findings = await egressFindings(db)
      assert.ok(findings.some((f) => f.startsWith('foreign server p5_probe_srv')),
        `a foreign server went unreported: ${JSON.stringify(findings.slice(0, 3))}`)
    })
  })

  // Only a superuser creates a language, and `postgres` is not one on
  // Supabase, so this probe runs as the local stack's supabase_admin, in its
  // own transaction, rolled back.
  test('an untrusted language fails the guard', async () => {
    const url = new URL(process.env.SUPABASE_DB_URL ||
      'postgresql://postgres:postgres@127.0.0.1:54322/postgres')
    url.username = 'supabase_admin'
    const admin = new pg.Client({ connectionString: url.href })
    await admin.connect()
    try {
      await admin.query('BEGIN')
      await admin.query('CREATE LANGUAGE p5_probe_untrusted HANDLER plpgsql_call_handler')
      const findings = await egressFindings(admin)
      assert.ok(findings.some((f) => f.startsWith('untrusted language p5_probe_untrusted')),
        `an untrusted language went unreported: ${JSON.stringify(findings.slice(0, 3))}`)
    } finally {
      await admin.query('ROLLBACK').catch(() => {})
      await admin.end()
    }
  })
})

// ── One organization per box (objection 3) ─────────────────────────────────
// The check is the box's (scripts/box-check.mjs), not the suite's: the
// fixture holds two tenants on purpose. Here it is seen refusing that, and
// passing only where a box would.
describe('P5 objection 3 · the box check: one organization, slug = bzzz.tenant', () => {
  test('refuses the two-tenant fixture', async () => {
    const findings = await oneOrganizationFindings(db, 'tenant-a')
    assert.ok(findings.some((f) => /holds 2 rows/.test(f)), findings.join('\n'))
  })

  // loadFixture cleared the projections, the only tables whose keys to an
  // organization do not cascade, so the delete goes through.
  const alone = (fn) => inTx(async () => {
    await db.query('DELETE FROM bob.organizations WHERE id <> $1', [TENANT_A])
    return fn()
  })

  test('passes with one organization whose slug is the box tenant', async () => {
    await alone(async () => assert.deepEqual(await oneOrganizationFindings(db, 'tenant-a'), []))
  })

  test('refuses one organization whose slug is another tenant', async () => {
    await alone(async () => {
      const findings = await oneOrganizationFindings(db, 'tenant-b')
      assert.ok(findings.some((f) => /slug tenant-a, the box tenant is tenant-b/.test(f)), findings.join('\n'))
    })
  })

  test('refuses no organization, and a missing box tenant', async () => {
    await inTx(async () => {
      await db.query('DELETE FROM bob.organizations')
      const findings = await oneOrganizationFindings(db, 'tenant-a')
      assert.ok(findings.some((f) => /holds 0 rows/.test(f)), findings.join('\n'))
    })
    assert.deepEqual(await oneOrganizationFindings(db, ''), ['the box tenant (bzzz.tenant) was not given'])
  })
})

describe('P5 §4.3 · the bob-alone restore: nothing in bob depends on bob through another schema', () => {
  test('installed, no object in bob depends on something outside it that depends on bob', async () => {
    assert.deepEqual(await restoreCycleFindings(db), [])
  })

  test('the guard sees a view, and a column default, reaching bob through public', async () => {
    await inTx(async () => {
      await db.query(`CREATE FUNCTION public.p5_probe_orgs() RETURNS bigint
        LANGUAGE sql STABLE BEGIN ATOMIC SELECT count(*) FROM bob.organizations; END`)
      await db.query('CREATE VIEW bob.p5_probe_v AS SELECT public.p5_probe_orgs() AS n')
      await db.query('CREATE TABLE bob.p5_probe_t (n bigint DEFAULT public.p5_probe_orgs())')
      const found = (await restoreCycleFindings(db)).filter((f) => f.includes('p5_probe'))
      assert.equal(found.length, 2, found.join('\n'))
      assert.ok(found.some((f) => f.startsWith('view bob.p5_probe_v depends on function public.p5_probe_orgs()')))
      assert.ok(found.some((f) => f.startsWith('table bob.p5_probe_t depends on function public.p5_probe_orgs()')))
    })
  })

  test('the guard leaves a helper outside bob alone when it does not reach bob', async () => {
    await inTx(async () => {
      await db.query(`CREATE VIEW bob.p5_probe_v AS
        SELECT public.bob_source_key_unset(source_key) AS unset FROM bob.channels`)
      assert.deepEqual((await restoreCycleFindings(db)).filter((f) => f.includes('p5_probe')), [])
    })
  })
})

// ── scripts/box-check.mjs, end to end ──────────────────────────────────────
// The functions above are what box-check.mjs runs; this runs the script itself,
// as the operator does, and reads its exit code. Against a scratch database on
// the same cluster, holding the least a box has (one organization, one active
// user, a staging run, the four roles, and bob_evaluador's one function), so that every other check is green and the exit code answers for
// egress alone. The suite's database cannot serve: its two tenants make "one
// organization" fail, and exit 1 would prove nothing. The script reads only
// the database it connects to (`pg_extension` is per database).
describe('P5 §6.3 · box-check.mjs exits 1 on an egress finding', () => {
  const SCRATCH = 'bob_box_check_e2e'
  const url = new URL(DB_URL)
  url.pathname = `/${SCRATCH}`

  const boxCheck = () => new Promise((done) => {
    execFile(process.execPath, [`${REPO_ROOT}/scripts/box-check.mjs`, '--tenant', 'cliente-demo'],
      { env: { ...process.env, BOX_DB_URL: url.toString() } },
      (error, stdout) => done({ code: error ? error.code : 0, stdout }))
  })

  test('green box: exit 0; an extension outside the list: FAIL and exit 1', async () => {
    await db.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`)
    await db.query(`CREATE DATABASE ${SCRATCH}`)
    const box = new pg.Client({ connectionString: url.toString() })
    await box.connect()
    try {
      await box.query(`
        CREATE SCHEMA bob;
        CREATE TABLE bob.organizations (id uuid PRIMARY KEY, slug text NOT NULL);
        CREATE TABLE bob.users (id uuid PRIMARY KEY, org_id uuid NOT NULL, active boolean NOT NULL);
        CREATE TABLE bob.member_refs_runs (org_id uuid NOT NULL, ran_at timestamptz NOT NULL);
        INSERT INTO bob.organizations VALUES ('${TENANT_A}', 'cliente-demo');
        INSERT INTO bob.users VALUES (gen_random_uuid(), '${TENANT_A}', true);
        INSERT INTO bob.member_refs_runs VALUES ('${TENANT_A}', now());
        -- Slice 8 phase 1 (A8): the queued-intention warning reads the outbox.
        CREATE TABLE bob.autobotz (id uuid PRIMARY KEY, org_id uuid NOT NULL, label text,
          mutative boolean NOT NULL, enabled boolean NOT NULL, verify_state text, verified_at timestamptz);
        CREATE TABLE bob.outbound_queue (id uuid PRIMARY KEY, org_id uuid NOT NULL, autobotz_id uuid NOT NULL,
          state text NOT NULL, mutative boolean NOT NULL, created_at timestamptz NOT NULL);
        CREATE FUNCTION public.bob_autobotz_state(text, timestamptz, timestamptz) RETURNS text
          LANGUAGE sql AS 'SELECT $1';
        GRANT USAGE ON SCHEMA bob TO ${BOB_ROLES.join(', ')};
        CREATE FUNCTION bob.bob_evaluate(uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS '';
        REVOKE ALL ON FUNCTION bob.bob_evaluate(uuid) FROM PUBLIC;
        GRANT EXECUTE ON FUNCTION bob.bob_evaluate(uuid) TO bob_evaluador;`)

      const green = await boxCheck()
      assert.match(green.stdout, /^ok +no egress from the database$/m, green.stdout)
      assert.equal(green.code, 0, `a green box did not exit 0:\n${green.stdout}`)

      await box.query('CREATE EXTENSION fuzzystrmatch')
      const red = await boxCheck()
      assert.match(red.stdout, /^FAIL +no egress from the database$/m, red.stdout)
      assert.match(red.stdout, /fuzzystrmatch is installed/, red.stdout)
      assert.equal(red.code, 1, `an egress finding did not exit 1:\n${red.stdout}`)
    } finally {
      await box.end()
      await db.query(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`)
    }
  })
})

// ══ ADR 0004 · bob_evaluador, the fourth role ═══════════════════════════════
// Who runs bob.bob_evaluate: a systemd timer on the box, as its own role,
// bob_evaluador (Henry, 9 Dec). P5 §6.3 goes from three roles to four, and the
// fourth is bounded: USAGE on schema bob and EXECUTE on
// bob.bob_evaluate(uuid), and nothing else. Not bob_evaluate_at, which moves
// the clock; no table; no other function; no membership; no default privilege.
//
//   - the role, and the migration that grants it (20261209100000), which fails
//     closed where the role is missing and the runner cannot create it (on a
//     box, bob_migrador is NOCREATEROLE: the alta creates the role, bob.conf);
//   - the footprint guard (scripts/box-checks.mjs, evaluadorFindings), which
//     the box check runs too, seen catching each way out;
//   - scripts/caja/evaluar-bob.sh, run against this stack as each role, and the
//     two systemd units beside it.
//
// Each was seen failing on purpose before it was trusted; the table is in
// contract-amendments.md, «bob_evaluador: el cuarto rol (ADR 0004)».

const MIGRATION = readdirSync(join(REPO_ROOT, 'supabase/migrations'))
  .find((f) => /^[0-9]{14}_evaluador_role\.sql$/.test(f))
const SCRIPT = join(REPO_ROOT, 'scripts/caja/evaluar-bob.sh')
const SERVICE = join(REPO_ROOT, 'scripts/caja/bob-evaluar.service')
const TIMER = join(REPO_ROOT, 'scripts/caja/bob-evaluar.timer')

// supabase_admin, the local stack's superuser, for what postgres cannot do
// (role attributes). Always in a transaction that is rolled back.
function adminUrl() {
  const u = new URL(DB_URL); u.username = 'supabase_admin'; return u.toString()
}
async function asAdmin(fn) {
  const c = new pg.Client({ connectionString: adminUrl() })
  await c.connect()
  try {
    await c.query('BEGIN')
    return await fn(c)
  } finally {
    await c.query('ROLLBACK').catch(() => {})
    await c.end()
  }
}

// ── The role ──────────────────────────────────────────────────────────────
describe('ADR 0004 · bob_evaluador, the fourth role', () => {
  test('it is one of BOb\'s roles, and the migration that grants it is in the chain', () => {
    assert.ok(BOB_ROLES.includes(EVALUADOR), `${EVALUADOR} is not in BOB_ROLES`)
    assert.ok(MIGRATION, 'no NNNNNNNNNNNNNN_evaluador_role.sql in supabase/migrations')
  })

  test('NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION, CONNECTION LIMIT 1, a member of nothing', async () => {
    const { rows } = await db.query(`
      SELECT rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolconnlimit,
             (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of
        FROM pg_roles r WHERE rolname = $1`, [EVALUADOR])
    assert.equal(rows.length, 1, `${EVALUADOR} does not exist`)
    assert.deepEqual(rows[0], {
      rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false,
      rolreplication: false, rolconnlimit: 1, member_of: 0,
    })
  })

  test('its footprint is USAGE on bob and EXECUTE on bob.bob_evaluate(uuid), nothing else', async () => {
    assert.deepEqual(await evaluadorFindings(db), [])
  })

  test('the box check\'s roles guard is green with it, and red without it', async () => {
    assert.deepEqual(await bobRolesFindings(db), [])
    await inTx(async () => {
      await db.query(`REVOKE EXECUTE ON FUNCTION ${EVALUADOR_FUNCTION} FROM ${EVALUADOR}`)
      await db.query(`REVOKE USAGE ON SCHEMA bob FROM ${EVALUADOR}`)
      const findings = await bobRolesFindings(db)
      assert.ok(findings.some((f) => f.startsWith(`${EVALUADOR} holds nothing in bob`)), findings.join('\n'))
    })
  })

  test('as bob_evaluador: bob_evaluate runs, bob_evaluate_at and every table refuse', async () => {
    await inTx(async () => {
      await db.query(`GRANT ${EVALUADOR} TO current_user`)
      await db.query(`SET LOCAL ROLE ${EVALUADOR}`)
      await db.query('SAVEPOINT p')
      await db.query('SELECT * FROM bob.bob_evaluate($1)', [TENANT_A])
      const at = await db.query('SELECT * FROM bob.bob_evaluate_at($1, now())', [TENANT_A])
        .then(() => null, (e) => e.code)
      assert.equal(at, '42501', 'bob_evaluador can move the clock')
      await db.query('ROLLBACK TO SAVEPOINT p')
      const sel = await db.query('SELECT 1 FROM bob.organizations LIMIT 1').then(() => null, (e) => e.code)
      assert.equal(sel, '42501', 'bob_evaluador reads bob.organizations')
    })
  })
})

// ── The footprint guard, seen catching each way out ──────────────────────
// Every probe is planted and rolled back. A probe the guard misses fails here.
describe('ADR 0004 · the footprint guard sees what bob_evaluador should not hold', () => {
  const probes = [
    ['SELECT on a table of bob', 'GRANT SELECT ON bob.organizations TO bob_evaluador', /table bob\.organizations/],
    ['a column privilege', 'GRANT SELECT (id) ON bob.organizations TO bob_evaluador', /bob\.organizations/],
    ['EXECUTE on bob_evaluate_at', 'GRANT EXECUTE ON FUNCTION bob.bob_evaluate_at(uuid, timestamptz) TO bob_evaluador', /bob_evaluate_at/],
    ['CREATE on schema bob', 'GRANT CREATE ON SCHEMA bob TO bob_evaluador', /CREATE on schema bob|schema bob: .*CREATE/],
    ['EXECUTE on bob_evaluate WITH GRANT OPTION', 'GRANT EXECUTE ON FUNCTION bob.bob_evaluate(uuid) TO bob_evaluador WITH GRANT OPTION', /grant option/i],
    ['a function outside bob', 'GRANT EXECUTE ON FUNCTION public.bob_source_key_unset(text) TO bob_evaluador', /bob_source_key_unset/],
    ['a default privilege for it', 'ALTER DEFAULT PRIVILEGES IN SCHEMA bob GRANT SELECT ON TABLES TO bob_evaluador', /default privilege/i],
    ['a membership in bob_app', 'GRANT bob_app TO bob_evaluador', /can become bob_app/],
    ['a role setting', 'ALTER ROLE bob_evaluador SET search_path = bob', /setting/i],
  ]
  for (const [name, sql, want] of probes) {
    test(`${name} is reported`, async () => {
      await inTx(async () => {
        await db.query(sql)
        const findings = await evaluadorFindings(db)
        assert.ok(findings.some((f) => want.test(f)), `not seen: ${JSON.stringify(findings)}`)
      })
    })
  }

  // The database is supabase_admin's, so the grant is made as its owner.
  test('CONNECT on the database, given by name, is reported', async () => {
    await asAdmin(async (c) => {
      await c.query('GRANT CONNECT ON DATABASE postgres TO bob_evaluador')
      const findings = await evaluadorFindings(c)
      assert.ok(findings.some((f) => /database postgres/.test(f)), `not seen: ${JSON.stringify(findings)}`)
    })
  })

  test('another role gaining EXECUTE on bob_evaluate is reported', async () => {
    await inTx(async () => {
      await db.query('GRANT EXECUTE ON FUNCTION bob.bob_evaluate(uuid) TO bob_app')
      await db.query('GRANT EXECUTE ON FUNCTION bob.bob_evaluate(uuid) TO PUBLIC')
      const findings = await evaluadorFindings(db)
      for (const who of ['bob_app', 'authenticated', 'anon']) {
        assert.ok(findings.some((f) => f.startsWith(`${who} can execute bob.bob_evaluate(uuid)`)),
          `${who}: ${JSON.stringify(findings)}`)
      }
    })
  })

  test('an attribute (BYPASSRLS, REPLICATION, a wider connection limit) is reported', async () => {
    await asAdmin(async (c) => {
      await c.query('ALTER ROLE bob_evaluador BYPASSRLS REPLICATION CONNECTION LIMIT 5')
      const findings = await evaluadorFindings(c)
      for (const w of [/is BYPASSRLS/, /is REPLICATION/, /connection limit 5/]) {
        assert.ok(findings.some((f) => w.test(f)), `${w}: ${JSON.stringify(findings)}`)
      }
    })
  })

  // Seen blind once: with only the schema left, the role still "holds
  // something in bob", so the roles guard alone stayed green.
  test('bob_evaluador without its EXECUTE on bob_evaluate is reported', async () => {
    await inTx(async () => {
      await db.query(`REVOKE EXECUTE ON FUNCTION ${EVALUADOR_FUNCTION} FROM ${EVALUADOR}`)
      const findings = await evaluadorFindings(db)
      assert.ok(findings.some((f) => f === `${EVALUADOR} lacks EXECUTE on ${EVALUADOR_FUNCTION}`), JSON.stringify(findings))
    })
  })

  // The box check runs bobRolesFindings only: the bound must reach it.
  test('the roles guard the box runs carries the bound', async () => {
    await inTx(async () => {
      await db.query('GRANT SELECT ON bob.organizations TO bob_evaluador')
      const findings = await bobRolesFindings(db)
      assert.ok(findings.some((f) => /bob_evaluador holds a privilege on table bob\.organizations/.test(f)), JSON.stringify(findings))
    })
  })

  test('a missing bob_evaluador is a finding, never a green set', async () => {
    await inTx(async () => {
      await db.query(`REVOKE EXECUTE ON FUNCTION ${EVALUADOR_FUNCTION} FROM ${EVALUADOR}`)
      await db.query(`REVOKE USAGE ON SCHEMA bob FROM ${EVALUADOR}`)
      await db.query(`DROP ROLE ${EVALUADOR}`)
      const findings = await evaluadorFindings(db)
      assert.ok(findings.some((f) => /does not exist/.test(f)), JSON.stringify(findings))
    })
  })
})

// ── The migration fails closed ───────────────────────────────────────────
// On a box resto runs it as bob_migrador, which is NOCREATEROLE: if the alta
// did not create bob_evaluador, it must stop, not go on without the role.
describe('ADR 0004 · the migration', () => {
  // The file as resto sends it: BEGIN and COMMIT, on its first and last lines,
  // are resto's own (scripts/instalar-bob.sh).
  const body = () => {
    const lines = readFileSync(join(REPO_ROOT, 'supabase/migrations', MIGRATION), 'utf8').split('\n')
    const code = (l) => l.replace(/--.*/, '').trim()
    const first = lines.findIndex((l) => code(l) !== '')
    let last = lines.length - 1
    while (code(lines[last]) === '') last--
    assert.match(code(lines[first]), /^BEGIN;$/i)
    assert.match(code(lines[last]), /^COMMIT;$/i)
    return lines.slice(first + 1, last).join('\n')
  }

  test('without the role, as a NOCREATEROLE owner, it raises and grants nothing', async () => {
    await inTx(async () => {
      await db.query(`REVOKE EXECUTE ON FUNCTION ${EVALUADOR_FUNCTION} FROM ${EVALUADOR}`)
      await db.query(`REVOKE USAGE ON SCHEMA bob FROM ${EVALUADOR}`)
      await db.query(`DROP ROLE ${EVALUADOR}`)
      await db.query('CREATE ROLE ev_probe_migrador NOLOGIN NOCREATEROLE')
      await db.query('GRANT ev_probe_migrador TO current_user')
      await db.query('SET LOCAL ROLE ev_probe_migrador')
      const err = await db.query(body()).then(() => null, (e) => e)
      assert.ok(err, 'the migration went through without bob_evaluador')
      assert.match(err.message, /bob_evaluador/, err.message)
    })
    const { rows } = await db.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [EVALUADOR])
    assert.equal(rows.length, 1, 'the rollback did not bring the role back')
  })

  test('with the role present but privileged, it raises', async () => {
    await asAdmin(async (c) => {
      await c.query('ALTER ROLE bob_evaluador BYPASSRLS')
      const err = await c.query(body()).then(() => null, (e) => e)
      assert.ok(err, 'the migration granted to a BYPASSRLS bob_evaluador')
      assert.match(err.message, /bob_evaluador/, err.message)
    })
  })

  test('run again, it changes nothing', async () => {
    await inTx(async () => {
      await db.query(body())
      assert.deepEqual(await evaluadorFindings(db), [])
    })
  })

  // It is resto's, not the install chain's: the chain is frozen and signed.
  test('it is not in the install chain', () => {
    const chain = readFileSync(join(REPO_ROOT, 'supabase/provision/install-chain.sha256'), 'utf8')
    assert.ok(!chain.includes(MIGRATION), `${MIGRATION} is in install-chain.sha256`)
  })

  test('the alta\'s CI stand-in creates bob_evaluador as the decision says', () => {
    const alta = readFileSync(join(REPO_ROOT, 'supabase/provision/alta-ci.sql'), 'utf8')
    assert.match(alta, /'bob_evaluador', 1\)/)
  })
})

// ── scripts/caja/evaluar-bob.sh ──────────────────────────────────────────
describe('ADR 0004 · scripts/caja/evaluar-bob.sh', () => {
  const PW = 'bob_evaluador-local-test'
  let dir
  const url = new URL(DB_URL)

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'evaluar-bob-'))
    // Login only for this test, and taken back in after().
    await db.query(`ALTER ROLE ${EVALUADOR} LOGIN PASSWORD '${PW}'`)
  })
  after(async () => {
    await db.query(`ALTER ROLE ${EVALUADOR} NOLOGIN PASSWORD NULL`)
    rmSync(dir, { recursive: true, force: true })
  })

  // A config (BOB_ORG_ID) and a credential directory as LoadCredential leaves it.
  function setup({ org = TENANT_A, user = EVALUADOR, password = PW, confMode = 0o644, credMode = 0o600, host = url.hostname } = {}) {
    const d = mkdtempSync(join(dir, 'run-'))
    const conf = join(d, 'evaluar.env')
    writeFileSync(conf, `# the box's organization\nBOB_ORG_ID=${org}\n`)
    chmodSync(conf, confMode)
    const cred = join(d, 'cred')
    spawnSync('mkdir', ['-m', '700', cred])
    writeFileSync(join(cred, 'evaluador.env'),
      `EVALUADOR_USUARIO=${user}\nEVALUADOR_CLAVE=${password}\nEVALUADOR_HOST=${host}\nEVALUADOR_PUERTO=${url.port || 5432}\n`)
    chmodSync(join(cred, 'evaluador.env'), credMode)
    const rt = join(d, 'run'); spawnSync('mkdir', ['-m', '700', rt])
    return { conf, env: { PATH: process.env.PATH, CREDENTIALS_DIRECTORY: cred, RUNTIME_DIRECTORY: rt } }
  }
  const run = (conf, env) => spawnSync(SCRIPT, [conf], { env, encoding: 'utf8', timeout: 60_000 })
  const said = (r) => `exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`

  test('as bob_evaluador, it evaluates the configured organization and exits 0', () => {
    const { conf, env } = setup()
    const r = run(conf, env)
    assert.equal(r.status, 0, said(r))
    assert.match(r.stdout, new RegExp(`bob_evaluate ${TENANT_A}: [0-9]+ fila`), said(r))
  })

  test('an organization that does not exist: exit not 0', () => {
    const { conf, env } = setup({ org: '00000000-0000-4000-8000-000000000000' })
    const r = run(conf, env)
    assert.notEqual(r.status, 0, said(r))
  })

  for (const [name, org] of [['not a uuid', 'tenant-a'], ['a quote in it', `${TENANT_A}'; SELECT 1; --`],
    ['empty', ''], ['a uuid and more', `${TENANT_A} x`]]) {
    test(`BOB_ORG_ID ${name}: refused before connecting, exit 2`, () => {
      const { conf, env } = setup({ org })
      const r = run(conf, env)
      assert.equal(r.status, 2, said(r))
      assert.match(r.stderr, /BOB_ORG_ID/, said(r))
    })
  }

  test('as a superuser: refused, exit not 0', () => {
    const { conf, env } = setup({ user: 'supabase_admin', password: url.password || 'postgres' })
    const r = run(conf, env)
    assert.notEqual(r.status, 0, said(r))
    assert.match(r.stderr, /superusuario/, said(r))
  })

  test('as the owner of bob_evaluate: refused, exit not 0', async () => {
    const { rows: [o] } = await db.query(`SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc
      WHERE oid = '${EVALUADOR_FUNCTION}'::regprocedure`)
    assert.equal(o.owner, url.username, 'this stack\'s owner is not the suite\'s login')
    const { conf, env } = setup({ user: url.username, password: url.password })
    const r = run(conf, env)
    assert.notEqual(r.status, 0, said(r))
    assert.match(r.stderr, /dueño/, said(r))
  })

  // Inside $CREDENTIALS_DIRECTORY the group bits say nothing: with DynamicUser,
  // systemd >= 254 on kernel >= 6.3 leaves the credential root:root 0400 with a
  // read ACL for the service user, and the mode reads 0440 (review of #101,
  // finding 1). What counts there: nobody else can write it, and its owner is
  // root or the user running. The config keeps the strict rule.
  test('the config writable by others, or the credential writable by others: exit 2', () => {
    for (const opts of [{ confMode: 0o666 }, { credMode: 0o620 }, { credMode: 0o602 }]) {
      const { conf, env } = setup(opts)
      const r = run(conf, env)
      assert.equal(r.status, 2, `${JSON.stringify(opts)}\n${said(r)}`)
    }
  })

  test('no credential directory, or a password in the environment: exit 2', () => {
    const { conf, env } = setup()
    const r1 = run(conf, { PATH: env.PATH, RUNTIME_DIRECTORY: env.RUNTIME_DIRECTORY })
    assert.equal(r1.status, 2, said(r1))
    const r2 = run(conf, { ...env, PGPASSWORD: 'x' })
    assert.equal(r2.status, 2, said(r2))
    assert.match(r2.stderr, /PGPASSWORD/, said(r2))
  })

  // The environment cannot point the session elsewhere: PGOPTIONS could SET
  // ROLE, PGHOST another server. Every PG* variable is dropped.
  test('PGOPTIONS and the other PG* variables are not obeyed', () => {
    const { conf, env } = setup()
    const r = run(conf, { ...env, PGOPTIONS: '-c role=postgres', PGHOST: '192.0.2.1', PGDATABASE: 'nope' })
    assert.equal(r.status, 0, said(r))
  })

  // The organization reaches the server only as a psql variable, quoted by
  // psql (:'org'), in a heredoc the shell does not expand.
  test('the SQL binds the organization, never interpolates it', () => {
    const src = readFileSync(SCRIPT, 'utf8')
    const heredocs = [...src.matchAll(/<<-?\s*(['"]?)([A-Z_]+)\1\n([\s\S]*?)\n\2\n/g)]
    assert.equal(heredocs.length, 1, 'expected one SQL heredoc')
    const [, quote, , sql] = heredocs[0]
    assert.equal(quote, "'", 'the heredoc delimiter is not quoted: the shell expands it')
    assert.match(sql, /bob\.bob_evaluate\(:'org'::uuid\)/)
    assert.doesNotMatch(sql, /\$\{?[A-Za-z_]/)
    assert.match(src, /-v ON_ERROR_STOP=1/)
    assert.match(src, /psql[^\n]* -X /)
  })
})

// ── The units ────────────────────────────────────────────────────────────
describe('ADR 0004 · the systemd units', () => {
  const directives = (file) => {
    const out = {}
    for (const raw of readFileSync(file, 'utf8').split('\n')) {
      const l = raw.trim()
      if (!l || l.startsWith('#') || l.startsWith(';') || l.startsWith('[')) continue
      const i = l.indexOf('=')
      const k = l.slice(0, i); (out[k] ??= []).push(l.slice(i + 1))
    }
    return out
  }

  test('the service is a hardened oneshot, with the credential by LoadCredential and no secret', () => {
    const s = directives(SERVICE)
    assert.deepEqual(s.Type, ['oneshot'])
    assert.match(s.ExecStart?.[0] ?? '', /evaluar-bob\.sh/)
    for (const [k, v] of [['NoNewPrivileges', 'yes'], ['ProtectSystem', 'strict'], ['PrivateTmp', 'yes'],
      ['ProtectHome', 'yes'], ['DynamicUser', 'yes'], ['CapabilityBoundingSet', '']]) {
      assert.deepEqual(s[k], [v], k)
    }
    assert.ok((s.LoadCredential ?? []).some((v) => /^evaluador\.env:\/opt\/bob\/secrets\//.test(v)), 'LoadCredential')
    const text = readFileSync(SERVICE, 'utf8')
    assert.doesNotMatch(text, /PASSWORD|CLAVE=|PGPASSWORD|Environment=.*(clave|pass)/i)
    assert.equal(s.EnvironmentFile, undefined, 'no EnvironmentFile: the config is read by key, never sourced')
  })

  test('the timer fires every 60 s after the last run', () => {
    const t = directives(TIMER)
    assert.deepEqual(t.OnUnitActiveSec, ['60s'])
    assert.deepEqual(t.Unit, ['bob-evaluar.service'])
    assert.ok(t.WantedBy?.includes('timers.target'))
  })
})

// ── Review of #101 (independent review, NO APTO) ──────────────────────────
describe('ADR 0004 · review of #101: evaluar-bob.sh on a real box', () => {
  const PW = 'bob_evaluador-local-test'
  const url = new URL(DB_URL)
  let dir
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'evaluar-bob-r101-'))
    await db.query(`ALTER ROLE ${EVALUADOR} LOGIN PASSWORD '${PW}'`)
  })
  after(async () => {
    await db.query(`ALTER ROLE ${EVALUADOR} NOLOGIN PASSWORD NULL`)
    rmSync(dir, { recursive: true, force: true })
  })
  function setup({ host = url.hostname, credMode = 0o600, path = process.env.PATH } = {}) {
    const d = mkdtempSync(join(dir, 'run-'))
    const conf = join(d, 'evaluar.env')
    writeFileSync(conf, `BOB_ORG_ID=${TENANT_A}\n`)
    const cred = join(d, 'cred'); spawnSync('mkdir', ['-m', '700', cred])
    writeFileSync(join(cred, 'evaluador.env'),
      `EVALUADOR_USUARIO=${EVALUADOR}\nEVALUADOR_CLAVE=${PW}\nEVALUADOR_HOST=${host}\nEVALUADOR_PUERTO=${url.port || 5432}\n`)
    chmodSync(join(cred, 'evaluador.env'), credMode)
    const rt = join(d, 'run'); spawnSync('mkdir', ['-m', '700', rt])
    return { d, conf, env: { PATH: path, CREDENTIALS_DIRECTORY: cred, RUNTIME_DIRECTORY: rt } }
  }
  const run = (conf, env) => spawnSync(SCRIPT, [conf], { env, encoding: 'utf8', timeout: 60_000 })
  const said = (r) => `exit ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`

  // Finding 1 (blocking). The mode systemd's credential shows with its ACL.
  test('a credential that reads 0440 inside $CREDENTIALS_DIRECTORY is accepted', () => {
    const { conf, env } = setup({ credMode: 0o440 })
    const r = run(conf, env)
    assert.equal(r.status, 0, said(r))
  })

  // Finding 2. An IPv6 host carries ':' into the pgpass line; unescaped, the
  // line does not match and psql -w has no password.
  test('an IPv6 host (::1) reaches the database: the pgpass line escapes it', () => {
    const { conf, env } = setup({ host: '::1' })
    const r = run(conf, env)
    assert.equal(r.status, 0, said(r))
  })

  // libpq happens to match an unescaped '::1' (it compares character by
  // character), so the connection above cannot see finding 2. The line itself
  // is read instead, through a psql that copies it: ':' and '\\' escaped, as
  // the pgpass format says.
  test('the pgpass line escapes : and \\ in the host', () => {
    const { d, conf, env } = setup({ host: '::1' })
    const bin = join(d, 'bin'); spawnSync('mkdir', [bin])
    writeFileSync(join(bin, 'psql'), '#!/bin/sh\n[ "$1" = --version ] && { echo "psql (PostgreSQL) 16.4"; exit 0; }\ncat "$PGPASSFILE" > "$(dirname "$0")/pgpass"\nexit 0\n')
    chmodSync(join(bin, 'psql'), 0o755)
    const r = run(conf, { ...env, PATH: `${bin}:${process.env.PATH}` })
    assert.equal(r.status, 0, said(r))
    const line = readFileSync(join(bin, 'pgpass'), 'utf8')
    assert.ok(line.startsWith(`\\:\\:1:${url.port || 5432}:*:${EVALUADOR}:`), line.split(':').slice(0, 4).join(':'))
  })

  // Finding 3. libpq < 16 ignores PGREQUIREAUTH: the password could go to a
  // server that does not ask for SCRAM. It fails closed before connecting.
  test('a psql older than 16 is refused, exit 2', () => {
    const { d, conf, env } = setup()
    const bin = join(d, 'bin'); spawnSync('mkdir', [bin])
    writeFileSync(join(bin, 'psql'), '#!/bin/sh\n[ "$1" = --version ] && { echo "psql (PostgreSQL) 15.8"; exit 0; }\necho ran > "$(dirname "$0")/ran"\nexit 0\n')
    chmodSync(join(bin, 'psql'), 0o755)
    const r = run(conf, { ...env, PATH: `${bin}:${process.env.PATH}` })
    assert.equal(r.status, 2, said(r))
    assert.match(r.stderr, /16/, said(r))
  })

  // Finding 4. The unit's timeout covers the connection and the query.
  test('TimeoutStartSec is above the connect timeout plus the statement timeout', () => {
    const src = readFileSync(SCRIPT, 'utf8')
    const connect = Number(src.match(/PGCONNECT_TIMEOUT=([0-9]+)/)?.[1])
    const stmt = Number(src.match(/statement_timeout = '([0-9]+)s'/)?.[1])
    const unit = Number(readFileSync(SERVICE, 'utf8').match(/^TimeoutStartSec=([0-9]+)s$/m)?.[1])
    assert.ok(connect > 0 && stmt > 0 && unit > 0, `${connect} ${stmt} ${unit}`)
    assert.ok(unit > connect + stmt, `TimeoutStartSec=${unit}s, connect ${connect}s + statement ${stmt}s`)
    assert.ok(unit < 60, 'a run must end before the next one is due')
  })
})
