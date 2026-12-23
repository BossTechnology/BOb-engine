// The drone, over HTTPS with a client certificate. The box opens every
// connection and the drone never calls back (ADR 0002).
//
// [PROPUESTA] The contract, until the drone has a spec of its own:
//   POST /v1/bobee/elegir    { pregunta, catalogo, canales }                              -> { modelo, plan }
//   POST /v1/bobee/redactar  { pregunta, instrucciones, consulta, parametros, filas }     -> { modelo, texto }
//   202 { trabajo }          still working: GET /v1/trabajos/<trabajo>, until the deadline
//
// Every answer says the exact version of the model that gave it, and
// `comprobarModelo` refuses one the bench did not pass (§7.2, BS-9).

import https from 'node:https'
import { setTimeout as dormir } from 'node:timers/promises'
import { pedir, ErrorBorde } from './pedir.mjs'

// bob-web waits 30 s for the whole question, and a question makes two trips.
export const PLAZO_DRONE_MS = 10_000
export const MAX_RESPUESTA = 65_536
const TRABAJO = /^[A-Za-z0-9_-]{1,64}$/

export function crearDrone({ url, ca, cert, key, comprobarModelo, plazoMs = PLAZO_DRONE_MS, pausaMs = 250 }) {
  if (new URL(url).protocol !== 'https:') throw new Error('the drone is https or nothing')
  if (!ca || !cert || !key) throw new Error('the drone needs a CA and a client certificate')
  if (typeof comprobarModelo !== 'function') throw new Error('the drone needs the bench')
  const agente = new https.Agent({ ca, cert, key, keepAlive: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' })

  async function viaje(ruta, cuerpo) {
    const tope = performance.now() + plazoMs
    const resta = () => {
      const ms = tope - performance.now()
      if (ms <= 0) throw new ErrorBorde('plazo')
      return ms
    }
    let r = await pedir(`${url}${ruta}`, { metodo: 'POST', cuerpo, agente, plazoMs: resta(), maxBytes: MAX_RESPUESTA })
    while (r.estado === 202) {
      const trabajo = r.json?.trabajo
      if (typeof trabajo !== 'string' || !TRABAJO.test(trabajo)) throw new ErrorBorde('drone')
      await dormir(Math.min(pausaMs, resta()))
      r = await pedir(`${url}/v1/trabajos/${trabajo}`, { agente, plazoMs: resta(), maxBytes: MAX_RESPUESTA })
    }
    if (r.estado !== 200 || r.json === null || typeof r.json !== 'object') throw new ErrorBorde('drone')
    comprobarModelo(r.json.modelo)
    return r.json
  }

  return {
    elegir: async ({ pregunta, catalogo, canales }) =>
      (await viaje('/v1/bobee/elegir', { pregunta, catalogo, canales })).plan,
    redactar: async ({ pregunta, instrucciones, consulta, parametros, filas }) =>
      ({ texto: (await viaje('/v1/bobee/redactar', { pregunta, instrucciones, consulta, parametros, filas })).texto }),
    cerrar: () => agente.destroy(),
  }
}
