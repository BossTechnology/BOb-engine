// Slice 4 · the sentiment producer, against docs/slice-4-sentiment-producer.md.
//
// SP-11 · the two keys (§4.3, SQ-4). The relay sends a channel's turns only
// when relay.conf switches it on and bob_app declares orga_conversation for
// it. The second key reaches the relay through one definer view,
// bob.v_feeder_orga_channels, readable by bob_feeder alone, on F-21's pattern.
//
// Everything that creates something does so inside a transaction and rolls
// back, so no row or grant outlives the test that made it.

import { test, before, after, describe } from 'node:test'
import assert from 'node:assert/strict'
import { connect, loadFixture, TENANT_A, TENANT_B } from './helpers/db.mjs'

let db

before(async () => {
  db = await connect()
  await loadFixture(db)
})
after(async () => { await db?.end() })

const CHANNEL_A = 'aaaaaaaa-2222-4000-8000-000000000001'   // WhatsApp, tenant A
const CHANNEL_B = 'bbbbbbbb-2222-4000-8000-000000000002'   // Voice, tenant B
const VIEW = 'bob.v_feeder_orga_channels'

async function inTx(fn) {
  await db.query('BEGIN')
  try { return await fn() } finally { await db.query('ROLLBACK') }
}

// Become a role inside the caller's transaction; membership rolls back.
async function becomeRole(role) {
  await db.query(`GRANT ${role} TO current_user`)
  await db.query(`SET LOCAL ROLE ${role}`)
}

// Run `sql` and return the SQLSTATE it raised, or null, inside a savepoint.
async function refusal(sql, params = []) {
  await db.query('SAVEPOINT probe')
  try {
    await db.query(sql, params)
    await db.query('RELEASE SAVEPOINT probe')
    return null
  } catch (e) {
    await db.query('ROLLBACK TO SAVEPOINT probe')
    return e.code || e.message
  }
}

describe('SP-11 · the view of the two keys', () => {
  test('bob_feeder reads the orga_conversation channels of both tenants, and nothing else', async () => {
    await inTx(async () => {
      // Tenant A declares the label on its channel; tenant B declares it too.
      // A second capability on channel A must not add a row.
      await db.query(`
        INSERT INTO bob.channel_capabilities (org_id, channel_id, capability) VALUES
          ($1, $2, 'orga_conversation'), ($1, $2, 'meca_rum'),
          ($3, $4, 'orga_conversation')`, [TENANT_A, CHANNEL_A, TENANT_B, CHANNEL_B])

      await becomeRole('bob_feeder')
      const { rows, fields } = await db.query(
        `SELECT org_id::text, channel_id::text FROM ${VIEW}
          WHERE org_id IN ($1, $2) ORDER BY org_id`, [TENANT_A, TENANT_B])
      assert.deepEqual(fields.map((f) => f.name), ['org_id', 'channel_id'])
      assert.deepEqual(rows, [
        { org_id: TENANT_A, channel_id: CHANNEL_A },
        { org_id: TENANT_B, channel_id: CHANNEL_B },
      ])

      const cols = Object.keys((await db.query(`SELECT * FROM ${VIEW} LIMIT 1`)).rows[0])
      assert.deepEqual(cols, ['org_id', 'channel_id'])
    })
  })

  test('when bob_app withdraws orga_conversation, the channel leaves the view', async () => {
    await inTx(async () => {
      await db.query(`
        INSERT INTO bob.channel_capabilities (org_id, channel_id, capability)
        VALUES ($1, $2, 'meca_rum')`, [TENANT_A, CHANNEL_A])
      await becomeRole('bob_feeder')
      const { rows } = await db.query(`SELECT 1 FROM ${VIEW} WHERE channel_id = $1`, [CHANNEL_A])
      assert.equal(rows.length, 0)
    })
  })

  test('bob_feeder still cannot read channel_capabilities (F-21)', async () => {
    await inTx(async () => {
      await becomeRole('bob_feeder')
      assert.equal(await refusal('SELECT 1 FROM bob.channel_capabilities LIMIT 1'), '42501')
    })
  })

  test('it is a definer view, and no other role holds a privilege on it', async () => {
    const { rows: [view] } = await db.query(`
      SELECT c.relkind, coalesce(c.reloptions, '{}') AS options
        FROM pg_class c WHERE c.oid = $1::regclass`, [VIEW])
    assert.equal(view.relkind, 'v')
    assert.ok(!view.options.includes('security_invoker=true'), 'the view must run as its owner')

    const { rows } = await db.query(`
      SELECT grantee, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'bob' AND table_name = 'v_feeder_orga_channels'
         AND grantee <> (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = $1::regclass)
       ORDER BY 1, 2`, [VIEW])
    assert.deepEqual(rows, [{ grantee: 'bob_feeder', privilege_type: 'SELECT' }])
  })

  test('PUBLIC, anon, authenticated, service_role, bob_app, bob_ai_ro and bob_evaluador do not read it', async () => {
    for (const role of ['anon', 'authenticated', 'service_role', 'bob_app', 'bob_ai_ro', 'bob_evaluador']) {
      await inTx(async () => {
        await becomeRole(role)
        assert.equal(await refusal(`SELECT 1 FROM ${VIEW} LIMIT 1`), '42501', `${role} reads the view`)
      })
    }
    const { rows } = await db.query(`
      SELECT has_table_privilege('public', $1::regclass, 'SELECT') AS public_reads`, [VIEW])
    assert.equal(rows[0].public_reads, false)
  })
})
