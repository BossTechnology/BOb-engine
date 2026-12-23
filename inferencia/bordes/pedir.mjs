// One HTTP request to a neighbour, bounded in time and in bytes.
//
// A redirect is an answer like any other and is not followed. An error carries
// a code and never the body, the URL or a header: any of them could hold the
// question or the token.

import http from 'node:http'
import https from 'node:https'

export class ErrorBorde extends Error {
  constructor(codigo) {
    super(codigo)
    this.codigo = codigo
  }
}

// An address with nothing but scheme, host and port: no credentials to leak and
// no path that a request would be appended to.
export const esOrigen = (u, protocolos) => protocolos.includes(u.protocol) &&
  !u.username && !u.password && !u.search && !u.hash && u.pathname === '/'

export function pedir(url, { metodo = 'GET', cabeceras = {}, cuerpo, agente, plazoMs, maxBytes }) {
  const u = new URL(url)
  const lib = u.protocol === 'https:' ? https : http
  const datos = cuerpo === undefined ? null : Buffer.from(JSON.stringify(cuerpo), 'utf8')
  return new Promise((ok, mal) => {
    const falla = (codigo) => mal(new ErrorBorde(codigo))
    // The signal covers the whole exchange, the body included: a server that
    // drips one byte at a time does not hold a question open.
    const senal = AbortSignal.timeout(Math.max(1, Math.ceil(plazoMs)))
    const req = lib.request(u, {
      method: metodo, agent: agente, signal: senal,
      headers: {
        accept: 'application/json', ...cabeceras,
        ...(datos ? { 'content-type': 'application/json', 'content-length': datos.length } : {}),
      },
    }, (res) => {
      const trozos = []
      let total = 0
      res.on('data', (t) => {
        total += t.length
        if (total > maxBytes) { falla('demasiado_grande'); req.destroy(); return }
        trozos.push(t)
      })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(Buffer.concat(trozos).toString('utf8')) } catch { json = null }
        ok({ estado: res.statusCode, json })
      })
      res.on('error', () => falla(senal.aborted ? 'plazo' : 'conexion'))
    })
    req.on('error', () => falla(senal.aborted ? 'plazo' : 'conexion'))
    req.end(datos ?? undefined)
  })
}
