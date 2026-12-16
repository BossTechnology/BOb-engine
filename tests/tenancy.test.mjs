// ID-10, ID-11 — tenancy. Build-blocking on every change (ID-12).
//
// "A leak in a metrics product exposes aggregates. A leak in BOb exposes an
// agent roster with per-person performance and a member population with
// behavioural history." Behavioural Rules §5.2.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  connect, loadFixture, asTenant, tenantTables, tenantRootTables, TENANCY_FLOOR, TENANT_A, TENANT_B,
  REPO_ROOT,
} from './helpers/db.mjs'
import {
  structuralFindings, projectionGrantFindings, aggregateLeakFindings,
  feederStagingTables, tenantTablesUnreadableByApi,
  truncateFindings, truncateDefaultFindings, crossTenantKeyFindings,
} from './helpers/rls.mjs'

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
})

after(async () => {
  await db?.end()
})

describe('ID-10 · every read and write is constrained to a single organisation', () => {
  // Every other test here loops over what discovery found. If it finds nothing,
  // they all pass while testing nothing, so this one fails first.
  test('discovery finds the tenant tables, wherever they live', async () => {
    const found = new Set((await tenantTables(db)).map((t) => t.table_name))
    const missing = TENANCY_FLOOR.filter((name) => !found.has(name))
    assert.deepEqual(
      missing, [],
      'tenantTables() did not find tables that carry org_id. The discovery is ' +
        'broken, not the schema, and every tenancy check below is looping over ' +
        `a set that is too small.\n  missing: ${missing.join(', ')}\n  found: ` +
        `${found.size} tables`,
    )
  })

  // The same floor for the tables keyed by their own id (F-46). A root
  // discovery that finds nothing would leave organizations unchecked again.
  test('discovery finds organizations as the table org_id points to', async () => {
    const roots = await tenantRootTables(db)
    assert.ok(roots.some((t) => t.table_name === 'organizations' && t.tenant_keys.includes('id')),
      `tenantRootTables() did not find organizations keyed by id: ${JSON.stringify(roots)}`)
  })

  test('every table carrying org_id has RLS and a tenant-scoped policy', async () => {
    const findings = await structuralFindings(db)
    assert.deepEqual(
      findings, [],
      'structural tenancy findings:\n' +
        findings.map((f) => `  ${f.table} — ${f.finding}`).join('\n'),
    )
  })

  // A table `authenticated` cannot read at all cannot leak to it, and reading
  // it as `authenticated` would only raise. The checks below leave such tables
  // out, so this one pins the set: the feeder staging tables (P5 Q6 (a)), found
  // by their grants, and nothing else. A table that loses its grant by accident
  // shows up here rather than vanishing from the leak checks.
  test('the tables the API cannot read are the feeder staging tables, and only those', async () => {
    const hidden = (await tenantTablesUnreadableByApi(db)).map((t) => t.qualified)
    const staging = (await feederStagingTables(db)).map((t) => t.qualified)
    assert.ok(staging.length > 0, 'no staging table found, so the exclusion is untested')
    assert.deepEqual(hidden, staging)
  })

  test('no table carrying org_id returns another tenant\'s rows', async () => {
    const hidden = new Set((await tenantTablesUnreadableByApi(db)).map((t) => t.qualified))
    const tables = (await tenantTables(db)).filter((t) => !hidden.has(t.qualified))
    const leaks = []

    await asTenant(db, TENANT_A, async () => {
      for (const t of tables) {
        const { rows } = await db.query(
          `SELECT count(*)::int AS n FROM ${t.qualified}
            WHERE org_id <> $1`, [TENANT_A])
        if (rows[0].n > 0) leaks.push(`${t.table_name}: ${rows[0].n} rows`)
      }
    })

    assert.deepEqual(leaks, [], `cross-tenant rows visible:\n  ${leaks.join('\n  ')}`)
  })

  // The same, as the role bob-web runs as in the box: bob_app under one
  // tenant's claim. Discovered tables, so a table added later is covered.
  test('as bob_app, no table carrying org_id returns another tenant\'s rows', async () => {
    const tables = await tenantTables(db)
    const leaks = []
    await db.query('GRANT bob_app TO current_user')
    try {
      await db.query('BEGIN')
      await db.query('SELECT set_config($1, $2, true)',
        ['request.jwt.claims', JSON.stringify({ org_id: TENANT_A })])
      await db.query('SET LOCAL ROLE bob_app')
      for (const t of tables) {
        await db.query('SAVEPOINT t')
        try {
          const { rows } = await db.query(
            `SELECT count(*)::int AS n FROM ${t.qualified} WHERE org_id <> $1`, [TENANT_A])
          if (rows[0].n > 0) leaks.push(`${t.table_name}: ${rows[0].n} rows`)
          await db.query('RELEASE SAVEPOINT t')
        } catch (e) {
          // Not granted to bob_app at all: nothing to leak.
          if (e.code !== '42501') throw e
          await db.query('ROLLBACK TO SAVEPOINT t')
        }
      }
    } finally {
      await db.query('ROLLBACK')
      await db.query('REVOKE bob_app FROM current_user')
    }
    assert.deepEqual(leaks, [], `cross-tenant rows visible to bob_app:\n  ${leaks.join('\n  ')}`)
  })

  // The case that gets missed. A count that leaks a magnitude has leaked, and
  // the rule names aggregates explicitly for that reason. Every discovered
  // table, not a list of four: Slice 2's projections are exactly the
  // aggregates.
  test('aggregates do not leak across the boundary', async () => {
    await db.query('BEGIN')
    try {
      const { otherRows, findings } = await aggregateLeakFindings(db, TENANT_A, TENANT_B)

      // A leak is only visible where the other tenant has rows to leak.
      assert.ok(otherRows > 0,
        'tenant B owns no rows, so no aggregate could show a leak. The fixture ' +
        'is not exercising this test')
      assert.deepEqual(findings, [],
        'an aggregate crossed the boundary:\n' +
          findings.map((f) => `  ${f.table} — ${f.finding}`).join('\n'))
    } finally {
      await db.query('ROLLBACK')
    }
  })

  test('a write carrying another tenant\'s org_id is rejected, not accepted', async () => {
    let rejected = false
    try {
      await asTenant(db, TENANT_A, async () => {
        await db.query(
          `INSERT INTO channels (org_id, channel_type, display_name, source_key)
           VALUES ($1, 'chat', 'Smuggled', 'smuggled');`, [TENANT_B])
      })
    } catch (e) {
      rejected = /row-level security|permission denied/i.test(e.message)
    }
    assert.ok(rejected, 'insert into another tenant was not rejected by policy')
  })

  test('an update cannot move a row across the boundary', async () => {
    let rejected = false
    try {
      await asTenant(db, TENANT_A, async () => {
        await db.query(
          `UPDATE channels SET org_id = $1 WHERE org_id = $2`,
          [TENANT_B, TENANT_A])
      })
    } catch (e) {
      rejected = /row-level security|permission denied/i.test(e.message)
    }
    assert.ok(rejected, 'a row could be reassigned to another tenant')
  })

  test('a tenant cannot read another tenant\'s organisation record', async () => {
    const rows = await asTenant(db, TENANT_A, async () => {
      const { rows } = await db.query('SELECT id, slug FROM organizations')
      return rows
    })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, TENANT_A)
  })
})

describe('F-44 · no role the application runs as can TRUNCATE a tenant table', () => {
  test('none holds TRUNCATE on a table carrying org_id, in any schema', async () => {
    const findings = await truncateFindings(db)
    assert.deepEqual(findings.map((f) => f.finding), [])
  })

  test('the migration owner\'s default privileges hand TRUNCATE to none of them', async () => {
    assert.deepEqual(await truncateDefaultFindings(db), [])
  })
})

describe('ID-11 · registry scope never crosses a tenant boundary', () => {
  // Company scope means THIS company. Slice 0 could prove it only for
  // autobotz; Slice 6 gives threshold_configs, anomaly_rules and text_rules
  // their scope columns (F-05), so the check runs over every table that carries
  // scope_kind, found in the catalog. A registry that gains scope later is
  // checked without anyone extending a list.
  async function scopedRegistries() {
    const { rows } = await db.query(`
      SELECT format('%I.%I', c.table_schema, c.table_name) AS qualified, c.table_name
        FROM information_schema.columns c
        JOIN information_schema.tables t
          ON t.table_schema = c.table_schema AND t.table_name = c.table_name
       WHERE c.column_name = 'scope_kind' AND t.table_type = 'BASE TABLE'
         AND c.table_schema NOT LIKE 'pg\\_%' AND c.table_schema <> 'information_schema'
       ORDER BY 1`)
    return rows
  }
  const SCOPE_FLOOR = ['anomaly_rules', 'autobotz', 'text_rules', 'threshold_configs']

  test('discovery finds every scoped registry, and each is a tenant table', async () => {
    const found = await scopedRegistries()
    const names = new Set(found.map((r) => r.table_name))
    assert.deepEqual(SCOPE_FLOOR.filter((n) => !names.has(n)), [],
      'scope discovery is broken: a registry with scope_kind was not found')
    const tenant = new Set((await tenantTables(db)).map((t) => t.qualified))
    assert.deepEqual(found.filter((r) => !tenant.has(r.qualified)).map((r) => r.qualified), [],
      'a scoped registry carries no org_id, so its company scope means every company')
  })

  test('company scope resolves within one tenant only, in every scoped registry', async () => {
    const leaks = []
    for (const r of await scopedRegistries()) {
      const { rows: [other] } = await db.query(
        `SELECT count(*)::int AS n FROM ${r.qualified} WHERE scope_kind = 'company' AND org_id = $1`,
        [TENANT_B])
      assert.ok(other.n > 0, `${r.table_name}: tenant B has no company-scoped row, so no leak could show`)
      const seen = await asTenant(db, TENANT_A, async () => (await db.query(
        `SELECT count(*)::int AS n FROM ${r.qualified}
          WHERE scope_kind = 'company' AND org_id <> $1`, [TENANT_A])).rows[0].n)
      if (seen > 0) leaks.push(`${r.table_name}: ${seen}`)
    }
    assert.deepEqual(leaks, [], 'company scope reached beyond this company')
  })

  test('company-scoped AutoBotz bindings resolve within one tenant only', async () => {
    const rows = await asTenant(db, TENANT_A, async () => {
      const { rows } = await db.query(
        `SELECT id, org_id, label FROM autobotz WHERE scope_kind = 'company'`)
      return rows
    })
    assert.equal(rows.length, 1, 'company scope reached beyond this company')
    assert.equal(rows[0].org_id, TENANT_A)
  })

  test('company-scoped AutoComm entries resolve within one tenant only', async () => {
    const rows = await asTenant(db, TENANT_A, async () => {
      const { rows } = await db.query(
        'SELECT id, org_id FROM notification_channels')
      return rows
    })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].org_id, TENANT_A)
  })
})

describe('PR-4 · BOb never writes a projection table', () => {
  // Vacuous until Slice 2. Present now so that the eight projection tables
  // cannot be created without it, rather than being retrofitted after one of
  // them has already been granted by hand.
  test('no projection table is writable by the application', async () => {
    const findings = await projectionGrantFindings(db)
    assert.deepEqual(
      findings, [],
      findings.map((f) => `  ${f.table} — ${f.finding}`).join('\n'),
    )
  })
})

// Slice 3 spec §7 and §11, R6. BObee's face is a definer view: the migration
// owner reads behind it, so RLS does not hold it, and tenancy is the view's own
// filter on the caller's org_id claim. Every v_ai_* view is found, not listed,
// and read as bob_ai_ro under each tenant's claim. So is every SECURITY DEFINER
// function a v_ai_* view reads.
describe('R6 · BObee\'s views never cross a tenant boundary', () => {
  // Every v_ai_* view, in any schema, with or without org_id: one without it
  // fails below instead of dropping out of the tenancy check.
  async function allAiViews() {
    const { rows } = await db.query(`
      SELECT c.oid::int AS oid, format('%I.%I', n.nspname, c.relname) AS qualified,
             pg_get_userbyid(c.relowner) AS owner,
             EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                       AND a.attname = 'org_id' AND NOT a.attisdropped) AS has_org_id
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND c.relname LIKE 'v\\_ai\\_%'
       ORDER BY 2`)
    return rows
  }
  async function aiViews() {
    return (await allAiViews()).filter((v) => v.has_org_id).map((v) => v.qualified)
  }
  // The SECURITY DEFINER functions a view's rewrite rule depends on.
  async function definerFunctions(viewOid) {
    const { rows } = await db.query(`
      SELECT DISTINCT format('%I.%I(%s)', pn.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS fn,
             pg_get_userbyid(p.proowner) AS owner
        FROM pg_rewrite r
        JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
                        AND d.refclassid = 'pg_proc'::regclass
        JOIN pg_proc p ON p.oid = d.refobjid
        JOIN pg_namespace pn ON pn.oid = p.pronamespace
       WHERE r.ev_class = $1 AND p.prosecdef
       ORDER BY 1`, [viewOid])
    return rows
  }

  // The claim as the service sets it (docs/bobee-inference.md §5): in one
  // transaction, local, sealed with bob.ai_tx_seal(). bob.ai_org() reads
  // nothing from a claim without this transaction's seal (§6.5).
  async function asAiRo(orgId, fn) {
    await db.query('BEGIN')
    try {
      await db.query('GRANT bob_ai_ro TO current_user')
      if (orgId) {
        await db.query(`SELECT set_config('request.jwt.claims',
          json_build_object('org_id', $1::text, 'bob_tx', bob.ai_tx_seal())::text, true)`, [orgId])
      }
      await db.query('SET LOCAL ROLE bob_ai_ro')
      return await fn()
    } finally {
      await db.query('ROLLBACK')
    }
  }

  test('discovery finds v_ai_cell_state, and every v_ai_* view carries org_id', async () => {
    const views = await allAiViews()
    assert.ok(views.some((v) => v.qualified === 'bob.v_ai_cell_state'), JSON.stringify(views))
    assert.deepEqual(views.filter((v) => !v.has_org_id).map((v) => v.qualified), [],
      'a v_ai_* view without org_id cannot be checked for tenancy')
  })

  test('one tenant\'s claim sees only its own rows, and sees some', async () => {
    for (const view of await aiViews()) {
      for (const [mine, other] of [[TENANT_A, TENANT_B], [TENANT_B, TENANT_A]]) {
        const orgs = await asAiRo(mine, async () =>
          (await db.query(`SELECT org_id::text AS org_id, count(*)::int AS n FROM ${view} GROUP BY 1`)).rows)
        assert.deepEqual(orgs.map((r) => r.org_id), [mine], `${view} under ${mine} returns ${JSON.stringify(orgs)}`)
        assert.ok(orgs[0].n > 0, `${view} under ${mine} returns nothing, so it proves nothing`)
        assert.ok(!orgs.some((r) => r.org_id === other))
      }
    }
  })

  test('with no claim, nothing', async () => {
    for (const view of await aiViews()) {
      const rows = await asAiRo(null, async () => (await db.query(`SELECT 1 FROM ${view}`)).rows)
      assert.equal(rows.length, 0, view)
    }
  })

  test('no view exposes a name, and only bob_ai_ro reads it', async () => {
    for (const v of await allAiViews()) {
      const { rows: cols } = await db.query(`SELECT a.attname FROM pg_attribute a
        WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped`, [v.oid])
      assert.ok(!cols.some((c) => /display|name|email/.test(c.attname)), `${v.qualified}: ${JSON.stringify(cols)}`)
      // Reading it takes SELECT on the view and EXECUTE on each definer function
      // it reads. Supabase's read-all roles hold the first everywhere, never the
      // second. The owner is excluded by ownership, not by name: postgres, or
      // bob_migrador once the chain after the install chain is applied by it (O-3).
      const fns = (await definerFunctions(v.oid)).map((f) => f.fn)
      const { rows } = await db.query(`SELECT r.rolname FROM pg_roles r
        WHERE has_table_privilege(r.oid, $1::oid, 'SELECT')
          AND (SELECT bool_and(has_function_privilege(r.oid, f::regprocedure, 'EXECUTE'))
                 FROM unnest($2::text[]) f) IS NOT FALSE
          AND NOT r.rolsuper AND r.rolname NOT LIKE 'pg\\_%'
          AND r.oid <> (SELECT relowner FROM pg_class WHERE oid = $1::oid)
        ORDER BY 1`, [v.oid, fns])
      assert.deepEqual(rows.map((r) => r.rolname), ['bob_ai_ro'], v.qualified)
    }
  })

  test('each view and the definer functions it reads share one owner, postgres or bob_migrador', async () => {
    for (const v of await allAiViews()) {
      const fns = await definerFunctions(v.oid)
      assert.ok(['postgres', 'bob_migrador'].includes(v.owner), `${v.qualified} is owned by ${v.owner}`)
      for (const f of fns) assert.equal(f.owner, v.owner, `${f.fn} is owned by ${f.owner}, ${v.qualified} by ${v.owner}`)
    }
  })

  test('v_ai_cell_state reads its tenancy through a definer function, so the owner check has something to check', async () => {
    const v = (await allAiViews()).find((x) => x.qualified === 'bob.v_ai_cell_state')
    assert.deepEqual((await definerFunctions(v.oid)).map((f) => f.fn), ['bob.bob_ai_cell_state()'])
  })
})

// F-46: bob_app reads its own organization (a SELECT policy keyed by id). It
// writes none: the Slice 1 grants gave it INSERT, UPDATE and DELETE, and only
// the operator creates or changes an organization (M-5, review of #40).
describe('F-46 · bob_app reads its organization and writes none', () => {
  test('bob_app holds no INSERT, UPDATE, DELETE or TRUNCATE on bob.organizations', async () => {
    const { rows } = await db.query(`SELECT p FROM unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE']) p
      WHERE has_table_privilege('bob_app', 'bob.organizations', p)`)
    assert.deepEqual(rows.map((r) => r.p), [])
  })

  test('bob_app still reads its own organization, and only it', async () => {
    for (const [mine, other] of [[TENANT_A, TENANT_B], [TENANT_B, TENANT_A]]) {
      await db.query('BEGIN')
      try {
        await db.query('GRANT bob_app TO current_user')
        await db.query('SELECT set_config($1, $2, true)', ['request.jwt.claims', JSON.stringify({ org_id: mine })])
        await db.query('SET LOCAL ROLE bob_app')
        const { rows } = await db.query('SELECT id::text AS id FROM bob.organizations')
        assert.deepEqual(rows.map((r) => r.id), [mine])
        assert.ok(!rows.some((r) => r.id === other))
      } finally {
        await db.query('ROLLBACK')
      }
    }
  })
})

// F-99: a row of tenant A that names tenant B's row. bob.channel_capabilities
// held org_id to the claim (RLS) and channel_id to bob.channels (a single-column
// key), and nothing held the channel to the organization. The composite key of
// 20261213100000 does.
const CHANNEL_A = 'aaaaaaaa-2222-4000-8000-000000000001'
const CHANNEL_B = 'bbbbbbbb-2222-4000-8000-000000000002'

// The keys the guard below finds open today, by constraint. F-100: same hole
// as F-99, not closed by it. The list only shrinks: a key that appears and is
// not here fails, and a key here that is no longer found fails too, so closing
// one means deleting its line.
const F100_OPEN = [
  'actor_channel_skills_actor_id_fkey on bob.actor_channel_skills',
  'actor_channel_skills_channel_id_fkey on bob.actor_channel_skills',
  'actor_external_refs_actor_id_fkey on bob.actor_external_refs',
  'actor_ref_history_actor_id_fkey on bob.actor_ref_history',
  'actor_shifts_actor_id_fkey on bob.actor_shifts',
  'alert_log_anomaly_rule_id_fkey on bob.alert_log',
  'alerts_rule_id_fkey on bob.alerts',
  'anomalies_parent_id_fkey on bob.anomalies',
  'bobee_conversations_user_id_fkey on bob.bobee_conversations',
  'channel_actor_mix_channel_id_fkey on bob.channel_actor_mix',
  'notification_log_alert_id_fkey on bob.notification_log',
  'proj_actor_metrics_actor_type_fkey on bob.proj_actor_metrics',
  'proj_actor_metrics_channel_id_fkey on bob.proj_actor_metrics',
  'proj_channel_health_channel_id_fkey on bob.proj_channel_health',
  'proj_detections_channel_id_fkey on bob.proj_detections',
  'proj_durations_channel_id_fkey on bob.proj_durations',
  'proj_metric_counts_channel_id_fkey on bob.proj_metric_counts',
  'proj_queue_snapshot_channel_id_fkey on bob.proj_queue_snapshot',
  'proj_rum_signals_channel_id_fkey on bob.proj_rum_signals',
  'proj_sentiment_channel_id_fkey on bob.proj_sentiment',
  'response_rules_anomaly_rule_id_fkey on bob.response_rules',
  'response_rules_text_rule_id_fkey on bob.response_rules',
  'response_rules_threshold_id_fkey on bob.response_rules',
  // From release/febor-v2 (D55, BOb-49). Not a hole: the trigger
  // bob.sentiment_switch_stamp refuses a channel of another organization
  // (ba01a17, 23503), pinned by test 22f of tests/slice4-sentiment.test.mjs.
  'sentiment_switch_channel_id_fkey on bob.sentiment_switch',
]

describe('F-99 · a tenant does not declare a capability on another tenant\'s channel', () => {
  async function asBobApp(orgId, fn) {
    await db.query('BEGIN')
    try {
      await db.query('GRANT bob_app TO current_user')
      await db.query('SELECT set_config($1, $2, true)', ['request.jwt.claims', JSON.stringify({ org_id: orgId })])
      await db.query('SET LOCAL ROLE bob_app')
      return await fn()
    } finally {
      await db.query('ROLLBACK')
    }
  }

  test('bob_app of tenant A cannot write (A, a channel of B)', async () => {
    await asBobApp(TENANT_A, async () => {
      await assert.rejects(db.query(`
        INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'orga_conversation')`, [TENANT_A, CHANNEL_B]),
      (e) => e.code === '23503' && e.constraint === 'channel_capabilities_channel_id_org_id_fkey')
    })
  })

  test('nor move one of its own rows onto a channel of B', async () => {
    await asBobApp(TENANT_A, async () => {
      await db.query(`INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'meca_rum') ON CONFLICT DO NOTHING`, [TENANT_A, CHANNEL_A])
      await assert.rejects(db.query(`UPDATE bob.channel_capabilities SET channel_id = $2
        WHERE org_id = $1 AND channel_id = $3 AND capability = 'meca_rum'`, [TENANT_A, CHANNEL_B, CHANNEL_A]),
      (e) => e.code === '23503')
    })
  })

  test('the owner cannot either: the key binds every role, not only the ones RLS applies to', async () => {
    await db.query('BEGIN')
    try {
      await assert.rejects(db.query(`INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'orga_conversation')`, [TENANT_A, CHANNEL_B]), (e) => e.code === '23503')
    } finally {
      await db.query('ROLLBACK')
    }
  })

  // The feeder's channel map matches capabilities by the pair. With the key it
  // could not see a crossed row anyway; this pins the view, so that dropping
  // the key would not quietly publish A's declaration as B's channel's again.
  test('v_feeder_channel_map does not give B\'s channel a capability written under A', async () => {
    await db.query('BEGIN')
    try {
      await db.query('ALTER TABLE bob.channel_capabilities DROP CONSTRAINT channel_capabilities_channel_id_org_id_fkey')
      await db.query(`DELETE FROM bob.channel_capabilities WHERE channel_id = $1`, [CHANNEL_B])
      await db.query(`INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'orga_conversation')`, [TENANT_A, CHANNEL_B])
      await db.query('GRANT bob_feeder TO current_user')
      await db.query('SET LOCAL ROLE bob_feeder')
      const { rows } = await db.query(
        'SELECT org_id::text, capabilities FROM bob.v_feeder_channel_map WHERE channel_id = $1', [CHANNEL_B])
      assert.deepEqual(rows, [{ org_id: TENANT_B, capabilities: [] }])
    } finally {
      await db.query('ROLLBACK')
    }
  })

  // The migration applies to a box with data in it. A crossed row already
  // there is not deleted: the migration stops, names it, and leaves it.
  test('the migration stops on an existing crossed row, names it, and deletes nothing', async () => {
    const dir = join(REPO_ROOT, 'supabase/migrations')
    const file = readdirSync(dir).find((f) => f.startsWith('20261213100000_'))
    const body = readFileSync(join(dir, file), 'utf8').replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '')

    await db.query('BEGIN')
    try {
      // The table as it was before the migration, with a crossed row.
      await db.query('ALTER TABLE bob.channel_capabilities DROP CONSTRAINT channel_capabilities_channel_id_org_id_fkey')
      await db.query(`ALTER TABLE bob.channel_capabilities ADD CONSTRAINT channel_capabilities_channel_id_fkey
        FOREIGN KEY (channel_id) REFERENCES bob.channels (id) ON DELETE CASCADE`)
      await db.query(`INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'orga_conversation')`, [TENANT_A, CHANNEL_B])

      await db.query('SAVEPOINT migration')
      await assert.rejects(db.query(body), (e) => {
        assert.match(e.message, /^F-99: bob\.channel_capabilities holds 1 row\(s\) declaring a capability on another organization's channel$/)
        assert.match(e.detail, new RegExp(`org_id ${TENANT_A}, channel_id ${CHANNEL_B} \\(channel of org ${TENANT_B}\\)`))
        assert.match(e.hint, /^Nothing was changed\./)
        return true
      })
      await db.query('ROLLBACK TO SAVEPOINT migration')
      const { rows } = await db.query(`SELECT 1 FROM bob.channel_capabilities WHERE org_id = $1 AND channel_id = $2`,
        [TENANT_A, CHANNEL_B])
      assert.equal(rows.length, 1, 'the crossed row was deleted')

      // Once the operator removes it, the same migration applies over the data.
      await db.query(`DELETE FROM bob.channel_capabilities WHERE org_id = $1 AND channel_id = $2`, [TENANT_A, CHANNEL_B])
      await db.query(body)
      const { rows: [fk] } = await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'channel_capabilities_channel_id_org_id_fkey'`)
      // pg_get_constraintdef leaves out the schema when it is on the search_path.
      assert.match(fk.def, /^FOREIGN KEY \(channel_id, org_id\) REFERENCES (bob\.)?channels\(id, org_id\) ON DELETE CASCADE$/)
    } finally {
      await db.query('ROLLBACK')
    }
  })

  // Discovered, not named: every foreign key between two tables that carry
  // org_id, in any schema. tenancy-meta shows it reports a key without org_id.
  test('a foreign key between two tenant tables carries org_id, except the ones F-100 records', async () => {
    const found = (await crossTenantKeyFindings(db)).map((f) => f.finding)
    assert.ok(!found.some((f) => f.includes('bob.channel_capabilities ')), 'F-99 is open again')
    const key = (f) => f.split(' references ')[0]
    const open = new Set(F100_OPEN)
    assert.deepEqual(found.filter((f) => !open.has(key(f))), [],
      'a new foreign key between tenant tables does not carry org_id')
    assert.deepEqual(F100_OPEN.filter((k) => !found.some((f) => key(f) === k)), [],
      'closed, so delete its line from F100_OPEN')
  })
})
