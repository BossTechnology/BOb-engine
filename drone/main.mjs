// The entry point of the drone: reads its files, refuses to start badly placed,
// and listens. `node main.mjs comprobar` checks the server without listening.
//
// Exit code 2: something is misplaced. The line names the variable, never a value.

import { readFileSync, statSync } from 'node:fs'
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { crearClaude } from './claude.mjs'
import { crearServidor } from './servidor.mjs'
import { MODELOS, TRABAJOS, versionDe } from './trabajos.mjs'

export class ErrorConfiguracion extends Error {}

const escribir = (e) => process.stdout.write(`${JSON.stringify({ hora: new Date().toISOString(), ...e })}\n`)
export const PROGRAMA = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

export function leerEntorno(env, { leer = (r) => readFileSync(r, 'utf8'), modo = (r) => statSync(r).mode, ahora = Date.now } = {}) {
  // The SDK reads these by itself: another address for the texts, another key,
  // a log with the bodies, or spans sent elsewhere.
  const ajena = Object.keys(env).find((k) => /^(ANTHROPIC_|OTEL_)/.test(k))
  if (ajena) throw new ErrorConfiguracion(`${ajena} is set: the drone takes nothing of the provider from a variable`)

  const fichero = (n, { secreto = false } = {}) => {
    const ruta = env[n]
    if (!ruta) throw new ErrorConfiguracion(`${n} is not set`)
    try {
      if (secreto && (modo(ruta) & 0o077) !== 0) throw new ErrorConfiguracion(`${n}: other users can read the file`)
      return leer(ruta)
    } catch (e) {
      if (e instanceof ErrorConfiguracion) throw e
      throw new ErrorConfiguracion(`${n}: cannot read the file: ${e.code ?? 'error'}`)
    }
  }
  const llave = fichero('DRONE_CLAUDE_KEY_FILE', { secreto: true }).trim()
  if (llave === '' || /\s/.test(llave)) throw new ErrorConfiguracion('DRONE_CLAUDE_KEY_FILE does not hold one key')
  const tls = { ca: fichero('DRONE_CA_FILE'), cert: fichero('DRONE_CERT_FILE'), key: fichero('DRONE_KEY_FILE', { secreto: true }) }
  let cert
  try {
    cert = new X509Certificate(tls.cert)
    if (!cert.checkPrivateKey(createPrivateKey(tls.key))) throw new ErrorConfiguracion('DRONE_KEY_FILE is not the key of DRONE_CERT_FILE')
    if (!cert.verify(new X509Certificate(tls.ca).publicKey)) throw new ErrorConfiguracion('DRONE_CERT_FILE is not signed by DRONE_CA_FILE')
  } catch (e) {
    if (e instanceof ErrorConfiguracion) throw e
    throw new ErrorConfiguracion('DRONE_CA_FILE, DRONE_CERT_FILE or DRONE_KEY_FILE is not a certificate or a key')
  }
  if (Date.parse(cert.validTo) <= ahora()) throw new ErrorConfiguracion('DRONE_CERT_FILE has expired')
  const puerto = env.DRONE_PUERTO ? Number(env.DRONE_PUERTO) : 8443
  if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) throw new ErrorConfiguracion('DRONE_PUERTO must be a port')
  return { llave, tls, puerto, venceDias: Math.floor((Date.parse(cert.validTo) - ahora()) / 86_400_000) }
}

// One request of each family with an invented text: the key, the way out and the
// two models, as production uses them. What it prints can be sent to anyone.
export async function comprobar(c, claude, registrar) {
  registrar({ evento: 'comprobar', que: 'ficheros', bien: true })
  registrar({ evento: 'comprobar', que: 'certificado', bien: c.venceDias > 30, dias: c.venceDias })
  let bien = c.venceDias > 30
  const pruebas = [
    ['sentimiento', MODELOS.sentimiento, TRABAJOS.sentimiento, 'Gracias, quedó perfecto.'],
    ['bobee', MODELOS.bobee, TRABAJOS.redactar, JSON.stringify({
      pregunta: '¿Cuántos resueltos hubo hoy?', instrucciones: 'Contesta con los conteos dados.', consulta: 'resumen_hoy',
      parametros: {}, filas: [{ metric: 'resolved', actor_type: 'human', state: 'observed', celdas: 1, valor: '3' }],
    })],
  ]
  for (const [familia, modelo, trabajo, dato] of pruebas) {
    const t0 = performance.now()
    let r
    try { r = { bien: true, modelo: versionDe((await claude.pedir(modelo, trabajo, dato, { plazoMs: 30_000 })).modelo, familia) } } catch (e) {
      r = { bien: false, error: e?.codigo ?? 'interno' }; bien = false
    }
    registrar({ evento: 'comprobar', que: familia, ...r, ms: Math.round(performance.now() - t0) })
  }
  registrar({ evento: 'comprobar', que: 'todo', bien })
  return bien
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const orden = process.argv[2]
    if (orden !== undefined && orden !== 'comprobar') throw new ErrorConfiguracion('the only order is: comprobar')
    const c = leerEntorno(process.env)
    const claude = crearClaude({ llave: c.llave })
    if (orden === 'comprobar') {
      process.exitCode = await comprobar(c, claude, escribir) ? 0 : 1
    } else {
      const servidor = crearServidor({ claude, tls: c.tls, programa: PROGRAMA, registrar: escribir })
      servidor.listen(c.puerto, () => escribir({ evento: 'drone_listo', puerto: c.puerto, programa: PROGRAMA }))
      // What is in memory is lost and the box counts it: nothing is kept to come back to.
      for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => { servidor.close(() => process.exit(0)); servidor.closeAllConnections() })
    }
  } catch (e) {
    if (!(e instanceof ErrorConfiguracion)) throw e
    escribir({ evento: 'config_error', detalle: e.message })
    process.exit(2)
  }
}
