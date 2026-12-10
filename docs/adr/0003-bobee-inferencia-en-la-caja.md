# 0003 — BObee: la inferencia vive en la caja y `bob_ai_ro` se enciende cuando un test lo prueba

- **Fecha:** 2026-12-07
- **Estado:** aceptada

## Contexto
BObee solo tiene reservados `bob.v_ai_cell_state` y el rol `bob_ai_ro`, en
NOLOGIN y CONNECTION LIMIT 0. P5 §3.3 midió en la revisión del PR #40 que
cualquier sesión puede fijar el claim y leer otro tenant, y puso tres condiciones
para dar LOGIN a `bob_ai_ro`: el modelo nunca compone SQL (consultas fijas sobre
`v_ai_*`); el claim se fija con `set_config('request.jwt.claims', …, true)`, una
vez por transacción, con el tenant del token; y en la misma transacción se borra
`request.jwt.claim`, el singular. ADR 0002 fijó que el drone nunca toca Postgres.

## Opciones consideradas
1. **En la caja, saliendo por el drone.** Un servicio en `/opt/bob` lee
   `v_ai_*` en local y envía al drone la pregunta y los conteos; el drone llama a
   Claude.
2. **En la caja, directo a Claude.** Menos saltos, pero una segunda salida a
   internet desde la caja.
3. **En el VPS con una foto empujada.** Datos viejos y más datos fuera de la
   caja de los necesarios.

Para el LOGIN: cuando un test lo pruebe, o además con una revisión de seguridad
externa.

## Decisión
**Opción 1.** Se pasó por `/abogado-del-diablo` y quedó con tres ajustes.

- El servicio de inferencia corre en la caja, en `/opt/bob`, y se conecta como
  `bob_ai_ro` a `v_ai_*` en local. Envía al drone solo la pregunta y los conteos
  que devolvieron sus consultas. La caja tiene una sola salida: su drone.
- **La pregunta del usuario pasa por el mismo Presidio** que el chat antes de
  salir. Es texto libre y puede traer datos personales.
- **Catálogo cerrado.** El modelo elige el id de una consulta del catálogo y sus
  parámetros de listas cerradas (enums y rangos validados). Nunca llega texto del
  modelo al SQL, ni siquiera un filtro.
- **LOGIN de `bob_ai_ro`:** una migración en el mismo PR que trae el servicio,
  con dos pruebas vistas fallar y luego pasar:
  - un test de base que intenta el salto de tenant (claim singular, o
    `set_config` fuera de la transacción);
  - un test de integración del servicio: dos requests seguidos de dos tenants
    sobre la misma conexión del pool, y el segundo no ve nada del primero.
- Henry aplica la migración en la caja.

## Consecuencias
- Se gana: BObee no abre la base hacia fuera, y el muro entre tenants se prueba
  en la base y en el servicio.
- Se pierde: un catálogo cerrado responde menos preguntas que un modelo con SQL
  libre. Si BObee no alcanza, la salida es crecer el catálogo, no abrir el SQL.
- Hereda los bloqueos de ADR 0002: sin cuenta de Claude del cliente, BObee no
  corre.
