# Hora pico con días de la semana y zona horaria

BOb-50, ticket 3.5 del plan de entrega (la parte del motor; la pantalla va en
Bob-New). Hallazgo: F-106 en `Documentation/contract-amendments.md`.
Migraciones `20261216120000` y `20261216120100`. Tests:
`tests/threshold-peak-days-timezone.test.mjs`. Va encima de 0.2
(`docs/umbral-duracion.md`): las dos reemplazan `bob_threshold_status`.

## 1 · Antes

`peak_mode = 'manual'` con `peak_windows = [{"start": "HH:MM", "end": "HH:MM"}]`,
en UTC, todos los días. Dentro de una ventana el umbral se evalúa y su estado se
mueve, pero no se escribe alerta ni intención (`suppressed_peak_window`; Slice 5
§4, S9). El demo deja elegir días (guía, §8.1: «Manual (ventanas y días)») y
piensa en la hora local del cliente: «Horas pico: 9–11 y 14–16» (guía, §3.6).

## 2 · La regla

| Dónde | Qué | Por defecto |
|---|---|---|
| `threshold_configs.peak_timezone` | Nombre IANA de zona horaria (`America/Bogota`). Todas las ventanas del umbral se leen en ella | `'UTC'` |
| `peak_windows[].days` | Opcional. Días ISO, 1 = lunes … 7 = domingo, sin repetir, al menos uno | sin la llave: todos los días |

Un bucket está en hora pico si su inicio, leído en `peak_timezone`, cae en
`[start, end)` de una ventana, en uno de sus días.

- **Ventana que cruza la medianoche** (`end` ≤ `start`, como antes): pertenece al
  día en que empieza. `{"start": "22:00", "end": "02:00", "days": [5]}` cubre del
  viernes 22:00 al sábado 02:00, y no del sábado 22:00 al domingo 02:00 ni la
  madrugada del viernes.
- **Horario de verano:** la hora local sigue las reglas de la zona, bucket por
  bucket (`AT TIME ZONE`). En un cambio de hora, una ventana local puede tener
  una hora más o una menos en UTC ese día.
- **`start = end`**: ventana vacía, igual que antes.
- **Validación.** `peak_windows` la revisa el mismo CHECK de F-54, ampliado: si
  trae `days`, debe ser una lista no vacía de enteros del 1 al 7 sin repetir.
  `peak_timezone` la revisa un trigger contra `pg_timezone_names` (un CHECK no
  puede leer ese catálogo). Ambos rechazan con `23514`.
- **`observed`** sigue sin soporte: `not_evaluated` con
  `peak_observed_unsupported`. No se simula.

Ejemplo, las horas pico del demo en Bogotá, de lunes a viernes:

```json
{ "peak_mode": "manual", "peak_timezone": "America/Bogota",
  "peak_windows": [ { "start": "09:00", "end": "11:00", "days": [1,2,3,4,5] },
                    { "start": "14:00", "end": "16:00", "days": [1,2,3,4,5] } ] }
```

## 3 · Las ventanas que ya existen siguen igual

Una ventana guardada antes no tiene `days` y su umbral recibe `'UTC'`: cubre
exactamente lo que cubría. La migración revisa cada fila guardada con el
validador nuevo y, si alguna no pasa (una llave `days` mal formada que antes se
ignoraba), detiene la instalación en lugar de cambiar en silencio lo que cubre.

Medido sobre una base con la cadena hasta 0.2 y tres umbrales en el formato viejo
(dos ventanas en el día, una que cruza la medianoche, y una con `off`), con un día
entero de buckets sellados. Se aplicó 3.5 encima: los 2592 estados de
`bob_threshold_status` son idénticos antes y después (408 en hora pico), todos los
umbrales quedan en `UTC`, y `bob_evaluate_at` y `bob_evaluate` corren.

## 4 · Quién lo lee

Solo `bob_threshold_status` calcula `in_peak_window`. El evaluador lo toma de ahí
(`bob_evaluation_input`). Anomalías no usan hora pico. Bob-New escribe
`peak_timezone` y `days` en la pantalla de Umbrales (su parte del ticket 3.5).

## 5 · Terminado cuando

- Una ventana vieja, sin días y en UTC, cubre lo mismo (tests y medición del §3).
- La zona horaria mueve la ventana, con horario de verano (test).
- Los días se leen en hora local; la cola de una ventana nocturna es del día en
  que empezó (tests).
- Se rechazan días y zonas mal formados (tests).
- `observed` sigue `not_evaluated` (test).
