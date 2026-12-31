// The batches of sentiment, in memory and nowhere else · docs/drone.md §3, §6.
//
// One request per turn (DQ-3): what a turn says can only spoil its own label. A
// turn with no answer is left out, never labelled `abstained`: abstaining is
// the model's answer. A turn's text is dropped as soon as it is answered, and the batch ten
// minutes after it came, read or not.

import { randomBytes } from 'node:crypto'
import { ETIQUETAS, MODELOS, TRABAJOS, versionDe } from './trabajos.mjs'
import { TOPES } from './forma.mjs'

export const VIDA_MS = 600_000
export const MAX_LOTES = 20
export const A_LA_VEZ = 8
// The relay gives a batch five minutes; after that nobody waits for it.
export const PLAZO_LOTE_MS = 285_000
export const PLAZO_TURNO_MS = 30_000

export function crearLotes({ claude, registrar, vidaMs = VIDA_MS, plazoLoteMs = PLAZO_LOTE_MS, plazoTurnoMs = PLAZO_TURNO_MS }) {
  const lotes = new Map()
  const cola = []
  let ocupados = 0

  function siguiente() {
    while (ocupados < A_LA_VEZ && cola.length > 0) {
      const tarea = cola.shift()
      ocupados++
      tarea().finally(() => { ocupados--; siguiente() })
    }
  }

  async function turno(lote, i) {
    const t = lote.turnos[i]
    lote.turnos[i] = null
    try {
      const resta = lote.tope - performance.now()
      // Nobody waits any more, or the batch is gone: the text does not leave.
      if (!lotes.has(lote.id) || resta <= 0) throw Object.assign(new Error(), { codigo: 'plazo' })
      if (t.texto.trim() === '' || t.texto.length > TOPES.texto) throw Object.assign(new Error(), { codigo: 'texto' })
      const r = await claude.pedir(MODELOS.sentimiento, TRABAJOS.sentimiento, t.texto, { plazoMs: Math.min(resta, plazoTurnoMs) })
      if (!ETIQUETAS.includes(r.valor?.etiqueta)) throw Object.assign(new Error(), { codigo: 'forma' })
      lote.etiquetas.push({ ref: t.ref, etiqueta: r.valor.etiqueta, modelo: versionDe(r.modelo, 'sentimiento') })
      lote.tokens.entrada += r.tokens.entrada; lote.tokens.salida += r.tokens.salida
    } catch (e) {
      const codigo = typeof e?.codigo === 'string' ? e.codigo : 'interno'
      lote.fallos[codigo] = (lote.fallos[codigo] ?? 0) + 1
    }
    if (--lote.faltan === 0) {
      registrar({
        evento: 'drone_lote', turnos: lote.turnos.length, etiquetados: lote.etiquetas.length, fallos: lote.fallos,
        tokens: lote.tokens, ms: Math.round(performance.now() - lote.desde),
      })
    }
  }

  return {
    // The id of the batch, or null when there is no room.
    abrir(turnos) {
      if (lotes.size >= MAX_LOTES) return null
      const id = randomBytes(16).toString('hex')
      const desde = performance.now()
      const lote = {
        id, turnos: turnos.map(({ ref, texto }) => ({ ref, texto })), etiquetas: [], fallos: {}, tokens: { entrada: 0, salida: 0 },
        faltan: turnos.length, desde, tope: desde + plazoLoteMs,
      }
      lotes.set(id, lote)
      lote.reloj = setTimeout(() => { lotes.delete(id); lote.turnos.fill(null); lote.etiquetas = [] }, vidaMs)
      lote.reloj.unref()
      for (let i = 0; i < turnos.length; i++) cola.push(() => turno(lote, i))
      siguiente()
      return id
    },
    // undefined: there is no such batch. null: it is working. A list: done.
    leer(id) {
      const l = lotes.get(id)
      if (!l) return undefined
      return l.faltan > 0 ? null : l.etiquetas
    },
    cerrar() {
      for (const l of lotes.values()) { clearTimeout(l.reloj); l.turnos.fill(null) }
      lotes.clear(); cola.length = 0
    },
  }
}
