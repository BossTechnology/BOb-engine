# CONTEXT.md — Glosario del dominio

Términos del proyecto y su significado exacto. Úsalos en código, commits, docs y conversación. Si un término no está aquí, no lo inventes: pregunta y agrégalo.

## Términos

| Término | Significado | Dónde aparece |
|---|---|---|
| Sellado (*sealed*) | Bucket completo: no llegan más hechos. No significa inmutable; la atribución se revisa por reconstrucción (D-12). | `docs/contracts/projection-contract.md` §4 |
| Unfounded claims | Nombre visible de la métrica `hallucinations`; aplica a los cuatro `actor_type`. | Contrato §6.1 |
| Celda | Lo que pinta un consumidor, al grano `(org_id, channel_id, métrica, actor_type, bucket_start)`. Tiene un estado y una lista de motivos. La resuelve `bob_cell_state(org, canales[], desde, hasta)`, una sola implementación para gráficas, matriz, sentimiento y BObee. | Spec Slice 3 §2, §7 |
| Estado de la celda | Uno de seis, evaluados en orden: `not_applicable`, `not_configured`, `pending`, `not_observed`, `observed`, y `off_shift` solo en el drill-down por actor. Los valores del esquema van en inglés y los nombres en español son los de abajo. | Spec Slice 3 §2 |
| No aplica (`not_applicable`) | El actor no puede producir esa métrica por definición (Resueltos, Desambiguación y Derivaciones para el cliente; las métricas degeneradas fuera de `user`). Celda vacía, sin acción. | Spec Slice 3 §4 |
| No configurado (`not_configured`) | Falta una declaración y nada *puede* llegar: `telemetry_started_at`, `source_key` (D-14), el mix, una capacidad, el idle bound, el ground truth o la definición. Sus motivos dicen qué declarar. | Contrato §5; D-14; Spec Slice 3 §3 |
| Pendiente (`pending`) | Sin fila, y el bucket todavía no se puede saber: sin sellar o lag no declarado. | Spec Slice 3 §3 |
| No observado (`not_observed`) | Configurado y sellado, sin fila y sin vivacidad. Se pinta con el guion (D-14). | Contrato §5; Spec Slice 3 §3 |
| Observado (`observed`) | Hay una cifra, y el cero es una cifra. Un cero siempre lleva motivo (UI-03). | Contrato §5; Spec Slice 3 §3 |
| Fuera de turno (`off_shift`) | Celda por actor del drill-down cuyo actor no está en turno. Comparte el guion con «no observado», y se distingue por estado y motivo. | Contrato §5; Spec Slice 3 §2 |
| Provisional | Marca sobre «observado»: la fila existe pero su bucket no ha sellado (O1). No es un estado. | Spec Slice 3 §2 |
| Motivo (`reasons`) | Lista ordenada de por qué una celda está en su estado, y qué hacer. Primero va lo que el cliente arregla en BOb. Los nombres van en `snake_case` inglés, como los de FR-23. | Spec Slice 3 §2 |
| Vivacidad (`liveness_source`) | Evidencia de que el canal estaba vivo en un bucket: `traffic` (hubo una interacción) o `probe` (`health_uptime`). Sin ninguna de las dos no hay cero observado. | Spec Slice 3 §5 (F-28) |
| Cobertura (`coverage`) | En un total de varios canales, «n de m canales», con cada canal excluido y su estado. | Spec Slice 3 §6 (F-30) |
| Total de la fila (`bob_cell_row_total`) | El total de una fila de la matriz: el rollup del §6 también sobre los tipos de actor. En cada canal cuentan los actores aplicables que no están declarados ausentes; si no hay, los ausentes (su 0 observado, FR-11); si tampoco, los que «no aplican». | Seguimiento del Slice 3 (9 dic) |
| Catálogo de celdas (`bob.cell_catalog`) | Una fila por métrica: de qué proyección sale, a qué grano de actor, qué actores aplican, qué capacidades pide, su precondición y si es degenerada. Lo leen `bob_cell_state` y los guards; el alimentador lleva una copia (`ZERO_RULES`) que un test compara con él. | `20261121200000_slice3_catalog_and_feeder_map.sql` |
| Métrica degenerada | Métrica de la conversación, no de quien atiende (`abandoned_in_queue`, `label_missing`, `interaction_duration`): solo `user`, y la mezcla de actores no la oculta. | Spec Slice 3 §4; F-38 |
| Precondición (`precondition`) | Lo que una métrica pide además de la capacidad: `idle_bound` (`abandoned`) o `ground_truth` (`hallucinations`). Sin ella la celda es «no configurado» y el alimentador nunca escribe su cero. | F-28 corregido |
| Cero observado | Fila con conteo 0 (o `n = 0`) que el alimentador escribe al sellar, solo con vivacidad, con la capacidad declarada, sin precondición pendiente y solo para los actores presentes. | F-28, F-38 |
| Tipos de actor presentes (`actor_types`) | Columna de `v_feeder_channel_map`: los `actor_type` con `present = true` en la mezcla del canal. El alimentador solo escribe ceros para ellos. | F-38 |
| Marca de agua del tenant | El mayor `source_watermark` de sus proyecciones. Con el lag actual del canal decide si un bucket sin fila ya selló (R3). | Spec Slice 3 §3 (R3) |
| `affected_members` | Consulta a la fuente de verdad, nombrada en el contrato: miembros como filas, lo anónimo como conteo de interacciones. | Contrato §7.3 |
| Tema (`bob.topics`) | Entrada del registro de temas de una organización. Las proyecciones lo nombran por `topic_id`, nunca por texto libre. Nunca se borra: se retira. | Spec Slice 4b §5 |
| Tema propuesto (`proposed`) | Tema que el alimentador dio de alta por `bob.topic_register_proposed` con la etiqueta del drone. Se cuenta y no admite umbral. Lo firma una persona al pasarlo a `registered`. La decisión de Federico lo llama `pending`. | Spec Slice 4b §5.2 (F-72) |
| Tope de propuestos (`proposed_cap`) | Cuántos temas propuestos admite una organización a la vez. Sin declarar, no entra ninguno (`cap_not_declared`). Lo que no entra es una fila de `bob.topic_rejections` con su motivo. | Spec Slice 4b §6 (P10 a) |
| Drone | El servidor del cliente que recibe de la caja texto redactado, le pregunta a Claude y devuelve etiquetas o respuestas. Lo opera el cliente; el programa es nuestro. No toca Postgres ni llama a la caja. | ADR 0002; `docs/drone.md` |
| Huella de instrucciones | Los 8 caracteres que el drone añade al id del modelo; cambian si cambian sus instrucciones, su esquema o su esfuerzo, y obligan a repetir el banco. Propuesta (DQ-2). | `docs/drone.md` §5 |
| Versión de la lista de términos | Sube en uno con cada tema que entra o sale de `registered` y cada alias que se crea, se retira o cambia `exact`. `bob.topic_term_list_version(org)`. | Spec Slice 4b §7 |
| Mínimo de términos (`term_min_count`) | Conteo mínimo para que un término se escriba, por organización; 5 por defecto. Sin declarar, no se escribe ningún término. | Spec Slice 4b P11 a |
| `abandoned_in_queue` | Abandono antes de que alguien atendiera; problema de personal, no de conversación. Siempre `user`. | Contrato §6.1 |
| P5 | La capa de aplicación de BzzzBX (Runbook v1 §7): esquema de proyección, los tres roles con sus grants y el mecanismo de migraciones. Decisión de BzzzBX, sin número hasta firmarse. | `docs/p5-application-layer.md` |
| Fantasma (*ghost*) | Actor `user` en el peldaño `ghost`: un miembro que escribió y no está registrado. Lo crea la reconciliación de fantasmas como `bob_app`, nunca el alimentador (Q13). | Contrato §7.2 |
| Refs vistas (`member_refs_seen`) | Los refs de miembro que el alimentador vio en el almacén de verdad (§7.3a), dejados en la tabla `bob.member_refs_seen`. El alimentador solo inserta; `bob_app` los lee, crea los fantasmas y borra lo que consumió. | Contrato §7.2, §7.3a (F-41); insumos P5 §7 Q6 |
| Corrida de staging (`member_refs_runs`) | Una fila por tenant cada vez que el alimentador deja refs vistas, aunque no deje ninguna. `box-check` avisa si la última es vieja. | Contrato §7.2 (F-41) |
| Tabla de staging del alimentador | Tabla donde `bob_feeder` puede insertar y no leer. La suite la encuentra por sus grants, no por nombre, y le exige los de `bob_grant_feeder_staging()`. Hoy son dos: `member_refs_seen` y `member_refs_runs`. Cuenta cualquier escritura (INSERT, UPDATE, DELETE, TRUNCATE) sin SELECT. | `20261121140000_member_refs_seen.sql`; `tests/helpers/rls.mjs` |
| Los tres roles | `bob_app` (la aplicación), `bob_feeder` (el único que escribe proyecciones) y `bob_ai_ro` (vistas `v_ai_*` y nada más). Handoff §4.3. | `20260902100300_roles_and_grants.sql`; insumos P5 §3 |
| Dueño de las migraciones | El rol que aplica la cadena y es dueño de los objetos (`postgres` en la imagen de Supabase). Ningún servicio en marcha tiene su credencial. | Insumos P5 §3.4, §6.2 |
| Chequeo de caja | Chequeo de solo lectura que corre la caja de un cliente después de migrar (`scripts/box-check.mjs`): una sola organización, con el `slug` igual al `bzzz.tenant` de la caja, los tres roles y sin salida a red. Nunca carga un fixture. | Insumos P5 §6.2, §8 objeción 3 |
| Intención (*intention*) | Fila de `bob.outbound_queue`: lo que BOb pide que se haga. BOb la escribe y nunca la ejecuta ni guarda credenciales; la transmite otro. Lleva el alerta que la causó. | Slice 6, `20261121100200_outbound_queue.sql` |
| Outbox | `bob.outbound_queue`. Estados: `queued` (se drena), `awaiting_approval` (nada lo drena) y `drained`. Los límites se aplican al escribir. | Slice 6 |
| Vencida (*stale*) | Estado de verificación de un binding ok cuya verificación pasó de 30 días. Se calcula, no se guarda (RS-31). | `bob_autobotz_state()` |
| Cero derivado (*derived zero*) | Cero por agente que el drill-down calcula al leer, nunca escrito: un humano en turno, sin fila, bajo un bucket de canal `observed` desde una fila. Sale como `observed`, `none_observed`, con `liveness_source = 'shift'`. | Spec Slice 7 §2 |
| No atribuido (*unattributed*) | Lo que la celda del canal cuenta y ningún agente explica: una fila propia del drill-down, con su cifra. Si los agentes suman más que el canal, `actor_sum_exceeds_channel`, con cifra negativa, sin recortar. | Spec Slice 7 §4 |
| Aprovisionamiento (*provisioning*) | Dar a una cuenta de GoTrue una fila en `bob.users`, con org y rol. La hace el operador con `scripts/provision-user.mjs` y la credencial de migración; registrarse no crea fila, y sin fila bob-web responde 403. | `20261121130000_users_bob_app_access.sql` |
| `bzzz-vecinos` | El servicio de lectura de la caja para las aplicaciones vecinas: vistas con nombre y versión (`GET /v1/bob/eventos`) por HTTPS con mTLS, sin SQL, con cursor opaco. El alimentador de BOb lee por ahí, no de ClickHouse. | `feeder/README.md` |
| Almacén de verdad (*truth store*) | Lo que el alimentador consulta: `watermark()` y `events({from, to})`. `MemoryTruthStore` en los tests; `VecinosTruthStore` en la caja. | `feeder/vecinos-truth-store.mjs` |
| Marca de agua de un canal (adaptador 3.7) | El mínimo de `ingerido_hasta` entre las fuentes del canal, no el máximo: la fuente más lenta es la que completa un bucket. No decide cuándo sellar (lo decide el rezago declarado): sirve para ver que esa declaración sigue siendo cierta. | `feeder/README.md` |
| A-11 / A-12 | Números del registro para lo que en Relevo se llamó A-07 (drill-through de miembros) y A-09 (conteo de abstenciones). | `contract-amendments.md` |
| Peso mecánico (`mechanical_weight`) | Un número de 0 a 1 por organización en `bob.sentiment_config`: cuánto pesa MECA en la mezcla con ORGA. NULL = sin mezcla; 0 es un peso (todo ORGA). Se lee al consultar y no se guarda en ninguna lectura. | Spec Slice 4 §3.3, §6 (U1, F-61) |
| Mezcla (`blended`) | Fila del panel de sentimiento con `(1 − w)·proporción ORGA + w·proporción MECA`, sobre proporciones y no conteos. Solo tiene cifra si las dos fuentes están observadas con `labelled > 0`; si no, trae `blend_source_absent:orga` o `:meca` y no renormaliza. | Spec Slice 4 §3.3, §13 |
| `accounting_gap` | Motivo del panel: en un bucket sellado y observado de ORGA, `labelled + abstained + classifier_down + label_missing` no es `customer_turns`. Nada se renormaliza. | Spec Slice 4 §5 |
| Interruptor de sentimiento (`bob.sentiment_switch`) | D55-a: por canal, apagado si ninguna fila dice encendido; encenderlo pide un admin (`app_role = 'admin'` en el claim), `acceptance_ref` (la referencia de la aceptación escrita del cliente, 8 caracteres o más) y deja anotado quién (`changed_by`) y cuándo. Apagado, ORGA y `abstained`, `classifier_down`, `label_missing` salen `not_configured` con el motivo `sentiment_switch_off`. El apagado automático por banco vencido no es el interruptor: cuenta como `classifier_down`. | Spec Slice 4 §9, §14 |
| `blend_partial` | En el rollup de sentimiento, los canales que el peso no pudo mezclar en todo el marco (por ejemplo, sin `meca_rum`). | Spec Slice 4 §3.3 |
| Sesión | Una conversación que un agente, humano o ASA, está atendiendo (Henry, 16 dic). Cuenta conversaciones, no agentes; la cola no cuenta; una conversación es una aunque la atiendan dos. En Hoy, Semana y Mes (opción B, Henry, 16 dic): las atendidas y cerradas en el periodo, `bob.bob_sessions`, la fila de `resolved` de `bob_cell_row_total`; ARep suma sin ir aparte. «Ahora» sin dato: el alimentador no sabe qué conversaciones están abiertas y atendidas. | `docs/sesiones.md` (F-107, F-110) |
| Unidad del umbral (`threshold_unit`) | En qué se escribe y se compara el límite de una métrica: `seconds` o `count`. Una duración (`response_time`, `interaction_duration`) compara el promedio del bucket en segundos, `sum_ms / n / 1000`; sin muestras no hay promedio y el umbral dice `no_samples`. Una regla de anomalía sobre una duración juzga el mismo promedio, y su línea base también (F-111). No es el `value` de la celda, que para una duración es `n`. | `bob.cell_catalog`; `docs/umbral-duracion.md` (F-103, F-111) |
| Hora pico (*peak window*) | Ventana `[start, end)` en hora local de `threshold_configs.peak_timezone` (UTC por defecto), en sus `days` ISO (1 = lunes; sin la llave, todos). Dentro, el umbral se evalúa pero no escribe alerta ni intención (`suppressed_peak_window`). Una ventana que cruza la medianoche es del día en que empieza. `observed` no tiene soporte. | `docs/hora-pico.md` (F-106) |

## Fuera de alcance
Lo que este proyecto explícitamente NO hace.

## Decisiones clave
Enlaces a ADRs en `docs/adr/`.
