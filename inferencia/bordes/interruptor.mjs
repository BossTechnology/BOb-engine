// The switch of BObee, one per organization, and the bench behind it
// · docs/bobee-inference.md §7.2, §7.3 (BQ-6).
//
// inferencia.conf is JSON. Absent or empty, everything is off. What it does not
// understand stops the service: a switch half read is not a switch.

import { motivoBanco } from '../../feeder/relay/configuracion.mjs'
import { esUuid } from '../consulta.mjs'
import { ErrorBorde } from './pedir.mjs'

export class ErrorConfiguracion extends Error {}

const CLAVES = ['organizaciones', 'banco', 'drone']
const CLAVES_ORG = ['org_id', 'bobee', 'aceptacion', 'encendida_por', 'encendida_en']
const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const texto = (v) => typeof v === 'string' && v.trim() !== ''

const soloClaves = (o, permitidas, donde) => {
  for (const k of Object.keys(o)) if (!permitidas.includes(k)) throw new ErrorConfiguracion(`${donde}: unknown key ${k}`)
}

export function leerConfiguracion(crudo) {
  if (crudo === undefined || crudo === null || String(crudo).trim() === '') return { encendidas: [], banco: null, drone: null }
  let conf
  try { conf = JSON.parse(crudo) } catch { throw new ErrorConfiguracion('inferencia.conf is not JSON') }
  if (!esObjeto(conf)) throw new ErrorConfiguracion('inferencia.conf must be an object')
  soloClaves(conf, CLAVES, 'inferencia.conf')

  const lista = conf.organizaciones ?? []
  if (!Array.isArray(lista)) throw new ErrorConfiguracion('organizaciones must be a list')
  const vistas = new Set()
  const encendidas = []
  lista.forEach((o, i) => {
    const donde = `organizaciones[${i}]`
    if (!esObjeto(o)) throw new ErrorConfiguracion(`${donde} must be an object`)
    soloClaves(o, CLAVES_ORG, donde)
    if (!esUuid(o.org_id)) throw new ErrorConfiguracion(`${donde}: org_id must be a uuid`)
    const org = o.org_id.toLowerCase()
    if (vistas.has(org)) throw new ErrorConfiguracion(`${donde}: the organization appears twice`)
    vistas.add(org)
    if (o.bobee !== undefined && typeof o.bobee !== 'boolean') throw new ErrorConfiguracion(`${donde}: bobee must be true or false`)
    if (o.bobee !== true) return
    for (const k of ['aceptacion', 'encendida_por']) {
      if (!texto(o[k])) throw new ErrorConfiguracion(`${donde}: BObee is not switched on without ${k}`)
    }
    if (!Number.isFinite(Date.parse(o.encendida_en))) throw new ErrorConfiguracion(`${donde}: BObee is not switched on without encendida_en`)
    encendidas.push(org)
  })

  for (const k of ['banco', 'drone']) {
    if (conf[k] !== undefined && conf[k] !== null && !esObjeto(conf[k])) throw new ErrorConfiguracion(`${k} must be an object`)
  }
  if (conf.drone) {
    soloClaves(conf.drone, ['url'], 'drone')
    let u
    try { u = new URL(conf.drone.url) } catch { throw new ErrorConfiguracion('drone.url is not a url') }
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || u.pathname !== '/') {
      throw new ErrorConfiguracion('drone.url must be an https origin, with nothing after the port')
    }
  }
  return { encendidas, banco: conf.banco ?? null, drone: conf.drone ? new URL(conf.drone.url).origin : null }
}

export function crearInterruptor(conf, { ahora = Date.now, registrar = () => {} } = {}) {
  let otraVersion = false   // stays until the service starts with another bench record
  return {
    // The bench is checked on every question, so it expires with the service up.
    encendido: (orgId) => conf.encendidas.includes(orgId) && !otraVersion && motivoBanco(conf.banco, ahora()) === null,
    comprobarModelo(modelo) {
      if (typeof modelo === 'string' && modelo === conf.banco?.modelo) return
      otraVersion = true
      registrar({ evento: 'bobee_apagado', motivo: 'version_distinta' })
      throw new ErrorBorde('version_distinta')
    },
  }
}
