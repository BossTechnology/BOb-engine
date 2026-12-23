// The sentiment relay, its core · docs/slice-4-sentiment-producer.md §2 to §6, §8.
//
// For each source with its two keys (relay.conf and orga_conversation): the
// customer's chat turns, Presidio over each one, a batch to the drone, closed
// labels back, and a row per turn in the label ledger. Only the box opens
// connections; nothing here listens.
//
// The text source, Presidio, the drone and the ledger are PORTS: this module
// opens no network and holds no key. Built off: with no source switched on it
// calls none of them. feeder/main.mjs does not import it.
//
// Three things that must not be confused (§4.4, §5):
//   · off by hand: nothing is counted, there is no cell;
//   · off by itself (stale bench, another version, a drone that does not
//     answer): every turn is written as classifier_down, without its text;
//   · Presidio down: the turn does not leave and nothing is written, so at seal
//     it is label_missing.
//
// The logs carry counts, ids and codes, and never a text or an error's message.

import { randomBytes } from 'node:crypto'
import { ErrorConfiguracion, FORMA_VERSION, motivoBanco } from './configuracion.mjs'
import { esChat } from './canales.mjs'

export const ETIQUETAS = Object.freeze(['s0', 's1', 's2', 's3', 's4', 'abstained'])
export const MAX_LOTE = 100
export const VENTANA_MS = 3_600_000
export const PLAZO_MS = 300_000
// Presidio failing this many times in a row is Presidio down, not a bad turn.
const FALLOS_PRESIDIO = 3

const refOpaca = () => randomBytes(16).toString('hex')
const dormir = (ms) => new Promise((ok) => { setTimeout(ok, ms) })

// `conf`: what leerConfiguracion returns.
// `canales()`: [{ org_id, channel_id, tenant_slug, source_key, declarada }].
// `fuente.referencias({ org_id, channel_id, desde, hasta })`: the turns, without
//   text: [{ turn_ref, bucket_start, actor_type }].
// `fuente.textos({ org_id, channel_id, desde, hasta })`: [{ turn_ref, texto }].
// `presidio.redactar(texto)`: the redacted text, or a throw.
// `drone.version()`: { modelo }, the exact version it would use now.
// `drone.empujar({ turnos: [{ ref, texto }] })`: { lote }.
// `drone.jalar(lote)`: null while it works, then { etiquetas: [{ ref, etiqueta, modelo }] }.
// `libro.resueltos({ org_id, channel_id, refs })`: the turn_refs that already have a row.
// `libro.escribir({ org_id, filas })`: one tenant per call, one transaction (F-22).
export async function crearRelay({
  conf, canales, fuente, presidio, drone, libro,
  registrar = (e) => process.stdout.write(`${JSON.stringify(e)}\n`),
  ahora = Date.now, esperar = dormir,
  ventanaMs = VENTANA_MS, plazoMs = PLAZO_MS,
}) {
  const encendidas = conf.fuentes.filter((f) => f.encendida)
  const enVuelo = new Map()   // lote -> { fuente, turnos: Map(ref -> turno), hasta, filas }
  let versionDistinta = false // stays until a relay starts with another bench record

  const delCanal = (lista, f) => lista.find((c) => c.channel_id === f.channel_id && c.org_id === f.org_id)

  // SP-3: checked before anything is read or sent, against the base and not
  // against what the file says of itself.
  if (encendidas.length > 0) {
    const lista = await canales()
    for (const f of encendidas) {
      const canal = delCanal(lista, f)
      if (!canal) throw new ErrorConfiguracion(`channel ${f.channel_id} is not a channel of its organization`)
      if (!esChat(canal)) throw new ErrorConfiguracion(`channel ${f.channel_id} is not a chat source: voice never leaves`)
    }
  }

  const avisar = (f, aviso, extra = {}) =>
    registrar({ evento: 'relay_aviso', org_id: f.org_id, channel_id: f.channel_id, aviso, ...extra })

  const fila = (f, t, outcome, modelo = null) => ({
    channel_id: f.channel_id, turn_ref: t.turn_ref, bucket_start: t.bucket_start, outcome,
    model_version: modelo, bench_version: modelo === null ? null : conf.banco.version,
    labelled_at: new Date(ahora()).toISOString(),
  })

  // Every turn of the batch gets one row. A turn whose answer is missing,
  // repeated or not of the closed form is the classifier's failure; whatever
  // else the answer carries is dropped here (D55-d).
  function leerEtiquetas(lote, respuesta) {
    const lista = Array.isArray(respuesta?.etiquetas) ? respuesta.etiquetas : []
    const porRef = new Map()
    for (const e of lista) {
      if (!lote.turnos.has(e?.ref)) continue
      porRef.set(e.ref, porRef.has(e.ref) ? null : e)
    }
    const otra = [...porRef.values()].some((e) =>
      e && typeof e.modelo === 'string' && FORMA_VERSION.test(e.modelo) && e.modelo !== conf.banco.modelo)
    if (otra) {
      versionDistinta = true
      avisar(lote.fuente, 'version_distinta')
    }
    return [...lote.turnos].map(([ref, t]) => {
      const e = porRef.get(ref)
      const vale = !otra && e && ETIQUETAS.includes(e.etiqueta) && e.modelo === conf.banco.modelo
      return vale ? fila(lote.fuente, t, e.etiqueta, e.modelo) : fila(lote.fuente, t, 'classifier_down')
    })
  }

  // Brings back what the drone has ready. Labels that could not be written stay
  // in memory and are written on the next pass: the drone is not asked twice.
  async function recoger(lista) {
    for (const [id, lote] of enVuelo) {
      if (!delCanal(lista, lote.fuente)?.declarada) {
        // Withdrawn while it was away: the label is not wanted any more.
        enVuelo.delete(id)
        avisar(lote.fuente, 'lote_descartado', { turnos: lote.turnos.size })
        continue
      }
      if (!lote.filas) {
        let respuesta = null
        try { respuesta = await drone.jalar(id) } catch { avisar(lote.fuente, 'drone_jalar') }
        if (respuesta) lote.filas = leerEtiquetas(lote, respuesta)
        else if (ahora() >= lote.hasta) {
          lote.filas = [...lote.turnos.values()].map((t) => fila(lote.fuente, t, 'classifier_down'))
          avisar(lote.fuente, 'plazo_vencido')
        } else continue
      }
      if (await escribir(lote.fuente, lote.filas)) enVuelo.delete(id)
    }
  }

  async function escribir(f, filas) {
    try { await libro.escribir({ org_id: f.org_id, filas }) } catch { avisar(f, 'libro'); return false }
    const conteo = {}
    for (const r of filas) conteo[r.outcome] = (conteo[r.outcome] ?? 0) + 1
    registrar({ evento: 'relay_escrito', org_id: f.org_id, channel_id: f.channel_id, turnos: filas.length, conteo })
    return true
  }

  // Why no text may leave now, or null. The drone says its version before any
  // text is asked for, so nothing is sent to a model without a bench.
  async function motivoApagado() {
    const banco = motivoBanco(conf.banco, ahora())
    if (banco) return banco
    if (versionDistinta) return 'version_distinta'
    let v
    try { v = await drone.version() } catch { return 'drone_no_responde' }
    if (v?.modelo !== conf.banco.modelo) { versionDistinta = true; return 'version_distinta' }
    return null
  }

  async function atender(f, apagado) {
    const hasta = ahora()
    const marco = {
      org_id: f.org_id, channel_id: f.channel_id,
      // Nothing written before the source was switched on is covered by it.
      desde: new Date(Math.max(hasta - ventanaMs, f.desde)).toISOString(), hasta: new Date(hasta).toISOString(),
    }
    const volando = new Set()
    for (const l of enVuelo.values()) for (const t of l.turnos.values()) volando.add(`${l.fuente.channel_id}|${t.turn_ref}`)

    let pendientes
    try {
      const turnos = (await fuente.referencias(marco))
        .filter((t) => t.actor_type === 'user' && !volando.has(`${f.channel_id}|${t.turn_ref}`))
      if (turnos.length === 0) return
      const hechos = new Set(await libro.resueltos({
        org_id: f.org_id, channel_id: f.channel_id, refs: turnos.map((t) => t.turn_ref),
      }))
      pendientes = turnos.filter((t) => !hechos.has(t.turn_ref))
    } catch { avisar(f, 'referencias'); return }
    if (pendientes.length === 0) return

    if (apagado) {
      avisar(f, 'apagado_solo', { motivo: apagado })
      await escribir(f, pendientes.map((t) => fila(f, t, 'classifier_down')))
      return
    }

    let textos
    try {
      textos = new Map((await fuente.textos(marco)).map((t) => [t.turn_ref, t.texto]))
    } catch { avisar(f, 'textos'); return }

    const turnos = new Map()
    let seguidos = 0; let sinRedactar = 0
    for (const t of pendientes) {
      if (turnos.size === MAX_LOTE || seguidos === FALLOS_PRESIDIO) break
      const crudo = textos.get(t.turn_ref)
      if (typeof crudo !== 'string' || crudo.trim() === '') continue
      let limpio
      try { limpio = await presidio.redactar(crudo) } catch { limpio = null }
      if (typeof limpio !== 'string') { seguidos++; sinRedactar++; continue }
      seguidos = 0
      turnos.set(refOpaca(), { ...t, texto: limpio })
    }
    if (sinRedactar > 0) avisar(f, 'presidio', { turnos: sinRedactar })
    if (turnos.size === 0) return

    // Sorted by the random reference: the order of the conversation stays here.
    const salida = [...turnos].map(([ref, t]) => ({ ref, texto: t.texto })).sort((a, b) => (a.ref < b.ref ? -1 : 1))
    for (const t of turnos.values()) delete t.texto
    let id
    try { id = (await drone.empujar({ turnos: salida }))?.lote } catch { id = undefined }
    if (typeof id !== 'string' || id === '' || enVuelo.has(id)) {
      avisar(f, 'drone_empujar')
      await escribir(f, [...turnos.values()].map((t) => fila(f, t, 'classifier_down')))
      return
    }
    enVuelo.set(id, { fuente: f, turnos, hasta: ahora() + plazoMs, filas: null })
    registrar({ evento: 'relay_enviado', org_id: f.org_id, channel_id: f.channel_id, turnos: turnos.size, en_espera: pendientes.length - turnos.size })
  }

  // The keys are read on every pass. If they cannot be read, nothing moves.
  async function llaves() {
    try { return await canales() } catch {
      registrar({ evento: 'relay_aviso', aviso: 'llaves' })
      return null
    }
  }

  async function ciclo() {
    if (encendidas.length === 0) return
    const lista = await llaves()
    if (!lista) return
    await recoger(lista)
    const listas = encendidas.filter((f) => {
      const canal = delCanal(lista, f)
      if (canal?.declarada && esChat(canal)) return true
      avisar(f, 'falta_orga_conversation')
      return false
    })
    if (listas.length === 0) return
    const apagado = await motivoApagado()
    for (const f of listas) await atender(f, apagado)
  }

  // One run of a process that starts, works and exits, as bob-feeder does on the
  // box: push, then pull until nothing is away. The deadline of each batch ends it.
  async function correr({ pausaMs = 5_000 } = {}) {
    await ciclo()
    const tope = ahora() + plazoMs + pausaMs
    while (enVuelo.size > 0 && ahora() < tope) {
      await esperar(pausaMs)
      const lista = await llaves()
      if (lista) await recoger(lista)
    }
    if (enVuelo.size > 0) registrar({ evento: 'relay_aviso', aviso: 'lotes_sin_cerrar', lotes: enVuelo.size })
  }

  return { ciclo, correr }
}
