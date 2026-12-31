// The drone's door · docs/drone.md §2, §3, §7. HTTPS with a client certificate,
// and each certificate opens its own routes and no other.
//
// An error is a code and nothing of what was received. BObee is answered inside
// the request: the box waits ten seconds for a trip, so there is nothing to come back
// for, and `GET /v1/trabajos/<id>` always says there is no such thing.

import https from 'node:https'
import { X509Certificate } from 'node:crypto'
import { MODELOS, TRABAJOS, planDe, versionDe } from './trabajos.mjs'
import { TOPES, esElegir, esLote, esRedactar } from './forma.mjs'
import { crearLotes } from './lotes.mjs'

export const MAX_BOBEE = 8
// Under the ten seconds of the box's client, so the box hears an answer.
export const PLAZO_BOBEE_MS = 9_000
const DIAS_AVISO = 30

const VACIO = Object.freeze({})

export function crearServidor({ claude, tls, programa, registrar, plazoBobeeMs = PLAZO_BOBEE_MS, opcionesLotes = {} }) {
  let bobee = 0
  // The last code of each work, for /salud: whether the key works is known by using it.
  const ultimo = { sentimiento: null, bobee: null }
  const vigilado = {
    pedir: async (modelo, trabajo, dato, op) => {
      const cual = trabajo === TRABAJOS.sentimiento ? 'sentimiento' : 'bobee'
      try { const r = await claude.pedir(modelo, trabajo, dato, op); ultimo[cual] = 'ok'; return r } catch (e) {
        ultimo[cual] = e?.codigo ?? 'interno'
        throw e
      }
    },
  }
  const lotes = crearLotes({ claude: vigilado, registrar, ...opcionesLotes })
  const venceMs = Date.parse(new X509Certificate(tls.cert).validTo)

  async function preguntar(trabajo, cuerpo, leer) {
    if (bobee >= MAX_BOBEE) return [503, { error: 'lleno' }]
    bobee++
    try {
      const r = await vigilado.pedir(MODELOS.bobee, trabajo, JSON.stringify(cuerpo), { plazoMs: plazoBobeeMs })
      const salida = { modelo: versionDe(r.modelo, 'bobee'), ...leer(r.valor) }
      if (Buffer.byteLength(JSON.stringify(salida)) > TOPES.respuesta) return [502, { error: 'respuesta' }]
      return [200, salida, { tokens: r.tokens }]
    } catch (e) {
      const codigo = e?.codigo ?? 'interno'
      return [codigo === 'plazo' ? 504 : 502, { error: codigo }]
    } finally { bobee-- }
  }

  const salud = () => ({
    programa, sentimiento: versionDe(MODELOS.sentimiento, 'sentimiento'), bobee: versionDe(MODELOS.bobee, 'bobee'),
    ultimo: { ...ultimo }, certificado: { dias: Math.floor((venceMs - Date.now()) / 86_400_000) },
  })

  // Route -> [method, who may, body limit, handler]. A path nobody serves is 404
  // to every certificate; one of the other certificate's is 403.
  const RUTAS = {
    '/salud': ['GET', ['relay', 'bobee'], 0, () => [200, salud()]],
    '/v1/sentimiento/version': ['GET', ['relay'], 0, () => [200, { modelo: versionDe(MODELOS.sentimiento, 'sentimiento') }]],
    '/v1/sentimiento/lotes': ['POST', ['relay'], TOPES.cuerpoLote, (c) => {
      if (!esLote(c)) return [400, { error: 'forma' }]
      const id = lotes.abrir(c.turnos)
      return id === null ? [503, { error: 'lleno' }] : [202, { lote: id }]
    }],
    '/v1/sentimiento/lotes/:id': ['GET', ['relay'], 0, (_, id) => {
      const e = lotes.leer(id)
      if (e === undefined) return [404, { error: 'no_existe' }]
      return e === null ? [202, { lote: id }] : [200, { etiquetas: e }]
    }],
    '/v1/bobee/version': ['GET', ['bobee'], 0, () => [200, { modelo: versionDe(MODELOS.bobee, 'bobee') }]],
    '/v1/bobee/elegir': ['POST', ['bobee'], TOPES.cuerpoBobee, (c) =>
      esElegir(c) ? preguntar(TRABAJOS.elegir, c, (v) => ({ plan: planDe(v) })) : [400, { error: 'forma' }]],
    '/v1/bobee/redactar': ['POST', ['bobee'], TOPES.cuerpoBobee, (c) =>
      esRedactar(c) ? preguntar(TRABAJOS.redactar, c, (v) => ({ texto: String(v.texto) })) : [400, { error: 'forma' }]],
    '/v1/trabajos/:id': ['GET', ['bobee'], 0, () => [404, { error: 'no_existe' }]],
  }
  function buscar(url) {
    if (Object.hasOwn(RUTAS, url)) return [url, null]
    const m = /^(\/v1\/(?:sentimiento\/lotes|trabajos))\/([A-Za-z0-9_-]{1,64})$/.exec(url)
    return m ? [`${m[1]}/:id`, m[2]] : [null, null]
  }

  async function leerCuerpo(req, max) {
    const trozos = []
    let total = 0
    for await (const t of req) {
      total += t.length
      if (total > max) return { error: [413, { error: 'demasiado_grande' }] }
      trozos.push(t)
    }
    try { return { cuerpo: JSON.parse(Buffer.concat(trozos).toString('utf8')) } } catch { return { error: [400, { error: 'json' }] } }
  }

  async function atender(req) {
    const [ruta, id] = buscar(req.url)
    if (!ruta) return ['otra', [404, { error: 'ruta' }]]
    const [metodo, quienes, max, hacer] = RUTAS[ruta]
    if (!quienes.includes(req.socket.getPeerCertificate()?.subject?.CN)) return [ruta, [403, { error: 'certificado' }]]
    if (req.method !== metodo) return [ruta, [405, { error: 'metodo' }]]
    if (metodo === 'GET') return [ruta, await hacer(null, id)]
    const { cuerpo, error } = await leerCuerpo(req, max)
    return [ruta, error ?? await hacer(cuerpo, id)]
  }

  const servidor = https.createServer({
    ca: tls.ca, cert: tls.cert, key: tls.key, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2',
    requestTimeout: 30_000, headersTimeout: 10_000,
  }, async (req, res) => {
    const t0 = performance.now()
    let ruta = 'otra'; let r
    try { [ruta, r] = await atender(req) } catch { r = [500, { error: 'interno' }] }
    const [estado, cuerpo, extra = VACIO] = r
    const datos = Buffer.from(JSON.stringify(cuerpo), 'utf8')
    res.writeHead(estado, {
      'content-type': 'application/json', 'content-length': datos.length, 'cache-control': 'no-store',
      // What is left of a body too large is not read: the connection goes with it.
      ...(estado === 413 ? { connection: 'close' } : {}),
    })
    res.end(datos)
    registrar({ evento: 'drone_pedido', ruta, estado, ...(cuerpo.error ? { error: cuerpo.error } : {}), ...extra, ms: Math.round(performance.now() - t0) })
  })
  servidor.on('close', () => lotes.cerrar())
  const dias = salud().certificado.dias
  if (dias <= DIAS_AVISO) registrar({ evento: 'drone_aviso', aviso: 'certificado_por_vencer', dias })
  return servidor
}
