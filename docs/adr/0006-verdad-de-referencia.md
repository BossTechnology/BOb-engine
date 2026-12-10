# 0006 — Coherencia y alucinaciones: la verdad de referencia son notas firmadas por el cliente

- **Fecha:** 2026-12-07
- **Estado:** aceptada

## Contexto
`hallucinations` («Unfounded claims») existe como métrica, pero sale
`not_configured` porque necesita las notas de conocimiento de D-29, que salen
vacías en v1 (contrato §6.1). Coherencia era solo una capacidad reservada. Sin
definir la verdad de referencia, ninguna de las dos tiene spec.

## Opciones consideradas
1. **Notas de conocimiento firmadas** (D-29): hechos cortos del negocio, escritos
   y firmados por una persona del cliente, versionados.
2. **Los documentos del cliente tal cual** (FAQ, base de conocimiento), sin firma.
3. **Nada en v1.**

## Decisión
**Opción 1.**
- La verdad de referencia es la versión vigente de las notas de conocimiento
  firmadas por una persona del cliente. El drone compara lo que afirmó un actor
  contra esa versión, y a `bob` llega solo un conteo por actor, canal y bucket.
- Sin notas firmadas, `hallucinations` sigue `not_configured`, nunca cero.
- **Coherencia** es que un actor no se contradiga dentro de la misma
  conversación. Esto **redefine** la capacidad `coherence` de §9.1, que hoy dice
  «el texto propio del negocio»: ese significado pasa a ser el de
  `hallucinations` con notas firmadas. El cambio de §9.1 va a Federico. No necesita verdad de referencia y también llega como conteo.
- Antes del código va una spec que defina dónde viven las notas, quién las firma
  y cómo se versionan.

## Consecuencias
- Se gana: la métrica no inventa una verdad; si nadie firma, se ve como no
  configurada.
- Se pierde: hasta que un cliente escriba y firme sus notas, no hay alucinaciones.
- Depende de ADR 0002 para el comparador.
