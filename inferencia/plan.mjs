// The plan's strict validation · docs/bobee-inference.md §4.1.
//
// What the model returns in step 3 is not trusted: it is validated against the
// catalog and nothing else. The id has to be in the catalog, each parameter in
// its closed list, and no key may be left over, in the plan or in its
// parameters. Anything else rejects the question and no query runs. There is
// no second attempt with the error, so the model cannot feel its way around
// the schema, and the reason is a code, never the model's text.

import { CONSULTAS, LISTAS } from './catalogo.mjs'

const rechazo = (motivo) => ({ ok: false, motivo })

const esObjetoPlano = (v) =>
  v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)

// `crudo` is what the drone handed back, an object or its JSON text. `aliases`
// are the channel aliases of this answer (the query `canales`). Returns
// { ok: true, consulta, parametros } with a fresh object, or { ok: false, motivo }.
export function validarPlan(crudo, aliases) {
  let plan = crudo
  if (typeof crudo === 'string') {
    try { plan = JSON.parse(crudo) } catch { return rechazo('no_json') }
  }
  if (!esObjetoPlano(plan)) return rechazo('forma')

  const claves = Object.keys(plan)
  if (claves.length !== 2 || !Object.hasOwn(plan, 'consulta') || !Object.hasOwn(plan, 'parametros')) {
    return rechazo('claves')
  }
  const { consulta, parametros } = plan
  if (typeof consulta !== 'string' || !Object.hasOwn(CONSULTAS, consulta)) return rechazo('consulta')
  if (!esObjetoPlano(parametros)) return rechazo('parametros')

  const declarados = CONSULTAS[consulta].parametros
  for (const k of Object.keys(parametros)) {
    if (!Object.hasOwn(declarados, k)) return rechazo('parametro_de_mas')
  }

  const limpios = {}
  for (const [nombre, d] of Object.entries(declarados)) {
    if (!Object.hasOwn(parametros, nombre)) {
      if (d.opcional) continue
      return rechazo('parametro_falta')
    }
    const v = parametros[nombre]
    const lista = d.lista === 'canal' ? aliases : LISTAS[d.lista]
    if (typeof v !== 'string' || !lista.includes(v)) return rechazo('valor_fuera_de_lista')
    limpios[nombre] = v
  }
  return { ok: true, consulta, parametros: limpios }
}
