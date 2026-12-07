# 0007 — Proceso: fragmentos de cambios obligatorios, pines de la web y revisión

- **Fecha:** 2026-12-07
- **Estado:** aceptada

## Contexto
Con otra persona construyendo en el motor, quedaron tres huecos de proceso: los
fragmentos `changes/*.md` existen pero nada los exige; los pines
`BOB_ENGINE_REF*` del CI de Bob-New no tienen dueño; y no estaba dicho quién
revisa los PR.

## Opciones consideradas
- Fragmentos: obligatorios con guard; opcionales.
- Pines: los mueve el autor del cambio del motor; los mueve Henry en lote.
- Revisión: una revisión independiente y Henry fusiona; Henry revisa todo.

## Decisión
- **Fragmentos obligatorios.** Cada PR que cambia algo trae su
  `changes/<rama>.md` de una línea, y un guard de CI falla si falta. Quien libera
  los junta en `CHANGELOG.md`.
- **Pines:** quien fusiona en BOb-engine un cambio que toca lo que lee la web
  abre, en la misma tarea, el PR de Bob-New que mueve el pin al commit de `main`.
- **Revisión:** cada PR lleva una revisión de código independiente publicada
  sobre el head exacto, y Henry fusiona. Si el PR toca el contrato, los roles o
  la seguridad, Henry también lo lee.

## Consecuencias
- Se gana: el changelog no choca entre PRs y la web no se queda atrás del motor
  sin que nadie lo sepa.
- Se pierde: un PR más por cada cambio del motor que la web lee.
- Pendiente: escribir el guard de los fragmentos (con su paso en `ci.yml`).
