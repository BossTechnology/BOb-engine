// The relay's configuration · docs/slice-4-sentiment-producer.md §3, §4, §7.
//
// relay.conf is JSON: the switch of each source and the record of the bench in
// force. A file that is absent or empty switches nothing on. Anything the relay
// does not understand stops it at start: a switch half read is not a switch.

export class ErrorConfiguracion extends Error {}

export const DIAS_BANCO = 90
export const FORMA_VERSION = /^[a-z0-9._-]{1,64}$/

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CLAVES = new Set(['fuentes', 'banco'])
const CLAVES_FUENTE = new Set([
  'org_id', 'channel_id', 'sentimiento', 'supervisor', 'aceptacion', 'encendida_por', 'encendida_en',
])

const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const texto = (v) => typeof v === 'string' && v.trim() !== ''

function soloClaves(objeto, permitidas, donde) {
  for (const k of Object.keys(objeto)) {
    if (!permitidas.has(k)) throw new ErrorConfiguracion(`${donde}: unknown key ${k}`)
  }
}

// What switching a source on needs (§4.2) travels with the switch: who will use
// the label, the reference of the customer's written acceptance, who switched it
// on and when. The bench is checked on every cycle, not here: a stale one is the
// auto-off, which counts, and not a relay that does not start.
export function leerConfiguracion(crudo) {
  if (crudo === undefined || crudo === null || String(crudo).trim() === '') return { fuentes: [], banco: null }
  let conf
  try { conf = JSON.parse(crudo) } catch { throw new ErrorConfiguracion('relay.conf is not JSON') }
  if (!esObjeto(conf)) throw new ErrorConfiguracion('relay.conf must be an object')
  soloClaves(conf, CLAVES, 'relay.conf')

  const lista = conf.fuentes ?? []
  if (!Array.isArray(lista)) throw new ErrorConfiguracion('fuentes must be a list')
  const vistas = new Set()
  const fuentes = lista.map((f, i) => {
    const donde = `fuentes[${i}]`
    if (!esObjeto(f)) throw new ErrorConfiguracion(`${donde} must be an object`)
    soloClaves(f, CLAVES_FUENTE, donde)
    if (!UUID.test(f.org_id) || !UUID.test(f.channel_id)) {
      throw new ErrorConfiguracion(`${donde}: org_id and channel_id must be lowercase uuids`)
    }
    if (vistas.has(f.channel_id)) throw new ErrorConfiguracion(`${donde}: the channel appears twice`)
    vistas.add(f.channel_id)
    if (f.sentimiento !== undefined && typeof f.sentimiento !== 'boolean') {
      throw new ErrorConfiguracion(`${donde}: sentimiento must be true or false`)
    }
    const encendida = f.sentimiento === true
    const desde = Date.parse(f.encendida_en)
    if (encendida) {
      for (const k of ['supervisor', 'aceptacion', 'encendida_por']) {
        if (!texto(f[k])) throw new ErrorConfiguracion(`${donde}: a source is not switched on without ${k}`)
      }
      if (!Number.isFinite(desde)) throw new ErrorConfiguracion(`${donde}: a source is not switched on without encendida_en`)
    }
    return { org_id: f.org_id, channel_id: f.channel_id, encendida, desde: encendida ? desde : null }
  })

  if (conf.banco !== undefined && conf.banco !== null && !esObjeto(conf.banco)) {
    throw new ErrorConfiguracion('banco must be an object')
  }
  return { fuentes, banco: conf.banco ?? null }
}

// Why the bench does not enable a model now, or null when it does (§7). What it
// cannot read it does not trust.
export function motivoBanco(banco, ahoraMs) {
  if (!banco) return 'banco_ausente'
  if (banco.aprobado !== true) return 'banco_no_aprobado'
  if (typeof banco.modelo !== 'string' || !FORMA_VERSION.test(banco.modelo) ||
      typeof banco.version !== 'string' || !FORMA_VERSION.test(banco.version)) return 'banco_ilegible'
  const fecha = Date.parse(banco.fecha)
  if (!Number.isFinite(fecha) || fecha > ahoraMs) return 'banco_ilegible'
  if (ahoraMs - fecha > DIAS_BANCO * 86_400_000) return 'banco_vencido'
  return null
}
