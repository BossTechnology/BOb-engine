// BObee's closed catalog · docs/bobee-inference.md §4 (BQ-3).
//
// The model chooses one of these queries and fills its parameters from closed
// lists; it never writes SQL. Each query text below is a constant, with $1…$n
// bound by the driver: nothing is interpolated, not a column name, not an
// ORDER BY. tests/bobee-service.test.mjs (BS-3) reads this file and goes red on
// a template interpolation or a string built at run time, so the texts stay
// written out in full.
//
// Growing BObee means a new v_ai_* view (a migration) and an entry here. The
// SQL never opens.

// At most this many rows reach the model. Every query asks for one more, so
// the service can tell "exactly 500" from "more than 500" and answer "too
// broad" (§3).
export const MAX_FILAS = 500

// The closed lists. metric and state are checked against the base by BS-3:
// metric against what bob.v_ai_cell_state gives, state against Slice 3 §2.
export const METRICS = Object.freeze([
  'abandoned', 'abandoned_in_queue', 'abstained', 'classifier_down',
  'disambiguation', 'escalations', 'hallucinations', 'health_disconnects',
  'health_errors', 'health_latency', 'health_uptime', 'interaction_duration',
  'label_missing', 'meca', 'orga', 'resolved', 'response_quality', 'response_time',
])

export const ACTOR_TYPES = Object.freeze(['user', 'human', 'asa', 'arep'])

export const STATES = Object.freeze([
  'not_applicable', 'not_configured', 'pending', 'not_observed', 'observed', 'off_shift',
])

// The lists a parameter may name. `canal` is not here: its values are the
// aliases the query `canales` gave for this organization, in this answer.
export const LISTAS = Object.freeze({ metric: METRICS, actor_type: ACTOR_TYPES, state: STATES })

const p = (lista, opcional = false) => Object.freeze({ lista, opcional })

// `orden` is the order the parameters bind to $1…$n. A `canal` binds as the
// channel_id the service translated it to, or NULL when it is left out.
export const CONSULTAS = Object.freeze({
  canales: Object.freeze({
    descripcion: 'Los canales con celdas hoy, como alias. Siempre se corre primero.',
    parametros: Object.freeze({}),
    orden: Object.freeze([]),
    sql: `SELECT DISTINCT channel_id::text AS channel_id
  FROM bob.v_ai_cell_state
 ORDER BY 1
 LIMIT 501`,
  }),

  // One row per channel and local hour (F-120). An hour can mix states: `state`
  // is the one bob_cell_rollup would give (observed if any cell was, else the
  // first of §3's order), and `estados` counts every one with its reasons, so
  // nothing is hidden. valor adds the observed cells; for a duration that is
  // the number of samples, and segundos_promedio is the mean (F-124).
  estado_metrica: Object.freeze({
    descripcion: 'Por canal y hora local de hoy: estado, desglose de estados con sus motivos, valor y, en una métrica de tiempo, el promedio en segundos. Para una métrica y un tipo de actor.',
    parametros: Object.freeze({ metric: p('metric'), actor_type: p('actor_type'), canal: p('canal', true) }),
    orden: Object.freeze(['metric', 'actor_type', 'canal']),
    sql: `SELECT channel_id::text AS channel_id, local_hour AS hora,
       (array_agg(state ORDER BY array_position(
          ARRAY['observed', 'not_applicable', 'not_configured', 'pending', 'not_observed'], state)))[1] AS state,
       jsonb_agg(jsonb_build_object('state', state, 'reasons', reasons, 'celdas', celdas)
                 ORDER BY state, reasons) AS estados,
       sum(valor) AS valor,
       round(sum(suma_ms) / nullif(sum(valor), 0) / 1000, 1) AS segundos_promedio,
       bool_or(provisional) AS provisional
  FROM (SELECT channel_id, hour_start, local_hour, state, reasons, count(*)::int AS celdas,
               sum(value) FILTER (WHERE state = 'observed') AS valor,
               sum(duration_sum_ms) AS suma_ms, bool_or(provisional) AS provisional
          FROM bob.v_ai_cell_state
         WHERE metric = $1
           AND actor_type = $2
           AND ($3::uuid IS NULL OR channel_id = $3::uuid)
         GROUP BY channel_id, hour_start, local_hour, state, reasons) h
 GROUP BY h.channel_id, hour_start, local_hour
 ORDER BY h.channel_id, hour_start
 LIMIT 501`,
  }),

  celdas_por_estado: Object.freeze({
    descripcion: 'Cuántas celdas de hoy hay en un estado, por canal y métrica.',
    parametros: Object.freeze({ state: p('state'), metric: p('metric', true) }),
    orden: Object.freeze(['state', 'metric']),
    sql: `SELECT channel_id::text AS channel_id, metric, count(*)::int AS celdas
  FROM bob.v_ai_cell_state
 WHERE state = $1
   AND ($2::text IS NULL OR metric = $2::text)
 GROUP BY channel_id, metric
 ORDER BY channel_id, metric
 LIMIT 501`,
  }),

  resumen_hoy: Object.freeze({
    descripcion: 'Por métrica y tipo de actor: la suma del valor en las celdas observadas, cuántas celdas hay en cada estado y, en una métrica de tiempo, el promedio en segundos.',
    parametros: Object.freeze({ canal: p('canal', true) }),
    orden: Object.freeze(['canal']),
    sql: `SELECT metric, actor_type, state, count(*)::int AS celdas,
       sum(value) FILTER (WHERE state = 'observed') AS valor,
       round(sum(duration_sum_ms) / nullif(sum(value) FILTER (WHERE state = 'observed'), 0) / 1000, 1) AS segundos_promedio
  FROM bob.v_ai_cell_state
 WHERE ($1::uuid IS NULL OR channel_id = $1::uuid)
 GROUP BY metric, actor_type, state
 ORDER BY metric, actor_type, state
 LIMIT 501`,
  }),
})

// What the drone is told of the catalog (§2): ids, parameters and closed
// lists, no data and no SQL. The aliases are this answer's.
export function describirCatalogo(aliases) {
  const listas = { ...LISTAS, canal: Object.freeze([...aliases]) }
  const consultas = {}
  for (const [id, c] of Object.entries(CONSULTAS)) {
    const parametros = {}
    for (const [nombre, d] of Object.entries(c.parametros)) {
      parametros[nombre] = { lista: d.lista, opcional: d.opcional }
    }
    consultas[id] = { descripcion: c.descripcion, parametros }
  }
  return {
    forma: '{"consulta": "<id>", "parametros": {...}}, en JSON y nada más',
    consultas,
    listas,
  }
}
