// BObee's inference service, its core · docs/bobee-inference.md §2, §3, §4, §5.
//
// One question, seven steps (§2): validate the token, Presidio over the
// question, the drone chooses a plan from the catalog, the plan is validated,
// the query runs as bob_ai_ro in a sealed READ ONLY transaction, the drone
// writes the answer from the counts, Presidio over the answer.
//
// GoTrue, Presidio and the drone are PORTS: this module opens no network and
// holds no key. Their real adapters, the switch's configuration and the bench
// are T-4's. Built off: with no `encendido` the switch is off for every
// organization and the service answers "no disponible" without touching
// Presidio, the drone or the base (§7.3).
//
// The tenant comes from the validated token alone (BQ-4): the request body is
// read for the question and nothing else. The logs carry ids, validated
// parameters, the org_id, latencies and the result, and never the question's
// text or the answer's, before or after redaction, nor any error's message (§3).

import { CONSULTAS, MAX_FILAS, describirCatalogo } from './catalogo.mjs'
import { validarPlan } from './plan.mjs'
import { correrEnTenant, esUuid, ErrorConsulta } from './consulta.mjs'

export const MAX_PREGUNTA = 500

// The only texts the service writes to bob-web itself. Fixed, so nothing
// internal (a Postgres error, the model's plan) can ride along.
export const RESPUESTAS = Object.freeze({
  no_autorizado: 'No autorizado.',
  no_disponible: 'BObee no está disponible.',
  rechazada: 'BObee no sabe contestar esa pregunta con las consultas que tiene.',
  demasiado_amplio: 'Demasiado amplio, acota el canal o la métrica.',
})

// What step 6 asks of the model besides the counts (§4.2): the cell's
// vocabulary reaches it intact, and it must say it as it is.
export const INSTRUCCIONES_REDACCION =
  'Contesta en español con los conteos dados y nada más. Una celda not_observed ' +
  'no es un cero: di que no se observó. Una celda not_configured trae sus motivos: ' +
  'dilos. Una celda pending todavía no se sabe. Una hora puede mezclar estados: ' +
  'dilo. En response_time, interaction_duration y health_latency el valor es la ' +
  'cantidad de muestras, no el tiempo: el tiempo es segundos_promedio, y si no viene, ' +
  'di que no lo tienes. Los canales se nombran por su alias.'

const ahora = () => performance.now()

// `pool`: a pg.Pool connected as a member of bob_ai_ro (or bob_ai_ro itself).
// `verificarToken(token)`: the token's claims, or a throw (GoTrue).
// `presidio.redactar(texto)`: the redacted text, or a throw.
// `drone.elegir({ pregunta, catalogo, canales })`: the plan, object or JSON text.
// `drone.redactar({ pregunta, instrucciones, consulta, parametros, filas })`: { texto }.
// `encendido(orgId)`: the switch, off unless it says true.
// `registrar(entrada)`: one log line per question.
// `timeoutMs`: the query's statement_timeout, 2 s unless given (§3).
export function crearServicio({
  pool, verificarToken, presidio, drone,
  encendido = () => false,
  registrar = (e) => process.stdout.write(`${JSON.stringify(e)}\n`),
  timeoutMs,
  fijarClaim,
}) {
  const opciones = { ...(timeoutMs ? { timeoutMs } : {}), ...(fijarClaim ? { fijarClaim } : {}) }

  async function preguntar({ token, cuerpo } = {}) {
    const t0 = ahora()
    const latencias = {}
    const linea = { evento: 'bobee_pregunta', org_id: null, consulta: null, parametros: null }

    const medir = async (que, fn) => {
      const t = ahora()
      try { return await fn() } finally { latencias[`${que}_ms`] = Math.round((latencias[`${que}_ms`] ?? 0) + ahora() - t) }
    }
    const terminar = (resultado, motivo, extra = {}) => {
      latencias.total_ms = Math.round(ahora() - t0)
      registrar({ ...linea, resultado, motivo, latencias })
      return { estado: resultado, texto: RESPUESTAS[resultado], ...extra }
    }
    // A port that throws ends the question as "no disponible"; only the code
    // of the step is kept, never the error's text.
    const paso = async (que, fn) => {
      try { return { ok: true, valor: await medir(que, fn) } } catch (e) {
        return { ok: false, motivo: e instanceof ErrorConsulta ? e.motivo : que }
      }
    }

    // 1 · The token, and the tenant from it alone.
    if (typeof token !== 'string' || token === '') return terminar('no_autorizado', 'token')
    const claims = await paso('token', () => verificarToken(token))
    if (!claims.ok || !esUuid(claims.valor?.org_id)) return terminar('no_autorizado', 'token')
    const orgId = claims.valor.org_id.toLowerCase()
    linea.org_id = orgId

    // The switch, before anything leaves or anything is read (§7.3).
    let on = false
    try { on = (await encendido(orgId)) === true } catch { on = false }
    if (!on) return terminar('no_disponible', 'apagado')

    const pregunta = cuerpo?.pregunta
    if (typeof pregunta !== 'string' || pregunta.trim() === '' || pregunta.length > MAX_PREGUNTA) {
      return terminar('rechazada', 'pregunta')
    }

    // 2 · Presidio over the question. No answer from it, nothing leaves (BQ-8).
    const redactada = await paso('presidio', () => presidio.redactar(pregunta))
    if (!redactada.ok || typeof redactada.valor !== 'string') return terminar('no_disponible', 'presidio')

    // The channels of this organization, as aliases for this answer (§4.1).
    const canales = await paso('base', () => correrEnTenant(pool, orgId, CONSULTAS.canales.sql, [], opciones))
    if (!canales.ok) return terminar('no_disponible', canales.motivo)
    if (canales.valor.length > MAX_FILAS) return terminar('demasiado_amplio', 'filas')
    const aliasDe = new Map()
    const canalDe = {}
    canales.valor.forEach((r, i) => {
      const alias = `canal-${i + 1}`
      aliasDe.set(r.channel_id, alias)
      canalDe[alias] = r.channel_id
    })
    const aliases = Object.keys(canalDe)

    // 3 · The drone chooses a plan. 4 · It is validated, with no second try.
    const crudo = await paso('drone', () => drone.elegir({
      pregunta: redactada.valor, catalogo: describirCatalogo(aliases), canales: aliases,
    }))
    if (!crudo.ok) return terminar('no_disponible', 'drone')
    const plan = validarPlan(crudo.valor, aliases)
    if (!plan.ok) return terminar('rechazada', `plan_${plan.motivo}`)
    linea.consulta = plan.consulta
    linea.parametros = plan.parametros

    // 5 · The query, in its own sealed transaction.
    const c = CONSULTAS[plan.consulta]
    const args = c.orden.map((nombre) => {
      const v = plan.parametros[nombre]
      if (v === undefined) return null
      return c.parametros[nombre].lista === 'canal' ? canalDe[v] : v
    })
    const filas = await paso('base', () => correrEnTenant(pool, orgId, c.sql, args, opciones))
    if (!filas.ok) return terminar('no_disponible', filas.motivo)
    if (filas.valor.length > MAX_FILAS) return terminar('demasiado_amplio', 'filas')

    // 6 · The drone writes the answer from the counts. Channels leave as aliases.
    const conAlias = filas.valor.map((r) => (r.channel_id === undefined ? r : { ...r, channel_id: aliasDe.get(r.channel_id) }))
    const escrita = await paso('drone', () => drone.redactar({
      pregunta: redactada.valor, instrucciones: INSTRUCCIONES_REDACCION,
      consulta: plan.consulta, parametros: plan.parametros, filas: conAlias,
    }))
    if (!escrita.ok || typeof escrita.valor?.texto !== 'string') return terminar('no_disponible', 'drone')

    // 7 · What comes back is not trusted: Presidio over it too.
    const final = await paso('presidio', () => presidio.redactar(escrita.valor.texto))
    if (!final.ok || typeof final.valor !== 'string') return terminar('no_disponible', 'presidio')

    latencias.total_ms = Math.round(ahora() - t0)
    registrar({ ...linea, resultado: 'respondida', motivo: null, latencias })
    return {
      estado: 'respondida',
      texto: final.valor,
      consulta: plan.consulta,
      parametros: plan.parametros,
      canales: canalDe,
      filas: filas.valor,
    }
  }

  return { preguntar }
}
