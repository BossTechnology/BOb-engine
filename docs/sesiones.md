# Sesiones: qué se cuenta y de dónde sale

BOb-50, spec de la cifra «Sesiones» del tablero. **Solo documento: no hay código
ni migración.** Estado: propuesta; las decisiones del §6 son de Henry. Hallazgo:
F-107 en `Documentation/contract-amendments.md`.

## 1 · La definición

Henry, 16 dic (tarjeta BOb-50, hilo): «sesión son las conversaciones que está
atendiendo un agente».

Cómo se lee para construir:

- **Cuenta conversaciones, no agentes.** Los agentes conectados siguen en
  Disponibles (`bob_availability`).
- **Agente es humano o ASA.** Una conversación atendida por un bot o una IA
  cuenta igual que una atendida por una persona.
- **La cola no cuenta.** Una conversación que espera sin que nadie la atienda no
  es sesión. Su cifra es la de la cola (`proj_queue_snapshot.waiting`).
- **Una conversación es una sesión, aunque la atiendan dos.** Si pasa del ASA al
  humano, sigue siendo una. No se suma por actor.

Reemplaza la lectura anterior («sesión es igual agente») y lo que decía
`produccion.md` en sus secciones 4 y 6.

En el demo (guía, §5 y §6.1), Sesiones es la suma de las conversaciones vivas de
los canales activos, con panel de total, cambio en 30 min, pico de hoy,
promedio de 7 días y reparto por canal, y un límite inferior de fábrica de 650
(§3.6). El demo no dice cómo se cuenta.

## 2 · ¿El alimentador sabe qué conversaciones están abiertas y atendidas ahora?

**No.** Leído en el código de `main` (`00b2a88`):

| Qué hace falta | Qué hay | Dónde |
|---|---|---|
| Que una conversación se abrió | Febor emite `atencion.conversacion.abierta`, pero el alimentador la deja en `other` y la descarta a propósito | `tests/feeder-febor-vocabulary.test.mjs:93-97` |
| Que un humano o ASA la tomó | No hay evento de asignación, toma ni traspaso. Las clases que entiende el alimentador son turno del cliente, turno del negocio, cierre, detección, entrega, sonda, abandono en cola y foto de la cola | `feeder/event-mapping.mjs:264-283` |
| Que sigue abierta | Solo se sabe al cerrar (`atencion.conversacion.resuelta`, `pbx.llamada.contestada`). El estado por conversación vive en memoria durante una corrida y no se escribe en ningún lado | `feeder/reference-feeder.mjs:153, 172-176, 291-297` |
| Una conversación en WhatsApp | No hay id de conversación: se agrupa por contacto (hilo de contacto), con espera máxima de 24 h | `feeder/event-mapping.mjs:136-146` |
| Lo vivo del PBX | `proj_queue_snapshot` guarda por cola y bucket `waiting`, `agents_logged_in`, `agents_available` y `agents_on_call`. `agents_on_call` se parece a «llamadas atendidas ahora», pero es solo voz, solo humanos, por cola (un agente en dos colas cuenta dos) y sin ASA | `20261201110000_queue_snapshot.sql:35-57` |

Inferido, no comprobado: la única evidencia de que alguien atiende es un turno
del negocio o un cierre. Una conversación abierta y atendida que todavía no
cierra no se ve.

**Qué haría falta para «Ahora».** Un hecho por conversación que diga cuándo la
toma un humano o un ASA y cuándo la suelta (o se cierra), en `bzzz-vecinos`, y una
proyección nueva tipo foto: por canal y bucket, cuántas conversaciones estaban
abiertas y atendidas al final del bucket. Está fuera del contrato hoy y depende
de lo que Bzzz pueda emitir (§6, pregunta 3). No se debe inferir de los turnos:
una conversación callada cinco minutos no dejó de estar atendida.

## 3 · ¿Qué muestra en Hoy, Semana y Mes?

«Está atendiendo» es un instante; en un periodo no aplica tal cual. Propuesta:
**las conversaciones atendidas en el periodo**: las distintas que algún humano o
ASA atendió al menos una vez dentro de él.

Lo que ya existe no lo da:

| Cifra | Qué cuenta | Por qué no sirve tal cual |
|---|---|---|
| `proj_actor_metrics`, `handled` | Una por actor que tocó la interacción, escrita en el bucket del cierre | Cuenta dos veces si atendieron ASA y humano; deja fuera las que siguen abiertas al final del periodo |
| `proj_metric_counts.session_count` | El denominador del bucket: cierres o turnos del cliente, según la métrica | No es «conversaciones distintas»; se repite en cada fila de métrica del bucket |
| `bob_availability` | Capacidad: ASA vivos, personal en turno, usuarios por Little | Cuenta agentes, no conversaciones |

Para que el total del periodo se pueda sumar por buckets sin contar dos veces una
conversación que dura varios buckets, hay que elegir **en qué bucket cuenta**:

| Opción | Cuenta la conversación en | Se suma | Pierde |
|---|---|---|---|
| A · Primera atención (propuesta) | el bucket en que un humano o ASA la atiende por primera vez | sí | las que empezaron antes del periodo y siguen atendidas dentro de él |
| B · Cierre | el bucket del cierre | sí | las que siguen abiertas al final del periodo |
| C · Distintas exactas | cualquier bucket en que se atendió, sin repetir | no por buckets: hace falta un conteo aproximado (por ejemplo HLL) o leer eventos | nada, pero cuesta otra proyección o una extensión |

Se propone **A**: es la que más se parece a «atendidas en el periodo» en Hoy, y en
Semana y Mes la pérdida es solo el borde de inicio. Con B, Hoy por la mañana
mostraría casi cero hasta que cierren las primeras.

Con A, el panel del demo queda así:

| Pieza del panel | Ahora | Hoy, Semana, Mes |
|---|---|---|
| Total | foto de abiertas y atendidas (§2; hoy sin dato) | atendidas por primera vez en el periodo |
| Cambio en 30 min | foto contra la de hace 30 min | no aplica |
| Pico de hoy | la mayor foto del día | la mayor suma por hora del periodo |
| Promedio de 7 días | promedio de las fotos a esta hora | promedio diario de los 7 días anteriores |
| Por canal | por canal | por canal |

Mientras no exista la foto (§2), la casilla de **Ahora** dice que no hay dato. No
se pone el total de Hoy en su lugar.

## 4 · Ausente no es cero

Como el resto del tablero (D-14, Slice 3): sin capacidad declarada o sin la
fuente, la celda es `not_configured` o `not_observed`, con su motivo, nunca 0.
Un canal sin el hecho de atención (§2) no puede decir «0 sesiones».

## 5 · El umbral

El demo vigila Sesiones con un límite inferior. Cuando exista la cifra, el umbral
compara la del bucket (Hoy, por primera atención) o la foto (Ahora), en
`threshold_unit = 'count'` (llega con el ticket 0.2, `docs/umbral-duracion.md`). Se
decide al construirla.

## 6 · Decisiones y preguntas

Para Henry:

1. ¿Se confirma la lectura del §1 (conversaciones, humano o ASA, sin la cola, una
   por conversación aunque la atiendan dos)?
2. ¿Hoy, Semana y Mes muestran las atendidas por primera vez en el periodo
   (opción A del §3)?
3. ¿Cuenta ARep? La definición dice humano o ASA; ARep nunca se muestra en el
   tablero. Propuesta: no cuenta aparte; si la atiende ARep, cuenta por quien la
   atendió antes o después.

Para Federico (Bzzz), antes de construir:

4. ¿`atencion.conversacion.abierta` trae canal, id de conversación y quién la
   atiende? ¿Hay un evento de toma o traspaso a humano o ASA?
5. ¿`pbx.agentes.en_llamada` cuenta llamadas o agentes?
6. En WhatsApp, ¿hay algo más que el hilo de contacto para delimitar una
   conversación?

Sin la 4 no hay «Ahora». La opción A del §3 necesita al menos saber cuándo la
atiende un humano o ASA por primera vez: con lo que hay hoy, el primer turno del
negocio sirve de aproximación, pero no ve las conversaciones de voz atendidas
sin turno ni las que el ASA atiende sin escribir.

## 7 · Qué no hace esta spec

No crea proyección, migración ni pantalla. No cambia `session_count` ni
`handled`. La cifra sigue sin construirse hasta que se respondan 1, 2 y 4.
