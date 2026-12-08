# 0004 — Anomalías: reglas con nombre en BOb, un timer en la caja y Slice 8 solo con acciones no mutativas

- **Fecha:** 2026-12-07
- **Estado:** aceptada

## Contexto
Slice 5 construyó umbrales y alertas deterministas (`bob.bob_evaluate`,
`alert_log`, las pantallas). Quedaban tres huecos:
- el detector de anomalías. El contrato separa las reglas de anomalía con nombre,
  que se quedan en BOb y alertan por el ciclo de evaluación, de los patrones sin
  nombre que encuentra Flink y llegan a `proj_detections` (§6.7);
- quién ejecuta `bob_evaluate`. Slice 5 §9 lo dejó a P5: `pg_cron` (fuera de la
  lista aprobada de P5, y viviría en la base compartida de Bzzz) o un timer en
  `/opt/bob`;
- la ejecución de AutoBotz, apagada hasta Slice 8. Hoy solo se escriben
  intenciones.

## Opciones consideradas
- Detector: reglas con nombre en BOb; solo Flink; los dos a la vez.
- Programador: timer en `/opt/bob`; `pg_cron` desde Bzzz.
- Slice 8: ejecutar solo las no mutativas; todas con aprobación humana; nada en v1.

## Decisión
- **Detector: reglas con nombre en BOb.** Las `anomaly_rules` sobre una línea
  base estadística de las celdas selladas y observadas, por el mismo ciclo de
  `bob_evaluate`. Las detecciones de Flink entran a `proj_detections` cuando
  Federico las emita, y no bloquean este trabajo.
- **Programador: un timer de systemd en `/opt/bob`** que llama a
  `bob_evaluate(org_id)` por organización. Corre con un rol propio, de un solo
  uso, que es **el único** con EXECUTE sobre `bob_evaluate` (no sobre
  `bob_evaluate_at`, que mueve el reloj) y sobre las podas con nombre. Ningún
  servicio de la aplicación (`bob_app`, `bob_feeder`, `bob_ai_ro`,
  `authenticated`, PUBLIC) gana EXECUTE: Slice 5 §9 sigue en pie para ellos, y
  su guard se amplía para admitir solo ese rol. El timer **no** usa la
  credencial del dueño (P5 §3.4): las funciones son SECURITY DEFINER y son ellas
  las que corren como dueño. Nada de `pg_cron`. El mismo timer queda como el
  lugar de la retención y de las podas con nombre.
- **Slice 8, fase 1:** se ejecutan desde el outbox solo las acciones con
  `mutative = false` (avisos, notificaciones). Las mutativas siguen escribiendo
  solo la intención hasta que una persona apruebe: la IA propone y la persona
  firma.

## Consecuencias
- Se gana: anomalías avanza sin depender de D55 ni de Federico, y no se toca la
  base compartida.
- Se pierde: una unidad más en el paquete de la caja, que Henry instala.
- Pendiente: el flujo de aprobación de las mutativas, que es otra decisión.
