# 0005 — Temas: sin términos de clientes en v1, solo etiquetas de temas redactadas

- **Fecha:** 2026-12-07
- **Estado:** aceptada

## Contexto
`docs/slice-4b-topics.md` dejó doce preguntas (P1 a P12). La de fondo es P9:
hasta hoy ninguna tabla de `bob` guarda texto de una conversación, y la spec
añadía tres (`proj_terms.term`, `topics.label`, `topic_rejections.label_norm`).
La regla del contrato es que las proyecciones guardan conteos, nunca texto.

## Opciones consideradas
1. **Sin `proj_terms` en v1.** Solo el registro `topics` y sus conteos, con
   etiquetas propuestas por el drone ya redactadas.
2. **Con `proj_terms` y un mínimo de conteo**, como la spec. Rompe «conteos,
   nunca texto».
3. **Nada de texto**: temas solo desde un catálogo cerrado escrito por una
   persona.

## Decisión
**Opción 1.** Respuestas:
- **P1:** sin `proj_terms`, Slice 4b añade dos proyecciones, no tres. §6 ya no
  lleva número en el encabezado y los guards ya comparan nombres, así que solo
  hay que añadir las dos a §6 (para Federico). Hoy §6 nombra nueve, contando
  `proj_queue_snapshot`, que está propuesta; con las dos de temas serían once, o
  diez si la de la cola no se firma.
- **P2:** `bob.topic_register_proposed`, SECURITY DEFINER, EXECUTE solo para
  `bob_feeder`.
- **P3:** las `text_rules` de `temas` pasan a `topic_id`; `words` se retira con
  `proj_terms`.
- **P4:** el drone devuelve «analicé N» por canal y bucket, y se guarda como un
  `metric_id` nuevo, `topics_analyzed`, en `proj_metric_counts` (cambio de CHECK,
  para Federico). Sin ese conteo, el bucket es `pending` o `not_observed`,
  nunca cero.
- **P5:** `observed` con DEFAULT true; su `false` se define con el productor.
- **P6:** tres capacidades nuevas, `topics_conversation`, `topics_turn` y
  `terms` (para Federico). `terms` queda reservada: sin `proj_terms` en v1,
  ningún canal la declara.
- **P7:** plegar acentos con `lower()` y `translate()` en una función IMMUTABLE,
  sin `unaccent`.
- **P8:** la reconstrucción vuelve a llamar a la función con cada etiqueta.
- **P9:** solo `topics.label` y `topic_rejections.label_norm` guardan texto, y
  solo texto redactado. Además, un filtro de forma en la base rechaza `@` y
  secuencias de siete o más dígitos.
- **P10:** sin tope declarado, todo tema propuesto se rechaza con
  `cap_not_declared`.
- **P11:** no aplica en v1. Se abre otra vez si vuelve `proj_terms`.
- **P12:** las proyecciones se van con sus particiones a los 13 meses;
  `topic_rejections` se poda a los 13 meses con el timer de `/opt/bob` (ADR
  0004); la baja de una organización es una función con nombre, SECURITY DEFINER
  del dueño, llamada por el rol del timer o por Henry; nunca con la credencial
  del dueño. Ningún rol que corre gana DELETE.

## Consecuencias
- Se gana: la única cadena de texto en `bob` es una etiqueta corta, redactada y
  filtrada por forma.
- Se pierde: los términos frecuentes de los clientes no se ven en v1.
- Depende de ADR 0002: sin drone encendido, no llegan etiquetas.
