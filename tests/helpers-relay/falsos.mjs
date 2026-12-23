// The relay's ports, faked: each one records what it was asked.

export const ORG_A = 'aaaaaaaa-0000-4000-8000-000000000001'
export const ORG_B = 'bbbbbbbb-0000-4000-8000-000000000002'
export const CHAT_A = 'aaaaaaaa-2222-4000-8000-000000000001'
export const CHAT_B = 'bbbbbbbb-2222-4000-8000-000000000001'
export const VOZ_A = 'aaaaaaaa-2222-4000-8000-000000000009'

export const T0 = Date.parse('2026-12-20T15:00:00Z')
export const MODELO = 'modelo-prueba-1'
export const BANCO = { modelo: MODELO, version: 'banco-1', fecha: '2026-12-01T00:00:00Z', aprobado: true }

export const fuenteOn = (org_id, channel_id, extra = {}) => ({
  org_id, channel_id, sentimiento: true, supervisor: 'Supervisor Demo', aceptacion: 'ACTA-DEMO-1',
  encendida_por: 'Persona Demo', encendida_en: '2026-12-10T00:00:00Z', ...extra,
})

export const CANALES = [
  { org_id: ORG_A, channel_id: CHAT_A, tenant_slug: 'tenant-a', source_key: 'ycloud-tenant-a', declarada: true },
  { org_id: ORG_B, channel_id: CHAT_B, tenant_slug: 'tenant-b', source_key: 'ycloud-tenant-b', declarada: true },
  { org_id: ORG_A, channel_id: VOZ_A, tenant_slug: 'tenant-a', source_key: 'pbx-tenant-a', declarada: true },
]

export const turno = (n, extra = {}) => ({
  turn_ref: `turno-${n}`, bucket_start: '2026-12-20T14:50:00.000Z', actor_type: 'user',
  texto: `mensaje ${n}`, ...extra,
})

// A world of fakes. `turnos` maps a channel to its turns; `etiquetar` decides
// what the drone answers for each ref; the clock moves only when it is told to.
export function mundo({ turnos = {}, canales = CANALES, etiquetar } = {}) {
  const m = {
    reloj: T0, canales: structuredClone(canales), turnos, modelo: MODELO,
    registros: [], pedidosTexto: [], pedidosRefs: 0, enviados: [], versiones: 0, jalados: 0,
    filas: [], transacciones: [], presidioCaido: false, droneCaido: false, listo: true, libroCaido: false,
    etiquetar: etiquetar ?? ((t) => ({ ref: t.ref, etiqueta: 's2', modelo: m.modelo })),
  }
  const lotes = new Map()
  m.puertos = {
    canales: async () => structuredClone(m.canales),
    fuente: {
      referencias: async ({ channel_id }) => {
        m.pedidosRefs++
        return (m.turnos[channel_id] ?? []).map(({ texto, ...t }) => t)
      },
      textos: async (marco) => {
        m.pedidosTexto.push(marco)
        return (m.turnos[marco.channel_id] ?? []).map(({ turn_ref, texto }) => ({ turn_ref, texto }))
      },
    },
    presidio: {
      redactar: async (t) => {
        if (m.presidioCaido) throw new Error(`presidio: ${t}`)
        return t.replace(/\b3\d{9}\b/g, '<TELEFONO>').replace(/\S+@\S+/g, '<CORREO>').replace(/Ana Ficticia/g, '<PERSONA>')
      },
    },
    drone: {
      version: async () => { m.versiones++; if (m.droneCaido) throw new Error('down'); return { modelo: m.modelo } },
      empujar: async (cuerpo) => {
        if (m.droneCaido) throw new Error('down')
        m.enviados.push(structuredClone(cuerpo))
        const lote = `lote-${m.enviados.length}`
        lotes.set(lote, cuerpo.turnos)
        return { lote }
      },
      jalar: async (lote) => {
        m.jalados++
        if (m.droneCaido) throw new Error('down')
        return m.listo ? { etiquetas: lotes.get(lote).flatMap((t) => m.etiquetar(t)) } : null
      },
    },
    libro: {
      resueltos: async ({ org_id, refs }) => m.filas.filter((f) => f.org_id === org_id && refs.includes(f.turn_ref)).map((f) => f.turn_ref),
      escribir: async ({ org_id, filas }) => {
        if (m.libroCaido) throw new Error('ledger down')
        m.transacciones.push({ org_id, n: filas.length })
        for (const f of filas) m.filas.push({ org_id, ...f })
      },
    },
    registrar: (e) => m.registros.push(e),
    ahora: () => m.reloj,
    esperar: async (ms) => { m.reloj += ms },
  }
  m.salidas = () => m.filas.map((f) => f.outcome)
  m.avisos = () => m.registros.filter((r) => r.evento === 'relay_aviso').map((r) => r.aviso)
  return m
}
