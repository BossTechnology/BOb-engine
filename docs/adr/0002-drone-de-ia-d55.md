# 0002 — D55: el drone de IA es un VPS por cliente y la caja solo envía chat redactado

- **Fecha:** 2026-12-07
- **Estado:** aceptada

## Contexto
D55 (tarea 14 de Relevo, «The AI drone») reemplaza a D51 para el chat. Federico
ya había fijado la forma en el hilo: el chat entra siempre a la caja; un relay
envía texto redactado a un proveedor que contrata el cliente; la redacción es un
esfuerzo razonable y no un filtro; lo que vuelve no es de confianza y pasa
Presidio al llegar; la etiqueta es asíncrona; un modelo sin banco de pruebas
apaga el interruptor; el interruptor es por fuente y necesita la aceptación
escrita del cliente; la voz no va al proveedor en v1. Faltaba la firma de Henry,
y sin ella no podían empezar sentimiento, temas ni BObee.

Restricciones que no cambian: la base de datos no sale a internet; en v1 la web
de la caja tampoco; las proyecciones guardan conteos, nunca texto.

## Opciones consideradas
1. **Drone: un VPS por cliente** que hace el trabajo de IA, con la caja enviando
   solo chat redactado.
2. **La caja llama directo al proveedor**, sin VPS. Más barato, pero la caja
   gana una salida a internet hacia el proveedor y todo el trabajo de IA vive en
   la caja.
3. **Un modelo local en la caja.** No sale nada, pero exige hardware, la calidad
   es menor y el banco de pruebas es nuestro.

Proveedor: Claude con la cuenta del cliente, o una interfaz agnóstica con el
proveedor a elección del cliente (un banco de pruebas por proveedor).

## Decisión
**Opción 1, con Claude en la cuenta que contrata el cliente.** Se pasó por
`/abogado-del-diablo` antes de firmar, y quedó con dos ajustes:

- **Dónde corre:** un VPS por cliente (el drone).
- **Toda conexión sale de la caja.** La caja empuja el chat redactado al drone y
  jala los resultados. El drone nunca abre una conexión hacia la caja y **nunca
  toca Postgres**. Ningún puerto de la base se abre hacia fuera.
- **Proveedor y modelo:** Claude, con la cuenta del cliente. Se nombra la
  **familia** de modelos, no la versión: la familia pequeña para etiquetas
  (sentimiento, temas) y la intermedia para BObee. Un modelo se enciende solo
  después de pasar el banco de pruebas, y **cambiar de versión obliga a correr
  el banco de nuevo**. Si el banco está viejo para el modelo en uso, el
  interruptor se apaga solo.
- **Qué sale de la caja:** de texto de conversaciones, solo chat, redactado,
  por fuente, con la aceptación escrita del cliente. Además salen, por el mismo
  camino, la pregunta redactada y los conteos de BObee (ADR 0003) y las notas de
  conocimiento firmadas que el drone usa para comparar (ADR 0006). Lo que vuelve pasa Presidio. **La voz nunca sale.** El
  interruptor empieza apagado.
- **Quién consume:** se construye ya, con el interruptor apagado. Una fuente se
  enciende solo cuando hay un supervisor nombrado que la va a usar. La prueba del
  primer mes es si alguien abre la pantalla y si alguna conversación se maneja
  distinto por una etiqueta.
- **Slice 4 §9, D55-a, b, d y e, como recomienda la spec:**
  - a: el interruptor `sentimiento` vive en el relay, no en `bob`. Apagado, la
    celda ORGA lee `not_configured`, motivo `sentiment_switch_off`, cuando el
    canal deja de declarar `orga_conversation`. Esa declaración la escribe
    `bob_app` en `channel_capabilities` (contrato §9.1), no el feeder.
  - b: el apagado automático cuenta como `classifier_down`, y lo ruidoso es una
    alerta de Slice 5 sobre `classifier_down`. Sin métrica nueva.
  - d: lo que devuelve el proveedor además de la etiqueta no entra en
    `proj_sentiment`; es de Temas (ADR 0005).
  - e: el relay es un segundo productor de las mismas filas ORGA por la ruta de
    `bob_feeder`. **El relay vive en la caja:** empuja el chat redactado al drone,
    jala las etiquetas y las escribe como `bob_feeder`. El drone no toca
    Postgres. Sin rol nuevo.

## Consecuencias
- Se gana: la base y la web siguen sin internet; la caja tiene una sola salida
  (su drone); firmar D55 suma un productor y un interruptor, no un esquema.
- Se pierde: un VPS más por cliente que operar (parches, monitoreo, llaves), y
  dependemos de que el cliente abra y mantenga su cuenta de Claude.
- **Abierto, con dueño Henry, antes de encender cualquier fuente:** el riesgo
  legal de enviar a un proveedor extranjero texto de clientes cuya redacción no
  es un filtro (transferencia internacional de datos personales). La aceptación
  escrita del cliente puede no bastar.
- Vigilar: que nadie abra «temporalmente» una conexión entrante a Postgres para
  el drone. Los tests 22 y 23 de Slice 4 se escriben con el productor.
