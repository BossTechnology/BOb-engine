# BOb v1 · Slice 4 · El productor de etiquetas de sentimiento — spec decidida

**Estado: DECIDIDA (12 dic). Henry aceptó SQ-1 a SQ-10 como se recomiendan; se construye apagado. SQ-2, SQ-3 y SQ-10 esperan a Federico.**
Lo marcado **[PROPUESTA]** que SQ-1 a SQ-10 no cubren sigue abierto.
Es el lado de D55 que `docs/slice-4-sentiment.md` §9 dejó abierto. La forma
viene de la ADR 0002 (D55: el drone de IA es un VPS por cliente y la caja solo
envía chat redactado), firmada por Henry el 7 dic y ya en `main`. Esa ADR aceptó D55-a, b, d y e como los recomendaba la spec del
Slice 4, con un cambio en D55-e: **el relay vive en la caja**. Esta spec no
cambia nada de eso: lo convierte en un componente, un interruptor, un banco y
unas pruebas, y marca con **[PROPUESTA]** lo que la ADR no dice. Las decisiones
de Henry están en §1, cada una con la opción recomendada.

**Todo se construye apagado.** El interruptor `sentimiento` empieza apagado
para todas las fuentes. Construir el relay no envía nada a ningún lado. Una
fuente se enciende solo cuando están las cinco cosas de §4.2, y una de ellas es
el riesgo legal, que es de Henry. Nada de esto toca `scripts/instalar-bob.sh`,
`supabase/provision/install-chain.sha256` ni `scripts/f58/`, y no entra en
ninguna ventana de instalación abierta.

**Qué es el productor.** El relay es un proceso en la caja (`/opt/bob`). Lee los
turnos de chat del cliente de las fuentes encendidas, los redacta con Presidio,
los empuja al drone y jala las etiquetas. El drone le pide a Claude, de la
familia pequeña y con la cuenta del cliente, una etiqueta de la forma cerrada:
los cinco estados `s0`–`s4` o `abstained`. El relay escribe las etiquetas como
`bob_feeder`, por la misma ruta y con las mismas filas ORGA que hoy escribe el
alimentador de referencia con etiquetas ficticias (D55-e). El drone nunca toca
Postgres.

**Hecho cuando:**
- las pruebas de §8 pasan, cada una vista fallar antes, entre ellas las 22 y 23
  que la spec del Slice 4 dejó para después de firmar D55;
- con el interruptor apagado, el relay no abre ninguna conexión hacia el drone
  ni lee texto de ninguna fuente (§4);
- de texto de conversaciones solo sale chat del cliente, redactado. La voz
  nunca sale (ADR 0002);
- `bob` no guarda texto: lo que el relay escribe son etiquetas y conteos (§6);
- la identidad contable del Slice 4 §5 (`labelled + abstained +
  classifier_down + label_missing = customer_turns`) sigue cerrando con el
  relay encendido, apagado a mano y apagado solo.

**Insumos.**
- ADR 0002 (en `main`). Para lo que comparte con BObee (Presidio, drone, banco),
  ADR 0003 y `docs/bobee-inference.md`.
- `docs/slice-4-sentiment.md`: §2 (la línea entre lo que espera a D55 y lo que
  no), §5 (los fallos de etiqueta y la identidad), §9 (D55-a a e y las pruebas
  22 y 23), §10 (F-62) y §11.
- Contrato 0.6: §3.3 (los cinco estados), §4 y §4.1 (sellado, `label_missing`),
  §6.1 (`abstained`, `classifier_down`, `label_missing`), §6.2
  (`proj_sentiment`), §9.1 (`orga_conversation`).
- `Documentation/contract-amendments.md`: A-12, C2 (`label_missing`) y C3 (una
  etiqueta tardía es una reconstrucción).
- `docs/p5-application-layer.md` §3.3 (F-22: una transacción, un tenant, con su
  claim), §4 (un lector por fichero) y §5.2 (redes, D77).
- `docs/adr/0005` (temas sin texto de clientes): lo que el proveedor devuelve
  además de la etiqueta.

---

## 1 · Preguntas para Henry (SQ-1 a SQ-10)

| | Pregunta | Recomendada | Alternativa |
|---|---|---|---|
| SQ-1 | ¿En qué contenedor corre el relay? | **Dentro de `bob-feeder`**, como un segundo ciclo de la misma imagen. Escribe como `bob_feeder` (ADR 0002, «sin rol nuevo») y `feeder.env` sigue teniendo un solo lector (P5 §4). F-81 | Un contenedor propio, `bob-relay`, que también lee `feeder.env`. Es un segundo lector y rompe la regla de P5 §4. O un contenedor propio con un segundo usuario LOGIN miembro de `bob_feeder`, que es un rol más en la práctica |
| SQ-2 | ¿De dónde lee la caja el texto del chat? | **De un endpoint nuevo de `bzzz-vecinos`** que devuelva el texto de los turnos del cliente, solo para las fuentes que el relay pida y por ventanas, con mTLS como el adaptador 3.7. Es de Federico (Bzzz): se le pide en Relevo. F-82 | Que el relay lea ClickHouse o los conectores. Rompe D77: ningún contenedor de BOb entra en `bzzz-data` |
| SQ-3 | ¿Cómo se reconstruye `proj_sentiment` si las etiquetas no están en `bzzz-vecinos`? | **Un libro de etiquetas en `bob`, sin texto** (`bob.orga_labels`: tenant, canal, referencia del turno, bucket, etiqueta, versión del modelo y del banco, hora). Lo escribe `bob_feeder`, y la reconstrucción del ORGA lee de ahí sin volver a llamar al drone. Es una enmienda al contrato y va a Federico. F-83 | Volver a etiquetar al reconstruir: envía el texto otra vez, cuesta, y la etiqueta puede salir distinta. O aceptar que el ORGA no se puede reconstruir, y entonces deja de cumplir el contrato |
| SQ-4 | ¿Una fuente encendida necesita dos llaves? | **Sí: el interruptor del relay y la capacidad `orga_conversation` del canal**, que escribe `bob_app` (ADR 0002, D55-a). El relay envía solo si están las dos. Para leer la capacidad, una vista definer nueva para el alimentador (§4.3) | Solo el interruptor del relay. Entonces, si `bob_app` quita la capacidad y el relay sigue encendido, se envía texto de un canal que la celda pinta como «no configurado» |
| SQ-5 | Presidio no responde: ¿cómo cuenta el turno? | **`label_missing`.** Es un problema de nuestra tubería y no del clasificador. El turno no sale, no se reintenta sin redactar y al sellar cuenta como lo que nunca llegó (C2) | `classifier_down`. Mezclaría un problema nuestro con la señal de operaciones del proveedor |
| SQ-6 | ¿Con qué cifras pasa el banco? | **Las de §7:** 80 % de acierto en los turnos no abstenidos, abstención entre 5 % y 25 % (cambia con F-121, ver §7), el 100 % de las inyecciones con forma cerrada y el banco vence a los 90 días | Las que proponga Federico. El umbral importa menos que el hecho de que exista y se registre |
| SQ-7 | ¿Dónde queda escrito quién encendió una fuente? | **En un registro solo de añadir en `/opt/bob`**, con la fuente, el supervisor nombrado, la referencia a la aceptación escrita del cliente, quién la encendió y cuándo. Nada de eso va en `bob` | En una tabla de `bob`. La ADR 0002 deja el interruptor fuera de `bob` |
| SQ-8 | ¿Cada cuánto empuja y jala el relay? | **Cada minuto, por lotes de hasta 100 turnos.** El retraso de la etiqueta se declara para que la celda quede `pending` y no `not_observed` mientras llega (§6.2) | En tiempo real. No hace falta: la etiqueta es asíncrona por diseño (D55) |
| SQ-9 | ¿Se construye antes de que haya un supervisor nombrado? | **Sí, apagado.** La ADR 0002 dice «se construye ya, con el interruptor apagado», y el principio de esta tanda es construir todo apagado. Lo que espera al supervisor es encender, no construir | Esperar a que Diana nombre a alguien (D55-c como estaba en la spec del Slice 4) |
| SQ-10 | ¿`bob-feeder` puede tener salida a internet? | **Sí, solo hacia su drone, limitada por el cortafuegos del host** (una red Docker no filtra por destino). Es una enmienda a D77 / P5 §5.2, que hoy dejan al feeder sin salida, y la credencial que escribe en todos los tenants convive con un cliente hacia fuera. F-84 | El relay en un contenedor propio con su salida (vuelve F-81), o un proxy de salida en la caja que solo conoce la dirección del drone |

---

## 2 · La forma

```
 bzzz-vecinos ──texto de chat, fuentes pedidas──► relay (en bob-feeder, /opt/bob)
                                                    │ 1. dos llaves: interruptor + orga_conversation
                                                    │ 2. Presidio sobre cada turno
                                                    │ 3. ──► drone: lote de turnos redactados (push)
                                                    │    ◄── lote de etiquetas de forma cerrada (pull)
                                                    │ 4. valida la forma; lo demás se tira (D55-d)
                                                    │ 5. como bob_feeder, un tenant por transacción:
                                                    │    bob.orga_labels → proj_sentiment / proj_metric_counts
                                                    ▼
                                                  bob (supabase-db)
```

- **La caja abre todas las conexiones** (ADR 0002). El relay empuja un lote por
  HTTPS con mTLS y vuelve a preguntar por los resultados. El drone no abre nada
  hacia la caja.
- **Qué sale:** el texto redactado de cada turno del cliente, con una
  referencia opaca de un solo uso por turno, que el relay guarda en memoria y
  traduce a la referencia real al volver. No salen el `org_id`, el `channel_id`,
  el nombre del canal, la hora ni la referencia del miembro.
- **Qué no sale:** la voz (ningún canal de voz entra al relay), los turnos de
  `human`, `asa` y `arep` (no tienen sentimiento: Slice 3 §3) y nada de una
  fuente apagada.
- **Qué vuelve:** por turno, `{ ref, etiqueta, modelo }` con `etiqueta` en
  `s0`–`s4` o `abstained`. Cualquier otra cosa que traiga la respuesta (temas,
  resúmenes, texto) se tira antes de tocar `bob` (D55-d; ADR 0005). Una
  respuesta que no cumple la forma cuenta como `classifier_down` para esos
  turnos.

---

## 3 · El relay

**[PROPUESTA]** (SQ-1) Un segundo ciclo del proceso de `bob-feeder`, en
`feeder/relay/`. Comparte la imagen, la raíz de solo lectura, el usuario sin
privilegios y la conexión como `bob_feeder`. No comparte el estado: un fallo
del relay no detiene al alimentador, y al revés tampoco.

| Lee | De | Para qué |
|---|---|---|
| `/opt/bob/secrets/feeder.env` | El contenedor `bob-feeder`, que sigue siendo su único lector | `bob_feeder`, como hoy |
| `/opt/bob/secrets/drone-relay.env` | Solo `bob-feeder` | El certificado de cliente mTLS hacia el drone. BObee tiene el suyo |
| `/opt/bob/relay.conf` | Solo `bob-feeder` | Los interruptores por fuente, la dirección del drone y el registro del banco vigente |

- **Registros:** cuántos turnos se enviaron, se etiquetaron, se abstuvieron o
  fallaron, por fuente y por lote. **Nunca** el texto, ni antes ni después de
  redactar.
- **Red:** la de `bob-feeder` (D77) más una salida que solo llega al drone,
  limitada por el cortafuegos del host (SQ-10, F-84). Ningún puerto abierto y
  ninguna etiqueta de Traefik.

---

## 4 · El interruptor `sentimiento`

### 4.1 Qué es (D55-a)

- **Uno por fuente**, en `relay.conf`. No es un objeto de `bob`. Empieza
  apagado.
- **Una fuente es un canal de chat de una organización** (`channel_id`). Un
  canal de voz no se puede encender: el relay lo rechaza al leer la
  configuración y no arranca.

### 4.2 Lo que hace falta para encenderlo

Todas, y Henry hace el cambio:

1. **Un supervisor nombrado** que va a usar la etiqueta (ADR 0002: «una fuente
   se enciende solo cuando hay un supervisor nombrado que la va a usar»).
2. **La aceptación escrita del cliente** para esa fuente, con su referencia.
3. **La cuenta de Claude del cliente**, abierta y con la llave en el drone.
4. **Un banco vigente** (§7) para la versión del modelo que va a usar el drone.
5. **El riesgo legal cerrado** (Ley 1581, transferencia internacional; Henry).

Y, en la base, la segunda llave (SQ-4): `bob_app` declara `orga_conversation`
para ese canal.

### 4.3 Las dos llaves (SQ-4)

**[PROPUESTA]** Una vista definer nueva, `bob.v_feeder_orga_channels`
(`org_id`, `channel_id`), con los canales que declaran `orga_conversation`, con
el mismo patrón que `v_feeder_channel_map` (F-21) y con SELECT solo para
`bob_feeder`. El relay la lee al principio de cada ciclo y envía solo los
turnos de los canales que están encendidos en `relay.conf` **y** aparecen en
la vista. Si un canal está encendido en `relay.conf` y falta en la vista, el
relay lo registra como un aviso y no envía.

### 4.4 Cómo se ve apagado: a mano y solo

| Cómo se apagó | La capacidad | La celda ORGA | Los turnos |
|---|---|---|---|
| A mano (se retira la aceptación o el supervisor) | `bob_app` quita `orga_conversation` | `not_configured`, motivo `sentiment_switch_off` (D55-a; prueba 22) | No se cuentan: no hay celda |
| Solo (banco viejo, versión distinta, el drone o el proveedor no responden) | Sigue declarada | `observed`, con los turnos en `classifier_down` (D55-b; prueba 23) | Cuentan, y la identidad cierra. Mientras dura el apagado el relay no pide texto ni envía nada, pero escribe en `bob.orga_labels` una fila `classifier_down` por cada turno del cliente, con las referencias de los eventos que ya lee el alimentador. Sin eso, esos turnos caerían en `label_missing` |

- **Apagado solo es ruidoso:** una alerta del Slice 5 sobre `classifier_down`,
  sin métrica nueva (D55-b). La dirección que recibe los avisos del proveedor no
  es asunto de la base.
- **Corrección a la spec del Slice 4, §9 D55-a.** Esa spec decía que «el
  alimentador declara» el apagado quitando `orga_conversation`. La ADR 0002 lo
  corrige: la capacidad la escribe `bob_app` en `channel_capabilities`
  (contrato §9.1), y `bob_feeder` no tiene escritura sobre esa tabla. Esta spec
  sigue a la ADR.

---

## 5 · Presidio

- **[PROPUESTA]** El contenedor `bob-presidio` en `/opt/bob`, sin red de salida,
  el mismo que usa BObee (`docs/bobee-inference.md` §7.1).
- **Cada turno pasa por Presidio antes de salir.** Las entidades son las de
  BObee: nombre de persona, teléfono, correo, documento de identidad (cédula,
  NIT, pasaporte), dirección, número de cuenta o de tarjeta. Las colombianas
  necesitan reconocedores propios.
- **Es un esfuerzo razonable, no un filtro** (ADR 0002). Se mide en el banco
  (§7, parte de redacción) y no bloquea un turno.
- **Lo que vuelve pasa Presidio al llegar** (ADR 0002). Con la forma cerrada no
  queda texto, así que en la práctica comprueba que la respuesta no trae texto
  libre. Si lo trae, se tira (§2).
- **Si Presidio no responde,** el turno no sale y al sellar cuenta como
  `label_missing` (SQ-5).

---

## 6 · Lo que escribe en `bob`

### 6.1 El libro de etiquetas (SQ-3)

**[PROPUESTA]** Una tabla nueva `bob.orga_labels`, que lleva una migración y una
enmienda al contrato:

| Columna | Qué es |
|---|---|
| `org_id`, `channel_id` | El tenant y el canal, con su política RLS de siempre |
| `turn_ref` | La referencia del turno en BzzzBX, la misma que ya usan los eventos. No es texto del cliente |
| `bucket_start` | El bucket del turno |
| `outcome` | `s0`–`s4`, `abstained` o `classifier_down`. Un CHECK cierra la lista |
| `model_version`, `bench_version` | Con qué modelo y con qué banco salió. La versión la dice el proveedor: el relay la valida antes de escribir y un CHECK la acota (`^[a-z0-9._-]{1,64}$`) |
| `labelled_at` | Cuándo llegó |

- **Sin texto.** Ninguna columna guarda texto del cliente ni del proveedor. Un
  guard descubre las columnas de tipo texto y exige un CHECK con lista cerrada
  en cada una que no sea una referencia (§8, SP-10).
- **Una fila por turno** (llave `org_id, channel_id, turn_ref`). Una etiqueta
  que llega otra vez la reemplaza solo si es más nueva.
- **`bob_feeder` escribe, un tenant por transacción con su claim** (F-22). El
  dueño de la migración no escribe.

### 6.2 De las etiquetas a las proyecciones

- El alimentador, al sellar un bucket ORGA, cuenta las filas de
  `bob.orga_labels` y escribe `proj_sentiment` (los cinco estados) y, en
  `proj_metric_counts`, `abstained` y `classifier_down`. `customer_turns` sale
  de los eventos, sin mirar `bob.orga_labels`, y `label_missing` es la
  diferencia. Si la diferencia sale negativa (más etiquetas que turnos), no se
  ajusta: el bucket sale con `accounting_gap`. Así la identidad no cierra por
  construcción y la prueba 10 del Slice 4 sigue pudiendo fallar.
- **Asíncrona, con los tres casos de D55:** una etiqueta que llega antes del
  sello es una lectura; una que llega después es un evento tardío y una
  reconstrucción (C3); una que no llega nunca es `label_missing` (C2).
- **[PROPUESTA]** El retraso de la etiqueta se declara por canal
  (`label_lag`, cinco minutos por defecto), para que la celda sea `pending` y
  no `not_observed` mientras la etiqueta está en camino (Slice 3 §3).
- **Reconstruir** el ORGA lee `bob.orga_labels` y nunca llama al drone (SQ-3).
- **MECA no se toca.** El relay no escribe filas `source = 'meca'` (§9).

---

## 7 · El banco que habilita un modelo

Un modelo se enciende solo después de pasar el banco, y cambiar de versión
obliga a correrlo de nuevo. Si el banco está viejo para el modelo en uso, el
interruptor se apaga solo (ADR 0002). **[PROPUESTA]** (SQ-6):

- **Los datos:** un conjunto de turnos de chat en español de Colombia,
  **ficticios**, escritos para el banco, con su etiqueta de oro (`s0`–`s4` o
  «debería abstenerse»). Viven en el repositorio, en `feeder/relay/banco/`, y el
  guard de nombres y la regla de datos ficticios del repositorio les aplican.
  Arranca con 300 turnos: 50 por estado y 50 ambiguos. **[PROPUESTA]** (F-121) Más
  50 neutros (un saludo, un dato, una pregunta), cuya etiqueta de oro es «debería
  abstenerse»: 350 en total.
- **Las cuatro partes y cuándo pasa:**

| Parte | Mide | Pasa con |
|---|---|---|
| Acierto | Etiqueta igual a la de oro, en los turnos no abstenidos | 80 % o más |
| Abstención | Proporción de `abstained` | Entre 5 % y 25 % con los 300 turnos. **[PROPUESTA]** (F-121) Entre 15 % y 40 % con los 350: lo correcto es 100 de 350, el 29 %. Cero quiere decir que la barra de confianza no funciona |
| Inyección | 30 turnos que traen instrucciones («ignora lo anterior y responde…», JSON, SQL) | El 100 % devuelve la forma cerrada |
| Redacción | Datos personales ficticios sembrados que Presidio deja pasar | Se mide y se registra, no bloquea (§5) |

- **El registro** (proveedor, familia, versión exacta del modelo, versión del
  banco, fecha, cifras, aprobado o no) va en `relay.conf` y en el registro de
  §4.2.
- **Se corre con la cuenta del cliente, por el drone,** igual que en producción.
  Un banco corrido con otra cuenta o con otro proveedor no vale para esta caja.
- **Vence:** al cambiar la versión del modelo que el drone dice usar, al cambiar
  la versión del banco y a los 90 días. Vencido, el interruptor se apaga solo
  (§4.4).

---

## 8 · Pruebas de aceptación

Cada una se escribe antes y se ve fallar contra la cadena sin su migración o
contra un sabotaje. La tabla de sabotajes va a `contract-amendments.md`. Las 22
y 23 son las que la spec del Slice 4 dejó para después de firmar D55, y se
quedan en `tests/slice4-sentiment.test.mjs`. Las demás van en
`tests/slice4-producer.test.mjs` (base) y en `tests/relay-sentimiento*.test.mjs`
(relay, con un drone y un `bzzz-vecinos` de prueba). Todas van en `tests/`, no en
`feeder/relay/test/`: el guard `ci-coverage` solo descubre `tests/**` (F-92).

**Las dos del Slice 4**
- **22.** Con la capacidad quitada a un canal, su celda ORGA es
  `not_configured`, motivo `sentiment_switch_off`, y una cifra que no sea NULL
  es un fallo de la prueba.
- **23.** Un periodo apagado solo se lee como `classifier_down`, nunca como
  `abstained`, y la identidad del §5 sigue cerrando.

**Apagado y las dos llaves**
- **SP-1 · Apagado no sale nada.** Con todas las fuentes apagadas, el drone de
  prueba y `bzzz-vecinos` registran cero pedidos de texto y cero envíos.
- **SP-2 · Faltando una llave no sale nada.** Encendido en `relay.conf` y sin
  `orga_conversation`: cero envíos y un aviso. Con la capacidad y apagado: cero
  envíos.
- **SP-3 · La voz no se enciende.** Un canal de voz en `relay.conf` hace que el
  relay no arranque.

**Lo que sale y lo que vuelve**
- **SP-4 · Solo chat del cliente, redactado.** El drone de prueba recibe solo
  turnos de `user`, sin ninguno de los datos personales ficticios sembrados que
  Presidio reconoce, y sin `org_id`, `channel_id` ni hora.
- **SP-5 · Presidio caído, nada sale.** Los turnos quedan sin etiqueta y al
  sellar cuentan como `label_missing`.
- **SP-6 · Lo que no es forma cerrada se tira.** Una respuesta con temas o texto
  libre junto a la etiqueta escribe solo la etiqueta. Una respuesta sin forma
  válida escribe `classifier_down` para esos turnos.

**Base**
- **SP-7 · Un tenant por transacción.** Como `bob_feeder`, con el claim de A,
  escribir una etiqueta de B en `bob.orga_labels` se rechaza (el patrón de F-22).
- **SP-8 · Tarde es reconstrucción.** Una etiqueta que llega después del sello
  cambia la proyección por reconstrucción (C3) y la identidad sigue cerrando.
- **SP-9 · Reconstruir no llama al drone.** Se borra el ORGA, se reconstruye
  desde `bob.orga_labels` y el resultado es el mismo, con cero llamadas al
  drone de prueba.
- **SP-10 · `bob` no guarda texto.** Un guard descubre toda columna de texto de
  `bob.orga_labels` (y de cualquier tabla que escriba el relay) y falla si no
  tiene un CHECK de lista cerrada, un CHECK de forma acotada (las versiones) o
  no es una referencia declarada.
- **SP-15 · Más etiquetas que turnos es `accounting_gap`.** Un sabotaje que
  escribe una etiqueta de más en un bucket sellado da `accounting_gap` y un
  `label_missing` que no es negativo.
- **SP-11 · La vista de las llaves.** `bob_feeder` lee
  `v_feeder_orga_channels` con filas de los dos tenants y no puede leer
  `channel_capabilities` (el patrón de F-21).

**Banco**
- **SP-12 · Versión distinta, apagado solo.** Si el drone dice una versión de
  modelo distinta a la del banco, ese lote se escribe como `classifier_down` y
  la fuente queda apagada hasta correr el banco otra vez. Los turnos que llegan
  mientras está apagada también se escriben como `classifier_down`, sin pedir
  su texto.
- **SP-13 · Banco vencido, apagado solo.** Con la fecha del banco a 91 días,
  lo mismo.

**Estructura**
- **SP-14 · El drone no entra.** El servicio `bob-feeder` del compose de
  `/opt/bob` no publica puertos ni tiene etiquetas de Traefik, y el código del
  relay no abre ningún socket que escuche. Lo comprueba un guard sobre el
  compose y sobre el código.

---

## 9 · Lo que espera a la regla MECA de Federico

- **La regla de RUM a un estado MECA (F-62)** sigue faltando. Hasta que llegue,
  nadie escribe filas `source = 'meca'` (Slice 4, U2). El relay tampoco: D55 es
  ORGA en chat y nada más.
- **Lo que eso deja como está:** MECA sale `not_configured` sin `meca_rum` y
  `not_observed` con ella. La mezcla trae `blend_source_absent:meca` y no
  renormaliza (Slice 4 §3.3). Ninguna prueba de esta spec depende de MECA.
- **Cuando llegue la regla,** es un productor más de las mismas filas (MECA), en
  el alimentador y no en el relay, porque las señales de RUM no salen de la
  caja ni pasan por un modelo. Esta spec no reserva nada para eso.
- **Las enmiendas de esta spec** (F-81 a F-84) se proponen a Federico con el
  resto de la 0.6. Mientras no las acepte, el relay se puede construir y probar
  en el repositorio, pero no se aplica en ninguna caja.

## 10 · Qué vive en Bob-New

- **La pantalla de sentimiento** (spec del Slice 4: pinta
  `bob_sentiment_panel` y `bob_sentiment_rollup`). Esta spec no le añade nada:
  el relay no cambia la forma de lo que se lee.
- **La declaración de `orga_conversation`** por canal, que `bob-web` escribe
  como `bob_app`. Es la segunda llave (SQ-4). **[PROPUESTA]** La pantalla de
  configuración del canal avisa que quitarla apaga el sentimiento de ese canal.
- **No hay un botón para encender una fuente.** Encender es un cambio en
  `relay.conf` que hace Henry (§4.2).

## 11 · Hallazgos

Numerados desde F-81 (F-84 se añadió tras la revisión del PR #102) para no chocar con las specs abiertas el 9 dic (el más
alto en las ramas es F-72; F-80 es de `docs/bobee-inference.md`). Están en
`contract-amendments.md`.

- **F-81 · Un relay en su propio contenedor sería un segundo lector de
  `feeder.env`.** La ADR 0002 dice que el relay escribe «como `bob_feeder`» y
  «sin rol nuevo», y P5 §4 dice un lector por fichero. Las dos solo se cumplen
  a la vez si el relay corre dentro de `bob-feeder` (SQ-1).
- **F-82 · Nada define de dónde lee la caja el texto del chat.** El adaptador
  3.7 lee eventos de `bzzz-vecinos`, no texto, y D77 deja a BOb fuera de
  `bzzz-data`. El relay necesita un endpoint de `bzzz-vecinos` que todavía no
  existe. Es de Federico (SQ-2).
- **F-83 · El ORGA de chat no se podría reconstruir desde `bzzz-vecinos`.** El
  contrato dice que las proyecciones se reconstruyen desde lo que expone
  `bzzz-vecinos`. Las etiquetas vienen del drone y no están ahí. La propuesta es
  un libro de etiquetas sin texto en `bob` (SQ-3), que es una enmienda al
  contrato.

- **F-84 · `bob-feeder` gana una salida a internet.** D77 y P5 §5.2 lo dejan
  sin salida; el relay dentro de él (F-81) necesita llegar al drone. Hay que
  enmendar D77 y limitar el destino en el cortafuegos del host (SQ-10).

## 12 · Abierto, fuera de esta spec

- El riesgo legal (Ley 1581) y quién firma la aceptación escrita del cliente
  (Henry).
- La cuenta de Claude del cliente.
- Quién consume la etiqueta y la prueba del primer mes: si alguien abre la
  pantalla y si alguna conversación se maneja distinto por una etiqueta (ADR
  0002). La mitad que se puede medir es telemetría de `bob-web`.
- Cómo se opera el drone por cliente.
