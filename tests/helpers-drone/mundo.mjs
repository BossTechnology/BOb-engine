// The drone's two sides for its tests: the box's certificates, and a provider on
// loopback that answers as the Messages API does. The drone itself, its SDK
// included, is the real one.

import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const HAIKU = 'claude-haiku-5-5'
export const SONNET = 'claude-sonnet-5-6'

export function certificados() {
  const dir = mkdtempSync(join(tmpdir(), 'drone-'))
  const sh = (...a) => execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' })
  const autoridad = (n) => sh('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${n}.key`, '-out', `${n}.pem`, '-subj', `/CN=${n}`, '-days', '400')
  const hoja = (ca, n, cn, { ext = 'basicConstraints=CA:FALSE', dias = '365' } = {}) => {
    sh('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${n}.key`, '-out', `${n}.csr`, '-subj', `/CN=${cn}`)
    writeFileSync(join(dir, `${n}.ext`), `${ext}\n`)
    sh('x509', '-req', '-in', `${n}.csr`, '-CA', `${ca}.pem`, '-CAkey', `${ca}.key`, '-CAcreateserial', '-out', `${n}.pem`, '-days', dias, '-extfile', `${n}.ext`)
  }
  const servidor = { ext: 'subjectAltName=DNS:localhost,IP:127.0.0.1' }
  autoridad('ca'); autoridad('otra')
  hoja('ca', 'drone', 'drone', servidor)
  hoja('ca', 'porvencer', 'drone', { ...servidor, dias: '10' })
  hoja('ca', 'relay', 'relay'); hoja('ca', 'bobee', 'bobee'); hoja('ca', 'nadie', 'nadie')
  // `x509 -days` takes no past date in every OpenSSL; `ca` takes the two dates.
  hoja('ca', 'vencido', 'relay')
  writeFileSync(join(dir, 'indice'), '')
  writeFileSync(join(dir, 'ca.cnf'), '[ca]\ndefault_ca=c\n[c]\ndatabase=indice\nnew_certs_dir=.\nrand_serial=yes\ndefault_md=sha256\npolicy=p\n[p]\ncommonName=supplied\n')
  sh('ca', '-batch', '-notext', '-config', 'ca.cnf', '-cert', 'ca.pem', '-keyfile', 'ca.key', '-in', 'vencido.csr', '-out', 'vencido.pem', '-startdate', '20200101000000Z', '-enddate', '20200201000000Z')
  hoja('otra', 'intruso', 'relay')
  const par = (n) => ({ cert: readFileSync(join(dir, `${n}.pem`), 'utf8'), key: readFileSync(join(dir, `${n}.key`), 'utf8') })
  return {
    dir, ca: par('ca').cert, otra: par('otra').cert,
    ...Object.fromEntries(['drone', 'porvencer', 'relay', 'bobee', 'nadie', 'vencido', 'intruso'].map((n) => [n, par(n)])),
    quitar: () => rmSync(dir, { recursive: true, force: true }),
  }
}

export const mensaje = (modelo, valor, extra = {}) => ({
  id: 'msg_prueba', type: 'message', role: 'assistant', model: modelo, stop_reason: 'end_turn', stop_sequence: null,
  content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: typeof valor === 'string' ? valor : JSON.stringify(valor) }],
  usage: { input_tokens: 10, output_tokens: 5 }, ...extra,
})

// What a healthy provider answers, by the schema it is asked for.
export function sano(p) {
  const claves = Object.keys(p.output_config.format.schema.properties)
  if (claves.includes('etiqueta')) return [200, mensaje(p.model, { etiqueta: 's3' })]
  if (claves.includes('consulta')) {
    return [200, mensaje(p.model, { consulta: 'resumen_hoy', parametros: { metric: null, actor_type: null, state: null, canal: 'canal-1' } })]
  }
  return [200, mensaje(p.model, { texto: 'Hoy hubo 12 resueltos.' })]
}

// `responder(cuerpo, n)` gives [status, body, delay ms], or null to never answer.
export async function proveedor(responder = sano) {
  const v = { pedidos: [], cabeceras: [], aLaVez: 0, maximo: 0, responder }
  const s = http.createServer(async (req, res) => {
    const trozos = []
    for await (const t of req) trozos.push(t)
    const cuerpo = JSON.parse(Buffer.concat(trozos).toString('utf8'))
    v.pedidos.push(cuerpo); v.cabeceras.push(req.headers)
    v.aLaVez++; v.maximo = Math.max(v.maximo, v.aLaVez)
    res.on('close', () => { v.aLaVez-- })
    const r = await v.responder(cuerpo, v.pedidos.length)
    if (!r) return
    const [estado, salida, ms = 0] = r
    setTimeout(() => { res.writeHead(estado, { 'content-type': 'application/json' }); res.end(JSON.stringify(salida)) }, ms)
  })
  await new Promise((ok) => { s.listen(0, '127.0.0.1', ok) })
  v.origen = `http://127.0.0.1:${s.address().port}`
  v.cerrar = () => new Promise((ok) => { s.closeAllConnections(); s.close(ok) })
  return v
}
