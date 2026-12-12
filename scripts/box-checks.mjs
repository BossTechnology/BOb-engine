// The read-only checks a box runs after its migration step (P5 §6.2, "How it
// is checked after"), and the queries the suite runs for the same guards
// (P5 §6.3). One module, so the box runs exactly the SQL that CI has seen
// fail.
//
// Every function here only reads the catalog or `organizations`. None of them
// writes, sets a role or loads a fixture: a customer box is never a test
// database (§6.2: "The full suite never runs against a company box").

// The three roles of Handoff §4.3 (P5 §3.1), and the fourth of ADR 0004
// (Henry, 9 Dec): bob_evaluador, the timer that runs bob.bob_evaluate. This is
// the set the guard expects, not the set it checks: the checked set is
// discovered from the catalog.
export const BOB_ROLES = ['bob_ai_ro', 'bob_app', 'bob_evaluador', 'bob_feeder']

// The fourth role is bounded (ADR 0004): USAGE on schema bob and EXECUTE on
// this one function, nothing else. evaluadorFindings asserts it.
export const EVALUADOR = 'bob_evaluador'
export const EVALUADOR_FUNCTION = 'bob.bob_evaluate(uuid)'

// Supabase's own roles. The roles that hold a privilege in `bob` are found, not
// listed; this list only says which of the found roles are not BOb's to answer
// for. It fails closed: a role missing from it is reported, never passed, so a
// Supabase release that adds a role shows up as a red check for a human to
// read, not as a hole. Postgres's predefined `pg_*` roles are left out by
// prefix, as everywhere else in the suite.
export const SUPABASE_ROLES = new Set([
  'anon', 'authenticated', 'authenticator', 'dashboard_user', 'pgbouncer',
  'postgres', 'service_role', 'supabase_admin', 'supabase_auth_admin',
  'supabase_etl_admin', 'supabase_functions_admin', 'supabase_privileged_role',
  'supabase_read_only_user', 'supabase_realtime_admin',
  'supabase_replication_admin', 'supabase_storage_admin',
])

// The extensions that may be installed in BOb's database, and nothing else
// (P5 §6.3, fail closed). Not a list of what is dangerous, which can never be
// complete (dblink, postgres_fdw, wrappers, an untrusted language each open a
// way out): a list of what is there when nothing was added.
//
// Where it comes from, not invented: `SELECT extname FROM pg_extension` after
// `supabase db reset --no-seed` of this chain, on the local stack's image
// `public.ecr.aws/supabase/postgres:15.19.0.002` (Supabase CLI 2.119.0),
// 2026-11-21. No migration in the chain creates an extension, so all five are
// the image's own. CI runs a full `supabase start` with CLI 2.120.0, and the
// suite asserts the same list there; an image that ships one more turns CI
// red, and the answer is a decision to add it here, not a silent pass.
export const APPROVED_EXTENSIONS = [
  'pg_stat_statements', 'pgcrypto', 'plpgsql', 'supabase_vault', 'uuid-ossp',
]

// The languages that run inside the server with no way out of it. Every other
// untrusted language (plpython3u, plperlu, …) can open a socket.
export const APPROVED_UNTRUSTED_LANGUAGES = ['c', 'internal']

// The extensions known to open a connection out (BZZ-3 Ruling 2). Used only to
// say who could call what on a box that fails; the guard itself does not read
// this list, so an extension missing from it is still caught.
export const EGRESS_EXTENSIONS = ['dblink', 'http', 'pg_net', 'postgres_fdw', 'wrappers']

// Every role that holds a privilege in schema `bob`, with what it holds it
// through. "Holds" means: owns, or is granted (directly, or as a member of a
// role that is, inheriting or not) a privilege on the schema itself, on any
// relation, column, sequence or function in it, or through a default privilege
// set for it. PUBLIC is not a role and is left out here; F-19's PUBLIC checks
// cover it.
export async function rolesWithPrivilegeInBob(client, schema = 'bob') {
  const { rows } = await client.query(`
    WITH s AS (SELECT oid FROM pg_namespace WHERE nspname = $1),
    holder AS (
      SELECT n.nspowner AS owner, (aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner)))).grantee
        FROM pg_namespace n JOIN s ON s.oid = n.oid
      UNION ALL
      SELECT c.relowner, (aclexplode(coalesce(c.relacl, acldefault(
               (CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END)::"char", c.relowner)))).grantee
        FROM pg_class c JOIN s ON s.oid = c.relnamespace
      UNION ALL
      SELECT c.relowner, (aclexplode(a.attacl)).grantee
        FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
        JOIN s ON s.oid = c.relnamespace
       WHERE a.attacl IS NOT NULL
      UNION ALL
      SELECT p.proowner, (aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))).grantee
        FROM pg_proc p JOIN s ON s.oid = p.pronamespace
      UNION ALL
      SELECT d.defaclrole, (aclexplode(d.defaclacl)).grantee
        FROM pg_default_acl d JOIN s ON s.oid = d.defaclnamespace
    ),
    grantee AS (
      SELECT grantee AS oid FROM holder WHERE grantee <> 0
      UNION SELECT owner FROM holder
    )
    SELECT r.rolname, r.rolcanlogin AS login, r.rolsuper AS superuser,
           r.rolbypassrls AS bypassrls,
           array_agg(DISTINCT g.oid::regrole::text ORDER BY g.oid::regrole::text) AS through
      FROM pg_roles r
      JOIN grantee g ON pg_has_role(r.oid, g.oid, 'MEMBER')
     WHERE r.rolname NOT LIKE 'pg\\_%'
     GROUP BY r.rolname, r.rolcanlogin, r.rolsuper, r.rolbypassrls
     ORDER BY r.rolname`, [schema])
  if (rows.length === 0) {
    // Every database holding `bob` has at least its owner. Nothing found means
    // the schema is missing or the query is wrong, never "no role".
    throw new Error(`no role holds anything in schema ${schema}: is it there?`)
  }
  return rows
}

// Guard "four roles, no more" (P5 §6.3, three until ADR 0004). Returns
// findings; empty is green. It includes evaluadorFindings, so the box check
// sees the fourth role's bound too.
export async function bobRolesFindings(client) {
  const findings = []
  const found = await rolesWithPrivilegeInBob(client)
  const ours = found.filter((r) => !SUPABASE_ROLES.has(r.rolname))
  const names = ours.map((r) => r.rolname)
  for (const r of ours) {
    if (!BOB_ROLES.includes(r.rolname)) {
      findings.push(`${r.rolname}${r.login ? ' (LOGIN)' : ''} holds a privilege in bob through ${r.through.join(', ')}`)
    }
  }
  for (const role of BOB_ROLES) {
    if (!names.includes(role)) findings.push(`${role} holds nothing in bob, or does not exist`)
  }

  // P5 §3.2: every one of the three is NOSUPERUSER NOBYPASSRLS NOCREATEDB
  // NOCREATEROLE, and none can become a role that is not. Read from pg_roles,
  // not from the found set, so a role that lost every grant is still checked.
  const { rows: attrs } = await client.query(`
    SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole,
           ARRAY(SELECT o.rolname FROM pg_roles o
                  WHERE o.oid <> r.oid AND pg_has_role(r.oid, o.oid, 'MEMBER')
                  ORDER BY 1)::text[] AS can_become
      FROM pg_roles r WHERE r.rolname = ANY($1) ORDER BY 1`, [BOB_ROLES])
  for (const a of attrs) {
    for (const [col, word] of [['rolsuper', 'SUPERUSER'], ['rolbypassrls', 'BYPASSRLS'],
      ['rolcreatedb', 'CREATEDB'], ['rolcreaterole', 'CREATEROLE']]) {
      if (a[col]) findings.push(`${a.rolname} is ${word}`)
    }
    // A member of another role can SET ROLE to it. Any membership is a way out
    // of the grant matrix, whether the other role is privileged or not.
    for (const other of a.can_become) findings.push(`${a.rolname} can become ${other}`)
  }
  // A finding both guards make (a membership of bob_evaluador) is said once.
  return [...new Set([...findings, ...await evaluadorFindings(client)])]
}

// ADR 0004 · bob_evaluador holds USAGE on schema bob and EXECUTE on
// bob.bob_evaluate(uuid), each without grant option, and nothing else; and no
// other role can execute any bob_evaluate* function. Returns findings; empty
// is green.
//
// "Nothing else" is discovered, not listed: every object the role owns, holds
// a privilege on (a column included) or is named in by a policy or a default
// privilege is in pg_shdepend, for this database and for shared objects (a
// database, a tablespace). Then its attributes, its memberships and its role
// settings. Another database of the cluster is not read: the box check reads
// the database it connects to, and so does this.
//
// PUBLIC is not bob_evaluador: what PUBLIC holds, it holds for every role, and
// F-19's checks answer for it. Except on bob_evaluate*, where the effective
// privilege is read (has_function_privilege counts PUBLIC).
export async function evaluadorFindings(client) {
  const { rows: [r] } = await client.query(`
    SELECT oid, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, rolreplication, rolconnlimit
      FROM pg_roles WHERE rolname = $1`, [EVALUADOR])
  if (!r) return [`${EVALUADOR} does not exist: on a box the alta creates it (ADR 0004)`]
  const findings = []
  for (const [col, word] of [['rolsuper', 'SUPERUSER'], ['rolbypassrls', 'BYPASSRLS'],
    ['rolcreatedb', 'CREATEDB'], ['rolcreaterole', 'CREATEROLE'], ['rolreplication', 'REPLICATION']]) {
    if (r[col]) findings.push(`${EVALUADOR} is ${word}`)
  }
  if (r.rolconnlimit !== 1) findings.push(`${EVALUADOR} has connection limit ${r.rolconnlimit}, not 1`)

  const { rows: become } = await client.query(`
    SELECT pg_get_userbyid(roleid) AS other FROM pg_auth_members WHERE member = $1 ORDER BY 1`, [r.oid])
  for (const b of become) findings.push(`${EVALUADOR} can become ${b.other}`)

  const { rows: settings } = await client.query(`
    SELECT coalesce((SELECT datname FROM pg_database WHERE oid = s.setdatabase), 'every database') AS db,
           array_to_string(s.setconfig, ', ') AS config
      FROM pg_db_role_setting s WHERE s.setrole = $1 ORDER BY 1`, [r.oid])
  for (const s of settings) findings.push(`${EVALUADOR} has a role setting (${s.db}): ${s.config}`)

  const { rows: [fn] } = await client.query(`SELECT to_regprocedure($1)::oid AS oid`, [EVALUADOR_FUNCTION])
  if (!fn.oid) findings.push(`${EVALUADOR_FUNCTION} does not exist`)

  const { rows: deps } = await client.query(`
    SELECT d.deptype, d.objsubid, d.classid = 'pg_default_acl'::regclass AS default_acl,
           (SELECT type || ' ' || identity FROM pg_identify_object(d.classid, d.objid, d.objsubid)) AS what,
           (d.objsubid = 0 AND ((d.classid = 'pg_namespace'::regclass AND d.objid = to_regnamespace('bob'))
             OR (d.classid = 'pg_proc'::regclass AND d.objid = $2::oid))) AS expected
      FROM pg_shdepend d
     WHERE d.refclassid = 'pg_authid'::regclass AND d.refobjid = $1
       AND d.dbid IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
     ORDER BY 4`, [r.oid, fn.oid])
  for (const d of deps) {
    if (d.deptype === 'a' && d.expected) continue
    const how = { o: 'owns', a: 'holds a privilege on', r: 'is named in a policy:', i: 'holds an initial privilege on' }[d.deptype]
      ?? `depends (${d.deptype}) on`
    findings.push(`${EVALUADOR} ${how} ${d.what}${d.default_acl ? ' (a default privilege)' : ''}`)
  }

  // The two it must hold, exactly, and without grant option.
  const exact = async (label, sql, want) => {
    const { rows } = await client.query(sql, [r.oid, fn.oid])
    const held = rows.map((x) => x.privilege_type)
    if (!held.includes(want)) findings.push(`${EVALUADOR} lacks ${want} on ${label}`)
    for (const x of rows) {
      if (x.privilege_type !== want) findings.push(`${EVALUADOR} holds ${x.privilege_type} on ${label}`)
      else if (x.is_grantable) findings.push(`${EVALUADOR} holds ${want} on ${label} with grant option`)
    }
  }
  await exact('schema bob', `
    SELECT a.privilege_type, a.is_grantable FROM pg_namespace n, aclexplode(n.nspacl) a
     WHERE n.nspname = 'bob' AND a.grantee = $1 AND $2::oid IS DISTINCT FROM 0 ORDER BY 1`, 'USAGE')
  if (fn.oid) {
    await exact(EVALUADOR_FUNCTION, `
      SELECT a.privilege_type, a.is_grantable FROM pg_proc p, aclexplode(p.proacl) a
       WHERE p.oid = $2::oid AND a.grantee = $1 ORDER BY 1`, 'EXECUTE')
  }

  // Nobody else runs the evaluator (Slice 5 §9 for the application roles), and
  // bob_evaluador nothing but bob_evaluate(uuid): every bob_evaluate* function,
  // in any schema, against every role that is not a superuser, a pg_ built-in,
  // the function's owner or one who can act as the owner.
  const { rows: who } = await client.query(`
    SELECT r.rolname, format('%s.%s(%s)', n.nspname, p.proname, oidvectortypes(p.proargtypes)) AS fn
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      JOIN pg_roles r ON NOT r.rolsuper AND r.rolname NOT LIKE 'pg\\_%'
                     AND NOT pg_has_role(r.oid, p.proowner, 'USAGE')
     WHERE p.proname LIKE 'bob\\_evaluate%'
       AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
       AND NOT (r.oid = $1 AND p.oid = $2::oid)
     ORDER BY 1, 2`, [r.oid, fn.oid])
  for (const w of who) findings.push(`${w.rolname} can execute ${w.fn}`)
  return findings
}

// The functions of the egress extensions, wherever they are installed, and
// whether each of the three can EXECUTE them. has_function_privilege counts
// PUBLIC, which is the point: Postgres gives a new function to PUBLIC, and an
// extension that does not revoke it is executable by everyone.
export async function egressFunctions(client) {
  const { rows } = await client.query(`
    SELECT e.extname, n.nspname AS schema, p.oid::regprocedure::text AS fn,
           ARRAY(SELECT r FROM unnest($2::text[]) r
                  WHERE has_function_privilege(r, p.oid, 'EXECUTE')
                    AND has_schema_privilege(r, n.oid, 'USAGE')
                  ORDER BY 1) AS executable_by,
           ARRAY(SELECT r FROM unnest($2::text[]) r
                  WHERE has_function_privilege(r, p.oid, 'EXECUTE')
                  ORDER BY 1) AS execute_granted_to
      FROM pg_extension e
      JOIN pg_depend d ON d.refclassid = 'pg_extension'::regclass AND d.refobjid = e.oid
                      AND d.classid = 'pg_proc'::regclass AND d.deptype = 'e'
      JOIN pg_proc p ON p.oid = d.objid
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE e.extname = ANY($1)
     ORDER BY 1, 3`, [EGRESS_EXTENSIONS, BOB_ROLES])
  return rows
}

// Guard "no egress from the database" (P5 §6.3), fail closed. F-27 was
// closed by (c) (Henry, 2026-11-21) over pg_net and http; the review of PR #44
// found that naming two extensions leaves every other way out open. So it
// fails on:
//   - any installed extension outside APPROVED_EXTENSIONS, in any schema;
//   - any foreign server (pg_foreign_server), whatever wrapper made it;
//   - any untrusted language other than c and internal.
// Installing an egress extension hands EXECUTE on its functions to PUBLIC, so
// "not granted" never holds once installed; only "not there" does.
//
// The EXECUTE findings stay beside it, so a failing box says who could call
// what. Strict on purpose: EXECUTE alone is a finding, with or without USAGE
// on the schema, because USAGE is one GRANT away.
export async function egressFindings(client) {
  const installed = (await egressInstalled(client))
    .map((e) => `${e.extname} is installed (in ${e.schema}) and is not an approved extension; ` +
      'nothing outside APPROVED_EXTENSIONS may be (P5 §6.3, F-27)')
  const { rows: servers } = await client.query(`
    SELECT s.srvname, w.fdwname FROM pg_foreign_server s
      JOIN pg_foreign_data_wrapper w ON w.oid = s.srvfdw ORDER BY 1`)
  const { rows: languages } = await client.query(`
    SELECT lanname FROM pg_language
     WHERE NOT lanpltrusted AND lanname <> ALL($1) ORDER BY 1`, [APPROVED_UNTRUSTED_LANGUAGES])
  const executable = (await egressFunctions(client))
    .filter((f) => f.execute_granted_to.length > 0)
    .map((f) => `${f.fn} (${f.extname}, in ${f.schema}) executable by ${f.execute_granted_to.join(', ')}`)
  return [
    ...installed,
    ...servers.map((s) => `foreign server ${s.srvname} (${s.fdwname}) exists; it is a connection out`),
    ...languages.map((l) => `untrusted language ${l.lanname} is installed; it can open a connection out`),
    ...executable,
  ]
}

// The installed extensions outside APPROVED_EXTENSIONS, and where. The box
// check prints them, so a failure says what to look at.
export async function egressInstalled(client) {
  const { rows } = await client.query(`
    SELECT e.extname, n.nspname AS schema FROM pg_extension e
      JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname <> ALL($1) ORDER BY 1`, [APPROVED_EXTENSIONS])
  return rows
}

// Objection 3 of P5 §8, answered: one organization per customer box, and its
// slug is the box's `bzzz.tenant`. A box check, not a suite test: the suite's
// fixture holds two tenants on purpose.
export async function oneOrganizationFindings(client, boxTenant) {
  if (!boxTenant) return ['the box tenant (bzzz.tenant) was not given']
  const { rows } = await client.query(`
    SELECT format('%I.%I', n.nspname, c.relname) AS qualified
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = 'organizations' AND c.relkind IN ('r', 'p')
       AND n.nspname NOT LIKE 'pg\\_%'`)
  if (rows.length !== 1) return [`expected one organizations table, found ${rows.length}`]
  const { rows: orgs } = await client.query(
    `SELECT id::text, slug FROM ${rows[0].qualified} ORDER BY slug`)
  const findings = []
  if (orgs.length !== 1) {
    findings.push(`organizations holds ${orgs.length} rows, expected exactly 1`)
  }
  for (const o of orgs) {
    if (o.slug !== boxTenant) findings.push(`organization ${o.id} has slug ${o.slug}, the box tenant is ${boxTenant}`)
  }
  return findings
}

// P5 Q6 (a), review of PR #33: the feeder writes a row in
// bob.member_refs_runs per tenant per staging run. A tenant with no run, or
// whose newest run is older than `maxAgeHours`, is a warning: the ghost
// reconciliation would read zero staged refs and could not tell a stopped
// feeder from a quiet day. A warning, not a finding: a box just migrated has
// not run the feeder yet.
export async function stagingRunWarnings(client, { now = new Date(), maxAgeHours = 24 } = {}) {
  const { rows } = await client.query(`
    SELECT o.id::text AS org_id, o.slug, max(r.ran_at) AS last_run
      FROM bob.organizations o
      LEFT JOIN bob.member_refs_runs r ON r.org_id = o.id
     GROUP BY o.id, o.slug ORDER BY o.slug`)
  const bound = new Date(new Date(now).getTime() - maxAgeHours * 3_600_000)
  const warnings = []
  for (const r of rows) {
    if (!r.last_run) {
      warnings.push(`organization ${r.org_id} (${r.slug}) has no staging run in bob.member_refs_runs`)
    } else if (new Date(r.last_run) < bound) {
      warnings.push(`organization ${r.org_id} (${r.slug}): last staging run at ` +
        `${new Date(r.last_run).toISOString()}, older than ${maxAgeHours} h`)
    }
  }
  return warnings
}

// Slice 8 phase 1, A8: an intention the drain may not return stays queued,
// with no expiry, and is delivered late if its binding is enabled or verified
// again. Every queued intention older than `maxAgeHours` is a warning, with its
// binding and why the drain leaves it: a person sees it before it goes out
// days late. A warning, not a finding: the transmitter may only be behind.
export async function queuedIntentionWarnings(client, { now = new Date(), maxAgeHours = 1 } = {}) {
  const bound = new Date(new Date(now).getTime() - maxAgeHours * 3_600_000)
  const { rows } = await client.query(`
    SELECT q.id::text, q.org_id::text, q.autobotz_id::text, b.label, q.created_at,
           CASE WHEN q.mutative THEN 'admitted as mutative'
                WHEN b.mutative THEN 'binding now mutative'
                WHEN NOT b.enabled THEN 'binding disabled'
                WHEN public.bob_autobotz_state(b.verify_state, b.verified_at, $2::timestamptz)
                     IS DISTINCT FROM 'ok'
                  THEN 'binding ' || coalesce(public.bob_autobotz_state(b.verify_state,
                         b.verified_at, $2::timestamptz), 'unverified')
                ELSE 'not drained yet' END AS reason
      FROM bob.outbound_queue q
      JOIN bob.autobotz b ON b.id = q.autobotz_id AND b.org_id = q.org_id
     WHERE q.state = 'queued' AND q.created_at < $1
     ORDER BY q.created_at, q.id`, [bound, new Date(now)])
  return rows.map((r) => `intention ${r.id} (organization ${r.org_id}), binding ` +
    `${r.autobotz_id} (${r.label}): queued since ${new Date(r.created_at).toISOString()}, ${r.reason}`)
}

// Who can sign in. bob-web answers 403 to an account with no row in bob.users or
// with active = false, so an organization with no active user is a box nobody
// can enter. A warning, not a failure: a box that was just migrated has no users
// until the operator runs scripts/provision-user.mjs.
export async function activeUserFindings(client, boxTenant) {
  if (!boxTenant) return ['the box tenant (bzzz.tenant) was not given']
  const { rows: [r] } = await client.query(`
    SELECT count(*) FILTER (WHERE u.active)::int AS active, count(u.id)::int AS total
      FROM bob.organizations o LEFT JOIN bob.users u ON u.org_id = o.id
     WHERE o.slug = $1`, [boxTenant])
  if (r.active > 0) return []
  return [`bob.users has no active user for ${boxTenant} (${r.total} rows): nobody can ` +
    'sign in, bob-web answers 403. Provision one with scripts/provision-user.mjs']
}

// P5 §4.3 · the bob-alone restore. The procedure drops `bob` with CASCADE and
// restores `pg_dump -n bob`. Anything outside `bob` that depends on `bob` goes
// with the CASCADE and is not in the dump, so no object in `bob` may depend on
// it: the restore would need it before `bob`'s tables exist. Read from
// pg_depend, never from a list. A rule, default, trigger, policy or constraint
// counts as its table, and a table's row type as the table. Objects owned by an
// extension and the system schemas are left out; a plpgsql body records no
// dependency and runs in time, which is why it can sit outside.
export async function restoreCycleFindings(client, schema = 'bob') {
  const { rows } = await client.query(`
    WITH RECURSIVE
    raw AS (
      SELECT d.classid, d.objid, d.refclassid, d.refobjid
        FROM pg_depend d WHERE d.deptype = 'n'
    ),
    norm AS (
      SELECT o.cls AS src_cls, o.oid AS src_oid, r.cls AS dst_cls, r.oid AS dst_oid
        FROM raw
        CROSS JOIN LATERAL (SELECT * FROM (VALUES
          (CASE WHEN raw.classid IN ('pg_rewrite'::regclass, 'pg_attrdef'::regclass,
                                     'pg_trigger'::regclass, 'pg_policy'::regclass)
                  OR (raw.classid = 'pg_constraint'::regclass
                      AND (SELECT conrelid FROM pg_constraint WHERE oid = raw.objid) <> 0)
                THEN 'pg_class'::regclass ELSE raw.classid END,
           CASE raw.classid
             WHEN 'pg_rewrite'::regclass THEN (SELECT ev_class FROM pg_rewrite WHERE oid = raw.objid)
             WHEN 'pg_attrdef'::regclass THEN (SELECT adrelid FROM pg_attrdef WHERE oid = raw.objid)
             WHEN 'pg_trigger'::regclass THEN (SELECT tgrelid FROM pg_trigger WHERE oid = raw.objid)
             WHEN 'pg_policy'::regclass THEN (SELECT polrelid FROM pg_policy WHERE oid = raw.objid)
             WHEN 'pg_constraint'::regclass THEN coalesce(nullif(
               (SELECT conrelid FROM pg_constraint WHERE oid = raw.objid), 0), raw.objid)
             ELSE raw.objid END)) v(cls, oid)) o
        CROSS JOIN LATERAL (SELECT * FROM (VALUES
          (CASE WHEN raw.refclassid = 'pg_type'::regclass
                  AND (SELECT typrelid FROM pg_type WHERE oid = raw.refobjid) <> 0
                THEN 'pg_class'::regclass ELSE raw.refclassid END,
           CASE WHEN raw.refclassid = 'pg_type'::regclass
                  AND (SELECT typrelid FROM pg_type WHERE oid = raw.refobjid) <> 0
                THEN (SELECT typrelid FROM pg_type WHERE oid = raw.refobjid)
                ELSE raw.refobjid END)) v(cls, oid)) r
       WHERE (o.cls, o.oid) IS DISTINCT FROM (r.cls, r.oid)
    ),
    node AS (
      SELECT n.cls, n.oid,
             CASE n.cls
               WHEN 'pg_class'::regclass THEN (SELECT relnamespace FROM pg_class WHERE oid = n.oid)
               WHEN 'pg_proc'::regclass  THEN (SELECT pronamespace FROM pg_proc WHERE oid = n.oid)
               WHEN 'pg_type'::regclass  THEN (SELECT typnamespace FROM pg_type WHERE oid = n.oid)
             END AS nsp,
             EXISTS (SELECT 1 FROM pg_depend e
                      WHERE e.classid = n.cls AND e.objid = n.oid AND e.deptype = 'e') AS in_ext
        FROM (SELECT src_cls, src_oid FROM norm UNION SELECT dst_cls, dst_oid FROM norm) n(cls, oid)
    ),
    crossing AS (
      SELECT e.src_cls, e.src_oid, e.dst_cls, e.dst_oid
        FROM norm e
        JOIN node s ON (s.cls, s.oid) = (e.src_cls, e.src_oid)
        JOIN node d ON (d.cls, d.oid) = (e.dst_cls, e.dst_oid)
       WHERE s.nsp = $1::regnamespace
         AND d.nsp IS NOT NULL AND d.nsp <> $1::regnamespace
         AND d.nsp NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
         AND NOT d.in_ext
    ),
    reach(start_cls, start_oid, cls, oid) AS (
      SELECT DISTINCT dst_cls, dst_oid, dst_cls, dst_oid FROM crossing
      UNION
      SELECT r.start_cls, r.start_oid, e.dst_cls, e.dst_oid
        FROM reach r JOIN norm e ON (e.src_cls, e.src_oid) = (r.cls, r.oid)
    )
    SELECT DISTINCT (SELECT type || ' ' || identity FROM pg_identify_object(c.src_cls, c.src_oid, 0)) AS inside,
                    (SELECT type || ' ' || identity FROM pg_identify_object(c.dst_cls, c.dst_oid, 0)) AS outside
      FROM crossing c
     WHERE EXISTS (SELECT 1 FROM reach r JOIN node n ON (n.cls, n.oid) = (r.cls, r.oid)
                    WHERE (r.start_cls, r.start_oid) = (c.dst_cls, c.dst_oid)
                      AND n.nsp = $1::regnamespace)
     ORDER BY 1, 2`, [schema])
  return rows.map((r) => `${r.inside} depends on ${r.outside}, which depends on ${schema}: ` +
    `the ${schema}-alone restore cannot create it`)
}
