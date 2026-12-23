// The service's neighbours as real servers on loopback: GoTrue and Presidio over
// HTTP, the drone over HTTPS with mutual TLS. Each one counts its connections,
// so "nothing left" is measured on the socket and not on a fake port.
// And a pool that answers without a base: what the base does is measured in
// tests/bobee-service.test.mjs.

import http from 'node:http'
import https from 'node:https'

export const ORG_A = 'aaaaaaaa-0000-4000-8000-000000000001'
export const ORG_B = 'bbbbbbbb-0000-4000-8000-000000000002'
export const CANAL_A = 'aaaaaaaa-2222-4000-8000-000000000001'
export const USUARIO = 'aaaaaaaa-1111-4000-8000-000000000001'
export const MODELO = 'modelo-prueba-1'

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
export const token = (claims = {}) => `${b64({ alg: 'HS256' })}.${b64({ sub: USUARIO, ...claims })}.firma-de-prueba`

async function escuchar(servidor) {
  const v = { conexiones: 0, pedidos: [], servidor }
  servidor.on('connection', () => { v.conexiones++ })
  await new Promise((ok) => servidor.listen(0, '127.0.0.1', ok))
  v.puerto = servidor.address().port
  v.cerrar = () => new Promise((ok) => { servidor.closeAllConnections(); servidor.close(ok) })
  return v
}

// `responder({ metodo, ruta, cuerpo, cabeceras })` gives [status, body, headers],
// or null to leave the request hanging.
const atender = (v, responder) => async (req, res) => {
  const trozos = []
  for await (const t of req) trozos.push(t)
  const crudo = Buffer.concat(trozos).toString('utf8')
  const p = { metodo: req.method, ruta: req.url, cabeceras: req.headers, cuerpo: crudo ? JSON.parse(crudo) : null }
  v.pedidos.push(p)
  const r = responder(p)
  if (!r) return
  res.writeHead(r[0], { 'content-type': 'application/json', ...(r[2] ?? {}) })
  res.end(typeof r[1] === 'string' ? r[1] : JSON.stringify(r[1]))
}

export async function vecinoHttp(responder) {
  let v
  const s = http.createServer((req, res) => atender(v, (p) => v.responder(p))(req, res))
  v = await escuchar(s)
  v.responder = responder
  v.url = `http://127.0.0.1:${v.puerto}`
  return v
}

export async function vecinoDrone(certs, responder) {
  let v
  const s = https.createServer({
    key: certs.server.key, cert: certs.server.cert, ca: certs.ca, requestCert: true, rejectUnauthorized: true,
  }, (req, res) => atender(v, (p) => v.responder(p))(req, res))
  v = await escuchar(s)
  v.responder = responder
  v.url = `https://localhost:${v.puerto}`
  return v
}

export const gotrueSano = ({ cabeceras }) =>
  /firma-de-prueba$/.test(cabeceras.authorization ?? '') ? [200, { id: USUARIO }] : [401, { msg: 'bad jwt' }]

// Offsets in code points, as Python counts them.
export function presidioSano({ cuerpo }) {
  const out = []
  for (const [re, entity_type] of [[/\b3\d{9}\b/gu, 'PHONE_NUMBER'], [/[\w.+-]+@example\.com/gu, 'EMAIL_ADDRESS'], [/\b\d{1,2}\.\d{3}\.\d{3}\b/gu, 'CO_CEDULA']]) {
    for (const m of cuerpo.text.matchAll(re)) {
      const start = Array.from(cuerpo.text.slice(0, m.index)).length
      out.push({ entity_type, start, end: start + Array.from(m[0]).length, score: 0.9 })
    }
  }
  return [200, out]
}

export const droneSano = ({ plan = { consulta: 'resumen_hoy', parametros: {} }, texto = 'Hoy hubo 12.', modelo = MODELO } = {}) =>
  ({ ruta }) => ruta.endsWith('/elegir') ? [200, { modelo, plan }] : [200, { modelo, texto }]

export function poolFalso(filas = [{ metric: 'resolved', actor_type: 'human', state: 'observed', celdas: 3, valor: '12' }]) {
  const orgs = []
  return {
    orgs,
    async connect() {
      let org = null
      return {
        release() {},
        async query(sql, args = []) {
          if (/json_build_object/.test(sql)) { org = args[0]; orgs.push(org) }
          if (/current_setting/.test(sql)) return { rows: [{ plural: JSON.stringify({ org_id: org, bob_tx: 'sello' }), singular: '', sello: 'sello' }] }
          if (/SELECT DISTINCT channel_id/.test(sql)) return { rows: [{ channel_id: CANAL_A }] }
          return { rows: /v_ai_cell_state/.test(sql) ? filas : [] }
        },
      }
    },
  }
}
