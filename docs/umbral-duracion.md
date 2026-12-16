# Umbral de duración: el promedio, no la cantidad de muestras

BOb-50, ticket 0.2 del plan de entrega. Hallazgo y cambio de contrato: F-103 en
`Documentation/contract-amendments.md`. Migración `20261216110000`. Tests:
`tests/threshold-duration-mean.test.mjs`.

## 1 · El defecto

`bob_threshold_status` compara el `value` de `bob_cell_state`. Para una celda que
se lee de `proj_durations` (hoy `response_time` e `interaction_duration`), ese
valor es `n`, la cantidad de muestras del bucket. Un límite de «30 segundos» en
`response_time` se incumplía con 31 respuestas, por rápidas que fueran, y no se
incumplía con una sola respuesta de diez minutos.

Visto fallar: con la cadena sin `20261216110000`, 100 respuestas de 2 s dan
`breach` con valor 100, y 1 de 120 s da `ok` con valor 1.

## 2 · La regla

| Caso | Valor que compara el umbral | Estado |
|---|---|---|
| Celda de duración, sellada, observada, `n > 0` | `sum_ms / n / 1000`, en segundos, exacto (sin redondear) | `ok`, `near` o `breach`, como cualquier otra |
| Celda de duración con `n = 0`, o sin fila (cero declarado, `actor_not_present`) | ninguno (`NULL`) | `not_evaluated`, motivo `no_samples`. No es cero y no dispara ningún límite |
| Celda de conteo, sentimiento, salud o disponibilidad | el mismo `value` de `bob_cell_state` | sin cambio |

- La unidad es explícita: `bob.cell_catalog.threshold_unit` dice en qué unidad se
  escribe y se compara el límite de cada métrica: `seconds` o `count`. Toda
  métrica con fuente `proj_durations` es `seconds` (lo exige un CHECK, por
  fuente, sin lista). `NULL` solo donde la fuente es `none`. `bob_app` la lee.
- El promedio sale de la misma fila de `proj_durations` que leyó la celda (misma
  llave primaria). Cada bucket se juzga solo: no se promedian buckets ni canales.
- El evaluador escribe en `alert_log.value` el promedio en segundos. El
  `trigger_level` de una respuesta va en la misma unidad que el límite.
- Severidad, cercanía (20 % y 10 %), hora pico, enfriamiento, escalamiento y
  recuperación: sin cambio. Un bucket `no_samples` sellado se trata como
  cualquier `not_evaluated` sellado: el evaluador lo registra como `refused` y
  reinicia la cuenta de buckets sostenidos y la de recuperación.

## 3 · Quién lee ese valor, y qué cambia para cada uno

Solo cambia lo que compara un umbral. `bob_cell_state` no se toca: para una
duración su `value` sigue siendo `n`.

| Lector | Lee | ¿Cambia? |
|---|---|---|
| `bob_threshold_status` (estado del umbral en pantalla) | promedio en segundos | **Sí** |
| `bob_evaluation_input` y `bob_evaluate_at` (alertas, escalamiento, recuperación, intenciones) | `bob_threshold_status` | **Sí**: `alert_log.value` y `trigger_level` en segundos |
| `bob_cell_state` | `n` | No |
| `bob_cell_rollup`, `bob_cell_row_total` | `bob_cell_state` | No: suman `n` |
| `bob_actor_cell_state`, `bob_actor_unattributed`, `bob_cell_markers`, `bob_cell_detail`, `bob_cell_alerts` | `bob_cell_state` | No |
| `bob_ai_cell_state` (BObee) | `bob_cell_state` | No |
| `bob_anomaly_status` (anomalías) | `bob_cell_state` | Sí, desde BOb-50 M4 (F-111): juzga el promedio en segundos, y su línea base también. Cerraba F-105 |
| Pantallas de Bob-New | `bob_threshold_status` y `bob_cell_state` | Umbrales: el valor de una duración ahora es segundos (ticket 0.3) |

Fuera de este ticket, anotado: `health_latency` tiene el mismo defecto (su valor
es `latency_n`), F-104.

## 4 · Los umbrales de duración que ya existen cambian de significado

Un límite guardado antes de esta migración sobre `response_time` o
`interaction_duration` se escribió contra una cantidad de muestras y ahora se lee
en segundos. La migración no los toca. Al instalar, encontrarlos y revisarlos:

```sql
-- Umbrales de duración y sus respuestas con nivel propio
SELECT t.org_id, t.id, t.metric_id, t.scope_kind, t.scope_ref,
       t.upper_bound, t.lower_bound, k.threshold_unit,
       r.id AS response_id, r.type, r.trigger_level
  FROM bob.threshold_configs t
  JOIN bob.cell_catalog k ON k.metric = t.metric_id
  LEFT JOIN bob.response_rules r ON r.threshold_id = t.id AND r.org_id = t.org_id
 WHERE k.source = 'proj_durations'
 ORDER BY t.org_id, t.metric_id, t.id;
```

Para cada fila: decidir el límite en segundos y actualizarlo, o borrar el umbral.
Si el resultado está vacío, no hay nada que revisar.

## 5 · Terminado cuando

- 100 respuestas rápidas no disparan un límite de 30 s y 1 lenta sí (test).
- Sin muestras: `not_evaluated`, `no_samples`, sin severidad, con límite superior
  o inferior (test).
- Un umbral de conteo compara lo mismo que antes; `bob_cell_state` sigue dando `n`
  (test).
- Los tests del Slice 5 pasan sin cambios.
