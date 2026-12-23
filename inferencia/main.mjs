// The entry point of the inference service: reads its configuration, builds the
// edges and listens for bob-web. Built off: with nothing switched on in
// inferencia.conf it needs no drone, no Presidio and no certificate, opens no
// connection to them, and answers «no disponible».
//
// Exit code 2: the configuration is wrong. The line names the variable or the
// key, never its value.

import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { crearServicio } from './servicio.mjs'
import { crearServidor } from './servidor.mjs'
import { crearVerificador } from './bordes/gotrue.mjs'
import { crearPresidio } from './bordes/presidio.mjs'
import { crearDrone } from './bordes/drone.mjs'
import { crearInterruptor, leerConfiguracion, ErrorConfiguracion } from './bordes/interruptor.mjs'

export const CLAVE = 'BOB_AI_RO_CLAVE'

const escribir = (e) => process.stdout.write(`${JSON.stringify(e)}\n`)

export function leerEntorno(env, leer = (ruta) => readFileSync(ruta, 'utf8')) {
  const pide = (n) => {
    if (!env[n]) throw new ErrorConfiguracion(`${n} is not set`)
    return env[n]
  }
  const fichero = (n) => {
    const ruta = pide(n)
    try { return leer(ruta) } catch (e) { throw new ErrorConfiguracion(`${n}: cannot read the file: ${e.code ?? 'error'}`) }
  }
  const origen = (n) => {
    let u
    try { u = new URL(pide(n)) } catch (e) {
      if (e instanceof ErrorConfiguracion) throw e
      throw new ErrorConfiguracion(`${n} is not a url`)
    }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash || u.pathname !== '/') {
      throw new ErrorConfiguracion(`${n} must be an http origin`)
    }
    return u.origin
  }
  const puerto = (n, defecto) => {
    const v = env[n] ? Number(env[n]) : defecto
    if (!Number.isInteger(v) || v < 1 || v > 65535) throw new ErrorConfiguracion(`${n} must be a port`)
    return v
  }
  if (env[CLAVE] !== undefined) throw new ErrorConfiguracion(`${CLAVE} goes in the file BOB_AI_RO_ENV_FILE names, not in a variable`)

  const conf = leerConfiguracion(env.BOB_INFERENCIA_CONF ? fichero('BOB_INFERENCIA_CONF') : '')
  const base = { conf, puerto: puerto('BOB_INFERENCIA_PUERTO', 8080), gotrue: origen('BOB_GOTRUE_URL'), org: env.BOB_ORG_ID || null }
  if (conf.encendidas.length === 0) return base

  if (!conf.drone) throw new ErrorConfiguracion('BObee is switched on and drone.url is not set')
  const linea = fichero('BOB_AI_RO_ENV_FILE').split(/\r?\n/).find((l) => l.startsWith(`${CLAVE}=`))
  const password = linea?.slice(CLAVE.length + 1)
  if (!password) throw new ErrorConfiguracion(`BOB_AI_RO_ENV_FILE has no ${CLAVE}`)
  return {
    ...base,
    presidio: origen('BOB_PRESIDIO_URL'),
    drone: { url: conf.drone, ca: fichero('BOB_DRONE_CA_FILE'), cert: fichero('BOB_DRONE_CERT_FILE'), key: fichero('BOB_DRONE_KEY_FILE') },
    db: {
      host: pide('BOB_AI_RO_DB_HOST'), port: puerto('BOB_AI_RO_DB_PORT', 5432),
      database: env.BOB_AI_RO_DB_NAME || 'postgres', user: 'bob_ai_ro', password,
    },
  }
}

// `timeoutMs` and `fijarClaim` of the core are seams for its tests: this is the
// only place that builds the service for a box, and it passes neither.
export function montar(c, { registrar = escribir } = {}) {
  const interruptor = crearInterruptor(c.conf, { registrar })
  const verificarToken = crearVerificador({ url: c.gotrue, orgDeLaCaja: c.org })
  if (c.conf.encendidas.length === 0) {
    return crearServidor(crearServicio({ verificarToken, registrar }))
  }
  // BQ-7: the size of the role's CONNECTION LIMIT.
  const pool = new pg.Pool({ ...c.db, max: 4, connectionTimeoutMillis: 3_000 })
  // An idle connection the base closes must not take the process down.
  pool.on('error', () => registrar({ evento: 'bobee_aviso', aviso: 'base' }))
  const drone = crearDrone({ ...c.drone, comprobarModelo: interruptor.comprobarModelo })
  const servidor = crearServidor(crearServicio({
    pool, verificarToken, presidio: crearPresidio({ url: c.presidio }), drone, encendido: interruptor.encendido, registrar,
  }))
  servidor.on('close', () => { drone.cerrar(); pool.end().catch(() => {}) })
  return servidor
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const c = leerEntorno(process.env)
    const servidor = montar(c)
    servidor.listen(c.puerto, () => escribir({ evento: 'bobee_listo', puerto: c.puerto, encendidas: c.conf.encendidas.length }))
    for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => servidor.close(() => process.exit(0)))
  } catch (e) {
    if (!(e instanceof ErrorConfiguracion)) throw e
    escribir({ evento: 'config_error', detalle: e.message })
    process.exit(2)
  }
}
