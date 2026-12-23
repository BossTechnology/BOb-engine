// Presidio, as the port of the service and of the relay: text in, redacted text
// out, or a throw (BQ-8, SQ-5).
//
// Only the analyzer is asked. What it finds is replaced here, so one container
// is enough and a text makes one trip.

import { pedir, ErrorBorde } from './pedir.mjs'

export const PLAZO_PRESIDIO_MS = 5_000

// Presidio counts code points and JavaScript counts UTF-16 units: with an emoji
// before a phone number the two disagree, and the cut would leave digits out.
export function tapar(texto, hallazgos) {
  const puntos = Array.from(texto)
  const spans = hallazgos.map((h) => {
    const { start, end, entity_type } = h ?? {}
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > puntos.length ||
        typeof entity_type !== 'string' || !/^[A-Z_]{1,40}$/.test(entity_type)) throw new ErrorBorde('presidio')
    return { start, end, entity_type }
  }).sort((a, b) => a.start - b.start || b.end - a.end)

  let salida = ''
  let desde = 0
  for (const s of spans) {
    // Overlapping findings: the first names the gap, and the gap covers them all.
    if (s.start >= desde) salida += `${puntos.slice(desde, s.start).join('')}<${s.entity_type}>`
    desde = Math.max(desde, s.end)
  }
  return salida + puntos.slice(desde).join('')
}

export function crearPresidio({ url, plazoMs = PLAZO_PRESIDIO_MS }) {
  return {
    async redactar(texto) {
      const { estado, json } = await pedir(`${url}/analyze`, {
        metodo: 'POST', cuerpo: { text: texto, language: 'es' }, plazoMs, maxBytes: 262_144,
      })
      if (estado !== 200 || !Array.isArray(json)) throw new ErrorBorde('presidio')
      return tapar(texto, json)
    },
  }
}
