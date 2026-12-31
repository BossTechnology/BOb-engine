// The relay's port to the drone, over HTTPS with the `relay` client certificate ·
// docs/drone.md §3. The box opens every connection (ADR 0002).
//
// Whatever is not the answer of the contract is a throw, and crearRelay decides
// what that means: before sending, the source goes off by itself; after, the batch
// waits until its deadline. Nothing here is retried and nothing is logged.
//
// Built off: no entry point imports it.

import https from 'node:https'
import { ErrorBorde, esOrigen, pedir } from '../../inferencia/bordes/pedir.mjs'

export const PLAZO_VIAJE_MS = 10_000
export const MAX_RESPUESTA = 65_536
const LOTE = /^[A-Za-z0-9_-]{1,64}$/

export function crearDroneRelay({ url, ca, cert, key, plazoMs = PLAZO_VIAJE_MS }) {
  const u = new URL(url)
  if (!esOrigen(u, ['https:'])) throw new Error('the drone is an https origin or nothing')
  if (!ca || !cert || !key) throw new Error('the drone needs a CA and a client certificate')
  const agente = new https.Agent({ ca, cert, key, keepAlive: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' })

  async function viaje(ruta, estados, op = {}) {
    const r = await pedir(`${u.origin}${ruta}`, { ...op, agente, plazoMs, maxBytes: MAX_RESPUESTA })
    if (!estados.includes(r.estado) || r.json === null || typeof r.json !== 'object') throw new ErrorBorde('drone')
    return r
  }

  return {
    version: async () => (await viaje('/v1/sentimiento/version', [200])).json,
    async empujar({ turnos }) {
      const { json } = await viaje('/v1/sentimiento/lotes', [202], { metodo: 'POST', cuerpo: { turnos } })
      // It goes into the path of the next request.
      if (typeof json.lote !== 'string' || !LOTE.test(json.lote)) throw new ErrorBorde('drone')
      return { lote: json.lote }
    },
    async jalar(lote) {
      const { estado, json } = await viaje(`/v1/sentimiento/lotes/${lote}`, [200, 202])
      return estado === 200 ? json : null
    },
    cerrar: () => agente.destroy(),
  }
}
