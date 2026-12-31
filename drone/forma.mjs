// What the drone accepts from the box · docs/drone.md §3. Closed shapes: a key
// too many is refused as a key missing is, before the provider hears of it.

export const TOPES = Object.freeze({
  turnos: 100, texto: 8_000, ref: 64, pregunta: 2_000, instrucciones: 4_000, filas: 500, canales: 200,
  cuerpoLote: 2 * 1024 * 1024, cuerpoBobee: 1024 * 1024, respuesta: 65_536,
})

const REF = /^[A-Za-z0-9_-]{1,64}$/
const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const conClaves = (o, claves) => esObjeto(o) && Object.keys(o).length === claves.length && claves.every((k) => Object.hasOwn(o, k))
const texto = (v, max) => typeof v === 'string' && v.trim() !== '' && v.length <= max

export function esLote(c) {
  if (!conClaves(c, ['turnos']) || !Array.isArray(c.turnos)) return false
  if (c.turnos.length < 1 || c.turnos.length > TOPES.turnos) return false
  if (!c.turnos.every((t) => conClaves(t, ['ref', 'texto']) && typeof t.ref === 'string' && REF.test(t.ref) && typeof t.texto === 'string')) return false
  return new Set(c.turnos.map((t) => t.ref)).size === c.turnos.length
}

export const esElegir = (c) => conClaves(c, ['pregunta', 'catalogo', 'canales']) &&
  texto(c.pregunta, TOPES.pregunta) && esObjeto(c.catalogo) &&
  Array.isArray(c.canales) && c.canales.length <= TOPES.canales && c.canales.every((x) => typeof x === 'string')

export const esRedactar = (c) => conClaves(c, ['pregunta', 'instrucciones', 'consulta', 'parametros', 'filas']) &&
  texto(c.pregunta, TOPES.pregunta) && texto(c.instrucciones, TOPES.instrucciones) &&
  texto(c.consulta, 64) && esObjeto(c.parametros) &&
  Array.isArray(c.filas) && c.filas.length <= TOPES.filas && c.filas.every(esObjeto)
