// Slice 4b · topics and terms, the part that does not wait for D55, against
// docs/slice-4b-topics.md §10 and §11, with Henry's answers of 29 Nov (P1 a,
// P2 a, P3 b, P4 c, P5 a, P6 a, P7 a, P8 a, P9 a, P10 a, P11 a, P12 a).
//
// Built: the registry (bob.topics), its aliases, the per-organization config
// (the cap and the term minimum), the version of the term list, the one
// definer that registers a proposed topic, the rejection row, the prune and
// the offboarding (P12), and the three capabilities (P6). Not built, because
// they wait for D55: the three projections, the read functions, the catalog's
// sources, and guards G1 to G4, G17, G18 and G20's database half.
//
// Seen red, honestly: the file was committed before the migrations
// (396e844), but CI's schema job stopped at an earlier red step (the bob_app
// grants guard), so these tests were NOT seen red one by one there. What was
// seen red: the first run with the migrations (46320584700), 18 of 47, for
// two defects of the build, not a planted one. The guards that discover (G6,
// G9, G12, G13, P12's executors) and the label_invalid test carry their own
// self-check instead: the breakage is planted inside a rolled-back
// transaction and the guard must see it.
//
// Everything runs inside a transaction that rolls back, except G11, which
// needs two sessions to commit and cleans up through the offboarding.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { connect, connectAs, loadFixture, TENANT_A, TENANT_B, USER_A } from './helpers/db.mjs'
import { foldLabel, FOLD_CASES, termsToWrite } from '../feeder/terms.mjs'

const WHATSAPP_A = 'aaaaaaaa-2222-4000-8000-000000000001'
// The floor under the role discovery: these must be among the roles found.
const RUNNING_FLOOR = ['anon', 'authenticated', 'service_role', 'bob_app', 'bob_feeder', 'bob_ai_ro']

// Every role that is not a superuser, not a pg_ built-in, not the owner of
// `obj` and not a member of that owner: whoever could hold a grant that
// matters. Discovered (PLAN §1), with the floor asserted so an empty
// discovery fails.
async function otherRoles(ownerSql, params) {
  const rows = await owner(`
    SELECT r.rolname::text AS name FROM pg_roles r
     WHERE NOT r.rolsuper AND r.rolname NOT LIKE 'pg\\_%'
       AND r.oid <> (${ownerSql}) AND NOT pg_has_role(r.oid, (${ownerSql}), 'USAGE')
     ORDER BY 1`, params)
  const names = rows.map((r) => r.name)
  assert.deepEqual(RUNNING_FLOOR.filter((n) => !names.includes(n)), [], 'the role discovery is broken')
  return names
}

// Who among those roles executes a function, by signature.
async function executors(signature) {
  const roles = await otherRoles('SELECT proowner FROM pg_proc WHERE oid = $1::regprocedure', [signature])
  const out = []
  for (const r of roles) {
    const [{ x }] = await owner(`SELECT has_function_privilege($1, $2::regprocedure, 'EXECUTE') AS x`, [r, signature])
    if (x) out.push(r)
  }
  return out
}

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
  for (const r of ['bob_app', 'bob_feeder', 'authenticated']) await db.query(`GRANT ${r} TO current_user`)
})
after(async () => {
  for (const r of ['bob_app', 'bob_feeder', 'authenticated']) await db?.query(`REVOKE ${r} FROM current_user`)
  await db?.end()
})

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// A statement as `role` holding `org`'s claim, inside the caller's transaction.
// Returns { rows } or { error }. The savepoint puts the role back either way.
async function as(role, sql, params = [], org = TENANT_A) {
  await db.query('SAVEPOINT probe')
  await db.query('SELECT set_config($1, $2, true)', ['request.jwt.claims',
    JSON.stringify(org ? { org_id: org, sub: USER_A, role: 'authenticated', app_role: 'admin' } : {})])
  await db.query(`SET LOCAL ROLE ${role}`)
  try {
    const { rows } = await db.query(sql, params)
    await db.query('RESET ROLE')
    await db.query('RELEASE SAVEPOINT probe')
    return { rows }
  } catch (error) {
    await db.query('ROLLBACK TO SAVEPOINT probe')
    return { error }
  }
}
const ok = async (role, sql, params, org) => {
  const r = await as(role, sql, params, org)
  if (r.error) throw r.error
  return r.rows
}
const code = async (role, sql, params, org) => (await as(role, sql, params, org)).error?.code ?? null

// As the owner, the way a migration or the definer writes.
const owner = (sql, params = []) => db.query(sql, params).then((r) => r.rows)

const register = async (label, org = TENANT_A) =>
  (await ok('bob_feeder', 'SELECT bob.topic_register_proposed($1, $2) AS id', [org, label], org))[0].id
const cap = (n, org = TENANT_A) => owner(`
  INSERT INTO bob.topic_config (org_id, proposed_cap) VALUES ($1, $2)
  ON CONFLICT (org_id) DO UPDATE SET proposed_cap = EXCLUDED.proposed_cap`, [org, n])
const rejections = (org = TENANT_A) => owner(`
  SELECT label_norm, reason, cap, seen_count::int FROM bob.topic_rejections
   WHERE org_id = $1 ORDER BY label_norm, reason`, [org])
const personTopic = async (label, org = TENANT_A) => (await ok('bob_app', `
  INSERT INTO bob.topics (org_id, label, origin, state) VALUES ($1, $2, 'person', 'registered')
  RETURNING id`, [org, label], org))[0].id
const version = async (org = TENANT_A) =>
  Number((await ok('bob_app', 'SELECT bob.topic_term_list_version($1) AS v', [org], org))[0].v)

// The tables of this slice, discovered: every table in bob named topic* that
// carries org_id. The floor says the discovery is not empty.
async function topicTables() {
  const rows = await owner(`
    SELECT format('%I.%I', n.nspname, c.relname) AS qualified
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'bob' AND c.relkind IN ('r', 'p') AND c.relname LIKE 'topic%'
       AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                      AND a.attname = 'org_id' AND NOT a.attisdropped)
     ORDER BY 1`)
  const found = rows.map((r) => r.qualified)
  for (const t of ['bob.topics', 'bob.topic_aliases', 'bob.topic_config', 'bob.topic_rejections']) {
    assert.ok(found.includes(t), `${t} not found: the discovery is broken or the table is missing`)
  }
  return found
}

describe('P7 · bob.topic_label_norm, without unaccent', () => {
  test('IMMUTABLE, in bob, and equal to the feeder\'s fold on the shared list', async () => {
    const [f] = await owner(`
      SELECT p.provolatile, p.prosecdef FROM pg_proc p
       WHERE p.oid = 'bob.topic_label_norm(text)'::regprocedure`)
    assert.equal(f.provolatile, 'i')
    assert.equal(f.prosecdef, false)
    const differ = []
    for (const [input, folded] of FOLD_CASES) {
      const [{ n }] = await owner('SELECT bob.topic_label_norm($1) AS n', [input])
      if (n !== folded || n !== foldLabel(input)) differ.push(`${JSON.stringify(input)}: db ${n}, feeder ${foldLabel(input)}`)
    }
    assert.deepEqual(differ, [])
  })

  test('no extension outside the approved five is needed: unaccent is not installed', async () => {
    assert.deepEqual(await owner(`SELECT extname FROM pg_extension WHERE extname = 'unaccent'`), [])
  })
})

describe('§5 · the registry', () => {
  test('G7 · «Facturación», «facturacion» and «FACTURACIÓN» are one topic, through the function', async () => {
    await inTx(async () => {
      await cap(5)
      const ids = []
      for (const l of ['Facturación', 'facturacion', 'FACTURACIÓN', '  Facturación ']) ids.push(await register(l))
      assert.ok(ids[0])
      assert.deepEqual(new Set(ids).size, 1, ids.join())
      const [{ n }] = await owner(`SELECT count(*)::int AS n FROM bob.topics WHERE org_id = $1`, [TENANT_A])
      assert.equal(n, 1)
    })
  })

  test('G7 · and a person cannot register the same label twice under another spelling', async () => {
    await inTx(async () => {
      await personTopic('Envíos')
      assert.equal(await code('bob_app', `INSERT INTO bob.topics (org_id, label, origin, state)
        VALUES ($1, 'ENVIOS', 'person', 'registered')`, [TENANT_A]), '23505')
    })
  })

  test('G19 · the transitions of §5.2, the stamps set by the trigger, the label fixed', async () => {
    await inTx(async () => {
      const id = await personTopic('Devoluciones')
      const [t0] = await owner('SELECT state, registered_at, registered_by FROM bob.topics WHERE id = $1', [id])
      assert.equal(t0.state, 'registered')
      assert.ok(t0.registered_at)
      assert.equal(t0.registered_by, USER_A)
      const upd = (set) => code('bob_app', `UPDATE bob.topics SET ${set} WHERE id = $1`, [id])
      assert.equal(await upd(`state = 'proposed'`), '23514', 'back to proposed')
      assert.equal(await upd(`label = 'Reembolsos'`), '42501', 'bob_app writes the label')
      assert.equal(await upd(`registered_at = now() - interval '1 year'`), '42501', 'bob_app writes a stamp')
      assert.equal(await upd(`state = 'retired'`), null)
      const [t1] = await owner('SELECT state, retired_at, retired_by FROM bob.topics WHERE id = $1', [id])
      assert.equal(t1.state, 'retired')
      assert.ok(t1.retired_at)
      assert.equal(t1.retired_by, USER_A)
      assert.equal(await upd(`state = 'proposed'`), '23514', 'retired back to proposed')
      assert.equal(await upd(`state = 'registered'`), null, 'retired to registered')
      // As the owner too: the label is fixed by the trigger, not only by the grant.
      await db.query('SAVEPOINT s')
      await assert.rejects(db.query(`UPDATE bob.topics SET label = 'Otra' WHERE id = $1`, [id]), /label/)
      await db.query('ROLLBACK TO SAVEPOINT s')
    })
  })

  test('G19 · a person registers; only the function proposes; nothing is born retired', async () => {
    await inTx(async () => {
      const ins = (origin, state) => code('bob_app', `INSERT INTO bob.topics (org_id, label, origin, state)
        VALUES ($1, 'Etiqueta ' || $2 || $3, $2, $3)`, [TENANT_A, origin, state])
      assert.equal(await ins('person', 'registered'), null)
      assert.equal(await ins('drone', 'proposed'), '23514', 'bob_app proposes around the cap')
      assert.equal(await ins('person', 'proposed'), '23514')
      assert.equal(await ins('drone', 'registered'), '23514', 'a drone label registered without a person')
      assert.equal(await ins('person', 'retired'), '23514')
    })
  })

  test('G19 · a proposed topic is registered by a person, and by nobody else', async () => {
    await inTx(async () => {
      await cap(1)
      const id = await register('Garantía')
      assert.equal(await code('bob_feeder', `UPDATE bob.topics SET state = 'registered' WHERE id = $1`, [id]), '42501')
      assert.equal(await code('authenticated', `UPDATE bob.topics SET state = 'registered' WHERE id = $1`, [id]), '42501')
      assert.equal(await code('bob_app', `UPDATE bob.topics SET state = 'registered' WHERE id = $1`, [id]), null)
      const [t] = await owner('SELECT state, origin, registered_by FROM bob.topics WHERE id = $1', [id])
      assert.deepEqual(t, { state: 'registered', origin: 'drone', registered_by: USER_A })
    })
  })

  test('a member reads the registry and writes none of it', async () => {
    await inTx(async () => {
      await personTopic('Horarios')
      for (const t of await topicTables()) {
        const r = await as('authenticated', `SELECT count(*)::int AS n FROM ${t}`)
        assert.equal(r.error, undefined, `${t}: ${r.error?.message}`)
      }
      assert.equal(await code('authenticated', `INSERT INTO bob.topics (org_id, label, origin, state)
        VALUES ($1, 'Miembro', 'person', 'registered')`, [TENANT_A]), '42501')
      assert.equal(await code('authenticated', `INSERT INTO bob.topic_config (org_id, proposed_cap)
        VALUES ($1, 3)`, [TENANT_A]), '42501')
    })
  })
})

describe('§5.3 · aliases', () => {
  test('G5 · an alias carrying another organization\'s topic_id is refused by the key', async () => {
    await inTx(async () => {
      const b = await personTopic('Tema de B', TENANT_B)
      await db.query('SAVEPOINT s')
      await assert.rejects(
        db.query(`INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact) VALUES ($1, $2, 'copiado', false)`, [TENANT_A, b]),
        (e) => e.code === '23503')
      await db.query('ROLLBACK TO SAVEPOINT s')
    })
  })

  test('G22 · one active alias per organization, a retired one comes back, and no alias is another topic\'s label', async () => {
    await inTx(async () => {
      const t1 = await personTopic('Puerta')
      const t2 = await personTopic('Acceso')
      const alias = (topic, a) => as('bob_app', `INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact)
        VALUES ($1, $2, $3, true) RETURNING id`, [TENANT_A, topic, a])
      const a1 = await alias(t2, 'Entrada')
      assert.equal(a1.error, undefined, a1.error?.message)
      assert.equal((await alias(t1, 'ENTRADA')).error?.code, '23505', 'two active aliases fold to one')
      assert.equal(await code('bob_app', 'UPDATE bob.topic_aliases SET retired_at = now() WHERE id = $1', [a1.rows[0].id]), null)
      assert.equal((await alias(t1, 'Entrada')).error, undefined, 'a retired alias could not come back')
      assert.equal((await alias(t2, 'puerta')).error?.code, '23514', 'an alias equal to another topic\'s label')
      assert.equal((await as('bob_app', `INSERT INTO bob.topics (org_id, label, origin, state)
        VALUES ($1, 'Entrada', 'person', 'registered')`, [TENANT_A])).error?.code, '23514',
      'a topic whose label is another topic\'s active alias')
    })
  })

  test('an alias keeps its text and its topic; a retired alias stays retired', async () => {
    await inTx(async () => {
      const t = await personTopic('Pagos')
      const [{ id }] = await ok('bob_app', `INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact)
        VALUES ($1, $2, 'cobro', false) RETURNING id`, [TENANT_A, t])
      assert.equal(await code('bob_app', `UPDATE bob.topic_aliases SET alias = 'cobros' WHERE id = $1`, [id]), '42501')
      assert.equal(await code('bob_app', `UPDATE bob.topic_aliases SET retired_at = now() WHERE id = $1`, [id]), null)
      assert.equal(await code('bob_app', `UPDATE bob.topic_aliases SET retired_at = NULL WHERE id = $1`, [id]), '23514')
    })
  })

  test('exact has no default: whoever adds an alias says it', async () => {
    const [c] = await owner(`SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_schema = 'bob' AND table_name = 'topic_aliases' AND column_name = 'exact'`)
    assert.deepEqual(c, { column_default: null, is_nullable: 'NO' })
  })
})

describe('§7 · the version of the term list', () => {
  test('G15, G21 · it moves by one with each change to the drone\'s list, and only then', async () => {
    await inTx(async () => {
      await cap(5)
      const v0 = await version()
      const t = await personTopic('Citas')
      assert.equal(await version(), v0 + 1, 'a registered topic enters the list')
      const p = await register('Reclamos')
      assert.equal(await version(), v0 + 1, 'a proposed topic is not in the list')
      await ok('bob_app', `UPDATE bob.topics SET state = 'registered' WHERE id = $1`, [p])
      assert.equal(await version(), v0 + 2, 'proposed to registered')
      const [{ id: a }] = await ok('bob_app', `INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact)
        VALUES ($1, $2, 'turno', false) RETURNING id`, [TENANT_A, t])
      assert.equal(await version(), v0 + 3, 'an alias bob_app adds')
      await ok('bob_app', 'UPDATE bob.topic_aliases SET exact = true WHERE id = $1', [a])
      assert.equal(await version(), v0 + 4, 'exact changes')
      await ok('bob_app', 'UPDATE bob.topic_aliases SET exact = true WHERE id = $1', [a])
      assert.equal(await version(), v0 + 4, 'an update that changes nothing')
      await ok('bob_app', 'UPDATE bob.topic_aliases SET retired_at = now() WHERE id = $1', [a])
      assert.equal(await version(), v0 + 5, 'an alias retired')
      await ok('bob_app', `UPDATE bob.topics SET state = 'retired' WHERE id = $1`, [t])
      assert.equal(await version(), v0 + 6, 'registered to retired')
      const q = await register('Quejas')
      await ok('bob_app', `UPDATE bob.topics SET state = 'retired' WHERE id = $1`, [q])
      assert.equal(await version(), v0 + 6, 'proposed to retired: never in the list')
      await personTopic('Tema de B', TENANT_B)
      assert.equal(await version(), v0 + 6, 'another organization moved this one')
    })
  })

  test('G21 · bob_app does not move it by hand, inserting or updating', async () => {
    await inTx(async () => {
      const t = await personTopic('Citas')
      assert.equal(await code('bob_app', `INSERT INTO bob.topics (org_id, label, origin, state, list_changes)
        VALUES ($1, 'Mano', 'person', 'registered', 40)`, [TENANT_A]), '42501')
      assert.equal(await code('bob_app', 'UPDATE bob.topics SET list_changes = 40 WHERE id = $1', [t]), '42501')
      assert.equal(await code('bob_app', `INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact, list_changes)
        VALUES ($1, $2, 'mano', true, 40)`, [TENANT_A, t]), '42501')
      // The owner is held to it as well, by the trigger.
      await db.query('SAVEPOINT s')
      await assert.rejects(db.query('UPDATE bob.topics SET list_changes = 40 WHERE id = $1', [t]), /list_changes/)
      await db.query('ROLLBACK TO SAVEPOINT s')
    })
  })
})

describe('§6 · the cap and the rejection row', () => {
  test('G8 · with a cap of 2, the third proposed returns NULL and leaves a cap_reached row; no error', async () => {
    await inTx(async () => {
      await cap(2)
      const a = await register('Uno')
      const b = await register('Dos')
      assert.ok(a && b && a !== b)
      assert.equal(await register('Tres'), null)
      assert.deepEqual(await rejections(), [{ label_norm: 'tres', reason: 'cap_reached', cap: 2, seen_count: 1 }])
    })
  })

  test('G10 · with no cap declared, every new proposed topic is refused as cap_not_declared', async () => {
    await inTx(async () => {
      assert.equal(await register('Sin tope'), null)
      await owner(`INSERT INTO bob.topic_config (org_id, proposed_cap) VALUES ($1, NULL)`, [TENANT_A])
      assert.equal(await register('Sin tope'), null)
      assert.deepEqual(await rejections(), [{ label_norm: 'sin tope', reason: 'cap_not_declared', cap: null, seen_count: 2 }])
    })
  })

  test('G10 · a cap of 0 is a cap: none', async () => {
    await inTx(async () => {
      await cap(0)
      assert.equal(await register('Cero'), null)
      assert.deepEqual(await rejections(), [{ label_norm: 'cero', reason: 'cap_reached', cap: 0, seen_count: 1 }])
    })
  })

  test('G23 · a label that is an active alias returns that topic, or alias_collision when it is retired; a retired label is topic_retired', async () => {
    await inTx(async () => {
      await cap(0)
      const t = await personTopic('Puerta')
      await ok('bob_app', `INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact) VALUES ($1, $2, 'Portón', false)`, [TENANT_A, t])
      assert.equal(await register('PORTON'), t, 'the alias resolves to its topic, even with the cap full')
      assert.equal(await register('puerta'), t)
      await ok('bob_app', `UPDATE bob.topics SET state = 'retired' WHERE id = $1`, [t])
      assert.equal(await register('Portón'), null)
      assert.equal(await register('Puerta'), null)
      assert.deepEqual(await rejections(), [
        // The cap is recorded only where it decided: a retired topic is
        // refused whatever the cap says.
        { label_norm: 'porton', reason: 'alias_collision', cap: null, seen_count: 1 },
        { label_norm: 'puerta', reason: 'topic_retired', cap: null, seen_count: 1 },
      ])
    })
  })

  test('P8 · a rebuild with the cap full paints the same: same ids, the same rejection rows, counted again', async () => {
    await inTx(async () => {
      await cap(1)
      const labels = ['Alfa', 'Beta', 'Gamma']
      const first = []
      for (const l of labels) first.push(await register(l))
      const rows1 = await rejections()
      const again = []
      for (const l of labels) again.push(await register(l))
      assert.deepEqual(again, first)
      const rows2 = await rejections()
      assert.deepEqual(rows2.map((r) => [r.label_norm, r.reason]), rows1.map((r) => [r.label_norm, r.reason]),
        'the rebuild made new rejection rows')
      assert.deepEqual(rows2.map((r) => r.seen_count), [2, 2], 'seen_count counts calls')
    })
  })

  test('the function holds the feeder to its claim, as F-22 does for projections', async () => {
    await inTx(async () => {
      await cap(5)
      await cap(5, TENANT_B)
      const r = await as('bob_feeder', 'SELECT bob.topic_register_proposed($1, $2)', [TENANT_B, 'Ajeno'], TENANT_A)
      assert.equal(r.error?.code, '42501', r.error?.message ?? 'another organization registered under A\'s claim')
      const none = await as('bob_feeder', 'SELECT bob.topic_register_proposed($1, $2)', [TENANT_A, 'Sin claim'], null)
      assert.equal(none.error?.code, '42501', none.error?.message ?? 'registered with no claim')
      assert.deepEqual(await owner('SELECT label FROM bob.topics WHERE org_id = ANY($1)', [[TENANT_A, TENANT_B]]), [])
    })
  })

  // M1 of the review of 7ce2c95: one bad drone label must not abort the
  // tenant's batch, nor every rebuild after it. The length is measured after
  // the fold.
  async function labelInvalidFindings() {
    const out = []
    await cap(5)
    for (const l of ['   ', 'x'.repeat(121), null]) {
      const r = await as('bob_feeder', 'SELECT bob.topic_register_proposed($1, $2) AS id', [TENANT_A, l])
      if (r.error) out.push(`${JSON.stringify(l)} raised ${r.error.code}`)
      else if (r.rows[0].id !== null) out.push(`${JSON.stringify(l)} got an id`)
    }
    const rows = (await rejections()).filter((r) => r.reason === 'label_invalid')
    if (rows.length !== 2) out.push(`${rows.length} label_invalid rows, not 2 (empty and too long)`)
    // 121 characters that fold to 3 are a valid label, stored folded of spaces.
    const spaced = 'a' + ' '.repeat(119) + 'b'
    const r = await as('bob_feeder', 'SELECT bob.topic_register_proposed($1, $2) AS id', [TENANT_A, spaced])
    if (r.error || !r.rows[0].id) out.push(`a label of 121 that folds to 3 was refused: ${r.error?.code ?? 'NULL'}`)
    else {
      const [t] = await owner('SELECT label FROM bob.topics WHERE id = $1', [r.rows[0].id])
      if (t.label !== 'a b') out.push(`stored as ${JSON.stringify(t.label)}`)
    }
    return out
  }

  test('M1 · an empty or too long label is a label_invalid row, never an error; length after the fold', async () => {
    await inTx(async () => assert.deepEqual(await labelInvalidFindings(), []))
    // Planted: the version that raised 22023, as 7ce2c95 did.
    await inTx(async () => {
      await db.query(`CREATE OR REPLACE FUNCTION bob.topic_register_proposed(p_org uuid, p_label text)
        RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
        BEGIN
          IF pg_catalog.length(bob.topic_label_norm(p_label)) BETWEEN 1 AND 120
             AND pg_catalog.length(p_label) <= 120 THEN RETURN NULL; END IF;
          RAISE EXCEPTION 'a label is 1 to 120 characters' USING ERRCODE = 'invalid_parameter_value';
        END $$`)
      const found = await labelInvalidFindings()
      assert.ok(found.some((f) => /raised 22023/.test(f)), `the planted error was not seen: ${found}`)
      assert.ok(found.some((f) => /121 that folds to 3/.test(f)), `the raw length was not seen: ${found}`)
    })
  })

  test('G11 · two sessions registering at once do not pass the cap', async () => {
    const s1 = await connectAs('bob_feeder')
    const s2 = await connectAs('bob_feeder')
    const claim = (s) => s.query('SELECT set_config($1, $2, true)', ['request.jwt.claims', JSON.stringify({ org_id: TENANT_A })])
    try {
      await cap(1)
      await s1.query('BEGIN'); await claim(s1)
      await s2.query('BEGIN'); await claim(s2)
      const { rows: [{ id: first }] } = await s1.query('SELECT bob.topic_register_proposed($1, $2) AS id', [TENANT_A, 'Primero'])
      assert.ok(first)
      let settled = false
      const second = s2.query('SELECT bob.topic_register_proposed($1, $2) AS id', [TENANT_A, 'Segundo'])
        .then((r) => { settled = true; return r.rows[0].id })
      await new Promise((r) => setTimeout(r, 500))
      assert.equal(settled, false, 'the second session did not wait for the first')
      await s1.query('COMMIT')
      assert.equal(await second, null, 'the second session passed the cap')
      await s2.query('COMMIT')
      const [{ n }] = await owner(`SELECT count(*)::int AS n FROM bob.topics WHERE org_id = $1 AND state = 'proposed'`, [TENANT_A])
      assert.equal(n, 1)
    } finally {
      await s1.query('ROLLBACK').catch(() => {})
      await s2.query('ROLLBACK').catch(() => {})
      await s1.end(); await s2.end()
      await db.query('SELECT bob.topic_registry_offboard($1)', [TENANT_A])
    }
  })
})

describe('§9 · permissions', () => {
  test('G12 · bob_feeder writes nothing directly; the function is a definer with a pinned search_path', async () => {
    await inTx(async () => {
      for (const t of await topicTables()) {
        const r = await as('bob_feeder', `SELECT 1 FROM ${t} LIMIT 1`)
        assert.equal(r.error?.code, '42501', `bob_feeder reads ${t}`)
      }
      assert.equal(await code('bob_feeder', `INSERT INTO bob.topics (org_id, label, origin, state)
        VALUES ($1, 'Directo', 'drone', 'proposed')`, [TENANT_A]), '42501')
      assert.equal(await code('bob_feeder', `INSERT INTO bob.topic_rejections (org_id, label_norm, reason)
        VALUES ($1, 'directo', 'cap_reached')`, [TENANT_A]), '42501')
    })
    const [f] = await owner(`
      SELECT p.prosecdef, p.proconfig FROM pg_proc p
       WHERE p.oid = 'bob.topic_register_proposed(uuid,text)'::regprocedure`)
    assert.equal(f.prosecdef, true)
    assert.ok((f.proconfig ?? []).some((c) => /^search_path=(""|pg_catalog)$/.test(c)), `search_path: ${f.proconfig}`)
  })

  test('G12 · only bob_feeder executes it, among every role that is not its owner (discovered)', async () => {
    const sig = 'bob.topic_register_proposed(uuid,text)'
    assert.deepEqual(await executors(sig), ['bob_feeder'])
    assert.equal((await owner(`SELECT has_function_privilege('public', $1::regprocedure, 'EXECUTE') AS x`, [sig]))[0].x, false)
    await inTx(async () => {
      await db.query(`GRANT EXECUTE ON FUNCTION ${sig} TO bob_app`)
      assert.deepEqual(await executors(sig), ['bob_app', 'bob_feeder'], 'the guard does not see a planted EXECUTE')
    })
  })

  test('P2 a · the registry adds one definer and no other: every other function on these tables runs as its caller', async () => {
    const rows = await owner(`
      SELECT 'bob.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS fn FROM pg_proc p
       WHERE p.pronamespace = 'bob'::regnamespace AND p.prosecdef AND p.proname LIKE 'topic%'
       ORDER BY 1`)
    assert.deepEqual(rows.map((r) => r.fn), ['bob.topic_register_proposed(p_org uuid, p_label text)'])
    // Triggers on the topic tables, whatever their function is called.
    const trig = await owner(`
      SELECT t.tgrelid::regclass::text || ' ' || p.proname AS t FROM pg_trigger t
        JOIN pg_proc p ON p.oid = t.tgfoid
       WHERE NOT t.tgisinternal AND p.prosecdef
         AND t.tgrelid IN (SELECT c.oid FROM pg_class c WHERE c.relnamespace = 'bob'::regnamespace AND c.relname LIKE 'topic%')`)
    assert.deepEqual(trig, [])
  })

  test('G6 · no running role holds DELETE or TRUNCATE on any table of the registry (discovered)', async () => {
    const find = async () => {
      const out = []
      for (const t of await topicTables()) {
        for (const r of await otherRoles('SELECT relowner FROM pg_class WHERE oid = $1::regclass', [t])) {
          const [{ d, x }] = await owner(`SELECT has_table_privilege($1, $2::regclass, 'DELETE') AS d,
            has_table_privilege($1, $2::regclass, 'TRUNCATE') AS x`, [r, t])
          if (d || x) out.push(`${r} ${t}${d ? ' DELETE' : ''}${x ? ' TRUNCATE' : ''}`)
        }
      }
      return out
    }
    assert.deepEqual(await find(), [])
    await inTx(async () => {
      await db.query('GRANT DELETE ON bob.topic_aliases TO bob_app')
      assert.deepEqual(await find(), ['bob_app bob.topic_aliases DELETE'], 'the guard does not see a planted DELETE')
    })
  })

  test('G13 · bob_ai_ro holds nothing here, and no v_ai_* view depends on any of it', async () => {
    const find = async () => {
      const tables = await topicTables()
      const out = []
      for (const t of tables) {
        const [{ any }] = await owner(`SELECT has_table_privilege('bob_ai_ro', $1::regclass,
          'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') AS any`, [t])
        if (any) out.push(`bob_ai_ro on ${t}`)
      }
      const views = await owner(`
        SELECT DISTINCT v.relname || ' bob.' || r.relname AS x
          FROM pg_rewrite w JOIN pg_class v ON v.oid = w.ev_class
          JOIN pg_depend d ON d.objid = w.oid AND d.classid = 'pg_rewrite'::regclass
                          AND d.refclassid = 'pg_class'::regclass
          JOIN pg_class r ON r.oid = d.refobjid
         WHERE v.relname LIKE 'v\\_ai\\_%' AND d.refobjid = ANY($1::regclass[])`, [tables])
      out.push(...views.map((v) => v.x))
      const [{ x }] = await owner(`SELECT has_function_privilege('bob_ai_ro', 'bob.topic_register_proposed(uuid,text)', 'EXECUTE') AS x`)
      if (x) out.push('bob_ai_ro executes topic_register_proposed')
      return out
    }
    assert.deepEqual(await find(), [])
    await inTx(async () => {
      await db.query('CREATE VIEW bob.v_ai_topics_probe AS SELECT org_id, id FROM bob.topics')
      assert.deepEqual(await find(), ['v_ai_topics_probe bob.topics'], 'the guard does not see a v_ai_ view on topics')
    })
  })

  test('G9 · no function in bob catches foreign_key_violation to carry on (bodies in pg_proc)', async () => {
    const find = () => owner(`
      SELECT 'bob.' || p.proname AS fn FROM pg_proc p
       WHERE p.pronamespace = 'bob'::regnamespace
         AND p.prosrc ~* '\\mWHEN\\s+(\\w+\\s+OR\\s+|SQLSTATE\\s+''\\w+''\\s+OR\\s+)*(foreign_key_violation|SQLSTATE\\s+''23503'')' ORDER BY 1`)
    assert.deepEqual(await find(), [])
    await inTx(async () => {
      await db.query(`CREATE FUNCTION bob.g9_probe() RETURNS void LANGUAGE plpgsql AS $$
        BEGIN NULL; EXCEPTION WHEN foreign_key_violation THEN NULL; END $$`)
      await db.query(`CREATE FUNCTION bob.g9_probe_state() RETURNS void LANGUAGE plpgsql AS $$
        BEGIN NULL; EXCEPTION WHEN unique_violation OR SQLSTATE '23503' THEN NULL; END $$`)
      // Raising 23503 is not catching it (D55's switch trigger does this): the guard must not report it.
      await db.query(`CREATE FUNCTION bob.g9_raises() RETURNS void LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'no such channel' USING ERRCODE = '23503'; END $$`)
      assert.deepEqual((await find()).map((r) => r.fn), ['bob.g9_probe', 'bob.g9_probe_state'])
    })
  })

  test('G14 (P3 b) · nothing but the registry and the projections can point at a topic, so no threshold admits one', async () => {
    const rows = await owner(`
      SELECT format('%I.%I', n.nspname, r.relname) AS t FROM pg_constraint c
        JOIN pg_class r ON r.oid = c.conrelid JOIN pg_namespace n ON n.oid = r.relnamespace
       WHERE c.contype = 'f' AND c.confrelid = 'bob.topics'::regclass ORDER BY 1`)
    const other = rows.map((r) => r.t).filter((t) => !/^bob\.(topic_|proj_)/.test(t))
    assert.deepEqual(other, [])
    assert.ok(rows.some((r) => r.t === 'bob.topic_aliases'), 'the discovery found nothing')
  })

  test('topic_config: bob_app reads, inserts and updates its own; no DELETE; a member reads', async () => {
    await inTx(async () => {
      assert.equal(await code('bob_app', `INSERT INTO bob.topic_config (org_id, proposed_cap, term_min_count) VALUES ($1, 3, 2)`, [TENANT_A]), null)
      assert.equal(await code('bob_app', `UPDATE bob.topic_config SET proposed_cap = 4, term_min_count = 3 WHERE org_id = $1`, [TENANT_A]), null)
      assert.equal(await code('bob_app', `DELETE FROM bob.topic_config WHERE org_id = $1`, [TENANT_A]), '42501')
      assert.equal(await code('bob_app', `INSERT INTO bob.topic_config (org_id, proposed_cap) VALUES ($1, 3)`, [TENANT_B]), '42501')
      const seen = await ok('authenticated', 'SELECT proposed_cap, term_min_count FROM bob.topic_config')
      assert.deepEqual(seen, [{ proposed_cap: 4, term_min_count: 3 }])
    })
  })
})

describe('P11 · the term minimum: one place, 5 (Henry, 29 Nov)', () => {
  test('topic_config.term_min_count: its default is 5, NULL stays allowed, at least 1', async () => {
    const [c] = await owner(`SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_schema = 'bob' AND table_name = 'topic_config' AND column_name = 'term_min_count'`)
    assert.deepEqual(c, { column_default: '5', is_nullable: 'YES' })
    await inTx(async () => {
      assert.equal(await code('bob_app', `INSERT INTO bob.topic_config (org_id, term_min_count) VALUES ($1, 0)`, [TENANT_A]), '23514')
      assert.equal(await code('bob_app', `INSERT INTO bob.topic_config (org_id, proposed_cap) VALUES ($1, 2)`, [TENANT_A]), null)
      const [r] = await owner('SELECT term_min_count FROM bob.topic_config WHERE org_id = $1', [TENANT_A])
      assert.equal(r.term_min_count, 5, 'a row written without it does not carry 5')
      assert.equal(await code('bob_app', `UPDATE bob.topic_config SET term_min_count = NULL WHERE org_id = $1`, [TENANT_A]), null,
        'NULL is still a way to declare no minimum')
    })
  })

  test('with the minimum the box holds, a term of 4 is not written and a term of 5 is', async () => {
    await inTx(async () => {
      await ok('bob_app', `INSERT INTO bob.topic_config (org_id) VALUES ($1)`, [TENANT_A])
      const [{ term_min_count: min }] = await ok('bob_app', 'SELECT term_min_count FROM bob.topic_config')
      assert.equal(min, 5)
      const r = termsToWrite([{ term: 'Cuatro', count: 4 }, { term: 'Cinco', count: 3 }, { term: 'cinco', count: 2 }], min)
      assert.deepEqual(r.write, [{ term: 'cinco', event_count: 5 }])
      assert.equal(r.discarded.below_min_count, 1)
      // An organization with no row has declared nothing, and writes nothing.
      const none = await ok('bob_app', 'SELECT term_min_count FROM bob.topic_config', [], TENANT_B)
      assert.deepEqual(none, [])
      assert.deepEqual(termsToWrite([{ term: 'Cinco', count: 50 }], none[0]?.term_min_count ?? null).write, [])
    })
  })
})

describe('P12 · retention and offboarding, as the owner', () => {
  test('the prune and the offboarding run as their owner only: no other role executes them', async () => {
    const sigs = ['bob.topic_rejections_prune()', 'bob.topic_registry_offboard(uuid)']
    for (const sig of sigs) {
      const [{ d }] = await owner('SELECT prosecdef AS d FROM pg_proc WHERE oid = $1::regprocedure', [sig])
      assert.equal(d, false, `${sig} is a definer`)
      assert.deepEqual(await executors(sig), [], sig)
    }
    await inTx(async () => {
      await db.query(`GRANT EXECUTE ON FUNCTION ${sigs[1]} TO bob_app`)
      assert.deepEqual(await executors(sigs[1]), ['bob_app'], 'the guard does not see a planted EXECUTE')
    })
  })

  test('the prune removes rejections last seen more than 13 months ago, and nothing else', async () => {
    await inTx(async () => {
      await owner(`INSERT INTO bob.topic_rejections (org_id, label_norm, reason, last_seen_at) VALUES
        ($1, 'vieja', 'cap_reached', now() - interval '13 months 1 day'),
        ($1, 'reciente', 'cap_reached', now() - interval '12 months')`, [TENANT_A])
      const [{ n }] = await owner('SELECT bob.topic_rejections_prune() AS n')
      assert.equal(Number(n), 1)
      assert.deepEqual((await rejections()).map((r) => r.label_norm), ['reciente'])
    })
  })

  test('the offboarding removes one organization\'s registry, config and rejections, and leaves the other\'s', async () => {
    await inTx(async () => {
      for (const org of [TENANT_A, TENANT_B]) {
        await cap(0, org)
        const t = await personTopic('Tema', org)
        await ok('bob_app', `INSERT INTO bob.topic_aliases (org_id, topic_id, alias, exact) VALUES ($1, $2, 'alias', false)`, [org, t], org)
        await register('Rechazada', org)
      }
      await owner('SELECT bob.topic_registry_offboard($1)', [TENANT_A])
      for (const t of await topicTables()) {
        const [{ a, b }] = await owner(`SELECT count(*) FILTER (WHERE org_id = $1)::int AS a,
          count(*) FILTER (WHERE org_id = $2)::int AS b FROM ${t}`, [TENANT_A, TENANT_B])
        assert.equal(a, 0, `${t}: tenant A left`)
        assert.ok(b > 0, `${t}: tenant B lost its rows`)
      }
    })
  })

  test('organizations does not cascade into the registry', async () => {
    const rows = await owner(`
      SELECT r.relname AS t, c.confdeltype FROM pg_constraint c
        JOIN pg_class r ON r.oid = c.conrelid
       WHERE c.contype = 'f' AND c.confrelid = 'bob.organizations'::regclass
         AND r.relnamespace = 'bob'::regnamespace AND r.relname LIKE 'topic%' ORDER BY 1`)
    assert.ok(rows.length >= 3, `found ${rows.length}`)
    assert.deepEqual(rows.filter((r) => r.confdeltype !== 'a').map((r) => r.t), [])
  })
})

describe('P6 · three capabilities, declared', () => {
  test('channel_capabilities accepts topics_conversation, topics_turn and terms', async () => {
    await inTx(async () => {
      for (const c of ['topics_conversation', 'topics_turn', 'terms']) {
        assert.equal(await code('bob_app', `INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
          VALUES ($1, $2, $3)`, [TENANT_A, WHATSAPP_A, c]), null, c)
      }
      assert.equal(await code('bob_app', `INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'topics')`, [TENANT_A, WHATSAPP_A]), '23514')
    })
  })
})
