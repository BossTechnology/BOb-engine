// The service's door, for bob-web and nobody else (BQ-5). The shape of the
// request and of the answer is the one bob-web already reads (Bob-New,
// lib/bob/bobee.ts):
//
//   POST /preguntar  Authorization: Bearer <JWT>  { "question": "…" }
//     200 { status: 'answered', answer, cells }
//     200 { status: 'rejected', message }
//     200 { status: 'unavailable' }
//     401 { status: 'unauthorized' }
//   GET /salud       200

import http from 'node:http'

export const MAX_CUERPO = 4_096
// The pool has four connections (BQ-7): a longer queue would only outlive bob-web's wait.
export const MAX_EN_CURSO = 8

const numero = (v) => {
  if (v === null || v === undefined) return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// An hour of estado_metrica carries its reasons per state: the ones of the state
// the cell is given with, each once.
const motivosDe = (f) =>
  [...new Set((f.estados ?? []).filter((e) => e.state === f.state).flatMap((e) => e.reasons ?? []))]

// The cells an answer rests on, whatever the query. A query that counts cells
// has no figure of a cell to give, so its value is null and never a zero. For a
// duration value is the number of samples; its time is mean_seconds, null for
// any other metric and when there is no sample (F-124).
export function celdasDe({ consulta, parametros, filas, canales }) {
  if (consulta === 'canales') return []
  const canal = parametros.canal ? canales[parametros.canal] : null
  return filas.map((f) => ({
    metric: f.metric ?? parametros.metric,
    actor_type: f.actor_type ?? parametros.actor_type ?? null,
    channel_id: f.channel_id ?? canal,
    state: f.state ?? parametros.state,
    reasons: f.reasons ?? motivosDe(f),
    value: numero(f.value ?? f.valor),
    mean_seconds: numero(f.segundos_promedio),
  }))
}

export function paraBobWeb(r) {
  switch (r.estado) {
    case 'respondida': return [200, { status: 'answered', answer: r.texto, cells: celdasDe(r) }]
    case 'rechazada':
    case 'demasiado_amplio': return [200, { status: 'rejected', message: r.texto }]
    case 'no_autorizado': return [401, { status: 'unauthorized' }]
    default: return [200, { status: 'unavailable' }]
  }
}

async function leerCuerpo(req) {
  const trozos = []
  let total = 0
  for await (const t of req) {
    total += t.length
    if (total > MAX_CUERPO) return null
    trozos.push(t)
  }
  try { return JSON.parse(Buffer.concat(trozos).toString('utf8')) } catch { return null }
}

export function crearServidor({ preguntar }) {
  let enCurso = 0
  const servidor = http.createServer(async (req, res) => {
    const responder = (estado, cuerpo) => {
      res.writeHead(estado, {
        'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
        ...(req.complete ? {} : { connection: 'close' }),
      })
      res.end(JSON.stringify(cuerpo))
    }
    if (req.method === 'GET' && req.url === '/salud') return responder(200, { ok: true })
    if (req.url !== '/preguntar') return responder(404, { status: 'unavailable' })
    if (req.method !== 'POST') return responder(405, { status: 'unavailable' })
    if (enCurso >= MAX_EN_CURSO) return responder(200, { status: 'unavailable' })
    enCurso++
    try {
      const cuerpo = await leerCuerpo(req)
      if (cuerpo === null) return responder(400, { status: 'unavailable' })
      const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1]
      // Only the question is taken: an org_id in the body goes no further.
      responder(...paraBobWeb(await preguntar({ token, cuerpo: { pregunta: cuerpo.question } })))
    } catch {
      if (!res.headersSent) responder(200, { status: 'unavailable' })
    } finally { enCurso-- }
  })
  servidor.requestTimeout = 10_000
  servidor.headersTimeout = 5_000
  return servidor
}
