// How the service fixes the tenant and runs one query · docs/bobee-inference.md §5.
//
// Every query runs in its own explicit READ ONLY transaction, never in
// autocommit: a set_config(…, true) outside a BEGIN ends with its statement.
// Inside it, the singular claim is emptied and the plural one is fixed local,
// sealed with bob.ai_tx_seal() (§6). Then the claim is read back, and the
// query of the catalog runs only if it carries the token's org_id and this
// transaction's seal, with the singular empty (BS-1).
//
// One transaction, one tenant. On any failure the transaction is rolled back
// and the connection is thrown away instead of going back to the pool, so
// whatever a failed request left on it reaches no one else.
//
// The claim is built by the base (json_build_object over a uuid), never as
// text in Node: a claim that is not JSON makes bob.ai_org() raise instead of
// giving NULL (T-1), and the service cannot write one. If one were there, the
// read-back refuses it, and the error that leaves here is a code, never
// Postgres's text.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// §3: the query's statement_timeout. A test may give a longer one; the box
// runs with this.
export const TIMEOUT_MS = 2000

export const esUuid = (v) => typeof v === 'string' && UUID.test(v)

// An error with only a code. `motivo` is what the logs carry: 'claim' when the
// read-back refused the claim, 'base' for anything Postgres said.
export class ErrorConsulta extends Error {
  constructor(motivo) {
    super(`consulta abortada: ${motivo}`)
    this.motivo = motivo
  }
}

// The claim of §5, the singular emptied, the plural local and sealed.
export async function fijarClaim(client, orgId) {
  await client.query(`SELECT set_config('request.jwt.claim', '', true)`)
  await client.query(`SELECT set_config('request.jwt.claims',
    json_build_object('org_id', $1::uuid, 'bob_tx', bob.ai_tx_seal())::text, true)`, [orgId])
}

// Read the claim back as the base will read it. Throws unless it is the
// token's tenant under this transaction's seal.
async function leerDeVuelta(client, orgId) {
  const { rows } = await client.query(`SELECT current_setting('request.jwt.claims', true) AS plural,
         current_setting('request.jwt.claim', true) AS singular,
         bob.ai_tx_seal() AS sello`)
  const { plural, singular, sello } = rows[0]
  if (singular) throw new ErrorConsulta('claim')
  let claims
  try { claims = JSON.parse(plural) } catch { throw new ErrorConsulta('claim') }
  if (claims === null || typeof claims !== 'object' ||
      typeof claims.org_id !== 'string' || claims.org_id.toLowerCase() !== orgId.toLowerCase() ||
      claims.bob_tx !== sello) {
    throw new ErrorConsulta('claim')
  }
}

// Run one catalog query for one tenant. `orgId` is the validated token's,
// never a value from the request body or the model. `opciones.timeoutMs`
// replaces TIMEOUT_MS. `opciones.fijarClaim` is a seam for the suite's sabotage
// of BS-1; production code never passes it.
export async function correrEnTenant(pool, orgId, sql, args, opciones = {}) {
  if (!esUuid(orgId)) throw new ErrorConsulta('org_id')
  const fijar = opciones.fijarClaim || fijarClaim
  const timeout = opciones.timeoutMs ?? TIMEOUT_MS
  if (!Number.isInteger(timeout) || timeout <= 0) throw new ErrorConsulta('timeout')
  const client = await pool.connect()
  let roto = false
  try {
    await client.query('BEGIN READ ONLY')
    await client.query(`SELECT set_config('statement_timeout', $1, true)`, [`${timeout}ms`])
    await fijar(client, orgId)
    await leerDeVuelta(client, orgId)
    const { rows } = await client.query(sql, args)
    await client.query('COMMIT')
    return rows
  } catch (e) {
    roto = true
    await client.query('ROLLBACK').catch(() => {})
    throw e instanceof ErrorConsulta ? e : new ErrorConsulta('base')
  } finally {
    // release(true) destroys the connection instead of pooling it.
    client.release(roto)
  }
}
