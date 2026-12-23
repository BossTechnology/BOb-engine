// Who asks, from the box's GoTrue (BQ-4).
//
// GoTrue checks the token; its payload is read only after that. The organization
// is the token's `org_id`. A box has one organization and its GoTrue does not put
// it in the token (F-116), so there it is the box's own, BOB_ORG_ID, the same
// variable bob-web runs with. When both exist they must agree. The body of the
// request never has a say.

import { pedir, ErrorBorde } from './pedir.mjs'
import { esUuid } from '../consulta.mjs'

export const PLAZO_GOTRUE_MS = 3_000
export const MAX_TOKEN = 8_192

// A JWT and nothing else: the value travels in a header.
const FORMA_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

export function crearVerificador({ url, orgDeLaCaja = null, plazoMs = PLAZO_GOTRUE_MS }) {
  if (orgDeLaCaja !== null && !esUuid(orgDeLaCaja)) throw new Error('BOB_ORG_ID is not a uuid')
  const caja = orgDeLaCaja?.toLowerCase() ?? null

  return async function verificarToken(token) {
    if (typeof token !== 'string' || token.length > MAX_TOKEN || !FORMA_TOKEN.test(token)) throw new ErrorBorde('token')
    const { estado, json } = await pedir(`${url}/user`, {
      cabeceras: { authorization: `Bearer ${token}` }, plazoMs, maxBytes: 65_536,
    })
    if (estado !== 200 || !esUuid(json?.id)) throw new ErrorBorde('token')

    let claims
    try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) } catch { throw new ErrorBorde('token') }
    const delToken = claims?.org_id ?? null
    if (delToken !== null && !esUuid(delToken)) throw new ErrorBorde('token')
    if (delToken !== null && caja !== null && delToken.toLowerCase() !== caja) throw new ErrorBorde('token')
    const org = delToken ?? caja
    if (org === null) throw new ErrorBorde('token')
    return { org_id: org.toLowerCase(), sub: json.id }
  }
}
