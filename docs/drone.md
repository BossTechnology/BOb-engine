# BOb v1 · El drone de IA — spec

**Estado: ACEPTADA por Henry el 31 dic, DQ-1 a DQ-9 con la opción recomendada
(BOb-50).** Lo ya firmado no se
vuelve a preguntar: la ADR 0002 (el drone es un VPS por cliente, toda conexión
sale de la caja, Claude con la cuenta del cliente) y lo que Henry contestó el 23
dic: Claude directo; **el programa lo escribimos nosotros y el cliente opera el
servidor**.

**Qué es el drone.** Un programa pequeño en un servidor del cliente. Recibe de la
caja texto ya redactado, le hace una pregunta cerrada a Claude y devuelve la
respuesta. Tiene dos trabajos: etiquetar el sentimiento de un turno de chat, y las
dos preguntas de BObee (elegir una consulta y redactar la respuesta). No conoce a
`bob`, no guarda nada y no llama a la caja.

**Construir no enciende.** Mientras `relay.conf` e `inferencia.conf` no enciendan
una fuente o una organización, la caja no abre ninguna conexión al drone. Lo que
hace falta para encender está en `docs/slice-4-sentiment-producer.md` §4.2 y
`docs/bobee-inference.md` §7.3, y no cambia aquí.

**Hecho cuando:**
- las pruebas de §9 pasan, cada una vista fallar antes;
- los clientes que ya existen en la caja (`inferencia/bordes/drone.mjs` y los
  puertos de `feeder/relay/relay.mjs`) hablan con el drone real en una prueba, sin
  cambiar lo que hoy exigen;
- ningún texto de una conversación, una pregunta o una respuesta aparece en disco
  ni en un registro del drone;
- una persona del cliente puede instalarlo, comprobarlo y apagarlo con §10.

**Insumos.** ADR 0002, 0003 y 0005; `docs/slice-4-sentiment-producer.md` §2, §4.4 y
§7; `docs/bobee-inference.md` §2, §4 y §7. Lo que se afirma del proveedor se
consultó en su documentación pública el 24 dic 2026 (§12) y hay que volver a
mirarlo antes de encender.

---

## 1 · Lo que se decidió (DQ-1 a DQ-9, aceptadas el 31 dic)

| | Pregunta | Recomendada | Alternativa |
|---|---|---|---|
| DQ-1 | ¿Dónde vive el código? | **En BOb-engine, en `drone/`**, con su propio `package.json` y su propia imagen. Sus pruebas usan los clientes reales de la caja | Un repositorio aparte: el contrato quedaría partido en dos |
| DQ-2 | ¿Qué comprueba el banco: el modelo, o el modelo con sus instrucciones? | **Las dos cosas (§5).** El drone declara `modelo` como `<id del modelo>.<huella de sus instrucciones>`. Cambiar una instrucción apaga solo, igual que cambiar de modelo, y la caja no cambia | Solo el modelo, como hoy. Una instrucción nueva entraría en producción sin pasar por el banco (F-117) |
| DQ-3 | ¿Un turno por petición a Claude, o el lote entero en una? | **Un turno por petición.** Un mensaje con instrucciones escondidas solo puede dañar su propia etiqueta | El lote entero: más barato, pero un mensaje puede cambiar las etiquetas de los otros 99 |
| DQ-4 | ¿El drone guarda los lotes en disco? | **No, solo en memoria, diez minutos como máximo.** Si se reinicia, el lote se pierde y la caja lo cuenta como `classifier_down` | Una cola en disco: texto de clientes guardado en un segundo servidor |
| DQ-5 | ¿Quién firma los certificados? | **Nosotros, con una autoridad por cliente** cuya llave no vive ni en la caja ni en el drone. Cada lado genera su llave privada y solo envía la solicitud | Que los emita el cliente: quien opera el drone podría emitir un certificado que la caja acepte |
| DQ-6 | ¿Con qué modelos arranca? | **`claude-haiku-5-5` para sentimiento y `claude-sonnet-5-6` para BObee**: la familia pequeña y la intermedia de la ADR 0002. Los confirma el banco, no esta spec | Otra versión de las mismas familias |
| DQ-7 | ¿Se acepta la retención normal del proveedor? | **Sí, si queda escrita en la aceptación del cliente:** hasta 30 días, y hasta 2 años lo que sus sistemas marquen por uso indebido (F-119) | Exigir un acuerdo de retención cero. Lo contrata el cliente con el proveedor, puede tardar, y no cubre lo marcado |
| DQ-8 | ¿Quién puede entrar al drone? | **Solo el cliente.** Nosotros no tenemos acceso; para ayudar pedimos la salida de un comando de diagnóstico que no lleva texto | Un acceso nuestro para soporte. Más rápido, pero nos hace custodios de otro servidor con datos personales |
| DQ-9 | ¿Quién actualiza el programa? | **El cliente, con una imagen firmada que le entregamos.** No se actualiza solo | Actualización automática: cambiaría la huella (DQ-2) y apagaría la IA sin que nadie lo esperara |

---

## 2 · La forma

```
 CAJA (nuestra)                               DRONE (servidor del cliente)          PROVEEDOR
 relay ─────── mTLS, certificado «relay» ──►  :8443  /v1/sentimiento/*  ──HTTPS──►  API de Claude,
 inferencia ── mTLS, certificado «bobee» ──►  :8443  /v1/bobee/*        ──HTTPS──►  cuenta del cliente
```

- **Un drone, una caja, un cliente.** No hay nada que diga de qué organización es
  un pedido, porque solo puede ser de una.
- **La caja abre todas las conexiones** (ADR 0002). El drone no tiene la dirección
  de la caja, ni una credencial suya, ni un *callback*.
- **Entra una cosa:** el puerto 8443, y solo desde la dirección pública de la caja.
- **Sale una cosa:** `api.anthropic.com:443`, más el DNS y la hora. Lo limita el
  cortafuegos del servidor, no el programa.
- **Lo que entra no es de confianza.** El texto puede traer órdenes escritas para
  el modelo. Va siempre como dato, nunca dentro de las instrucciones (§4), y
  ninguna petición lleva herramientas: lo peor que logra es una etiqueta o una
  respuesta equivocada, que la caja vuelve a validar.

---

## 3 · El contrato

JSON sobre HTTPS, TLS 1.2 o más, con certificado de cliente. Es el que ya usan
`inferencia/bordes/drone.mjs` y los puertos `version`, `empujar` y `jalar` del relay.

| Ruta | Certificado | Recibe | Devuelve |
|---|---|---|---|
| `GET /v1/sentimiento/version` | `relay` | — | `200 {modelo}` |
| `POST /v1/sentimiento/lotes` | `relay` | `{turnos:[{ref,texto}]}`, de 1 a 100 | `202 {lote}` |
| `GET /v1/sentimiento/lotes/<id>` | `relay` | — | `202 {lote}` mientras trabaja; `200 {etiquetas:[{ref,etiqueta,modelo}]}` |
| `GET /v1/bobee/version` | `bobee` | — | `200 {modelo}` |
| `POST /v1/bobee/elegir` | `bobee` | `{pregunta,catalogo,canales}` | `200 {modelo,plan}` o `202 {trabajo}` |
| `POST /v1/bobee/redactar` | `bobee` | `{pregunta,instrucciones,consulta,parametros,filas}` | `200 {modelo,texto}` o `202 {trabajo}` |
| `GET /v1/trabajos/<id>` | `bobee` | — | `202 {trabajo}` o la respuesta del trabajo |
| `GET /salud` | cualquiera de los dos | — | `200 {programa,sentimiento,bobee}` con la versión del programa y los dos `modelo` |

**Reglas**
- **Cada certificado abre solo sus rutas.** El del relay no puede preguntar por
  BObee, ni al revés; un lote o un trabajo solo lo lee el certificado que lo creó.
- **Los ids** son 128 bits al azar en hexadecimal: caben en el
  `^[A-Za-z0-9_-]{1,64}$` que exige la caja.
- **Forma cerrada al entrar.** Una clave de más, una `ref` repetida o un tipo
  equivocado es `400`, y no se llama a Claude.
- **Topes:** 2 MiB por lote, 1 MiB por pedido de BObee, 8.000 caracteres por turno y
  64 KiB por respuesta de BObee, que es donde corta la caja. Pasado un tope es `413`, salvo
  un turno demasiado largo, que se queda sin etiqueta y no tumba el lote.
- **Un turno sin respuesta no aparece en `etiquetas`.** No se inventa
  `abstained`: abstenerse es una respuesta del modelo; no contestar es un fallo, y
  el relay ya cuenta el que falta como `classifier_down`.
- **Leer un lote no lo borra**, porque la respuesta puede perderse en el camino. Se
  borra a los diez minutos de llegar, el doble del plazo del relay (cinco).
- **Un lote o un trabajo que ya no existe es `404`.** El relay lo cuenta al vencer
  su plazo.
- **Lleno es `503`,** no una espera: más de 20 lotes en memoria u ocho pedidos de
  BObee a la vez.
- **Los errores son un código** (`{error:"forma"}`), sin eco de lo recibido.

---

## 4 · Lo que se le pide a Claude

Todo por la API de mensajes, con el SDK oficial, sin herramientas, sin
conversación: cada petición empieza de cero.

| | Sentimiento | BObee · elegir | BObee · redactar |
|---|---|---|---|
| Familia | pequeña | intermedia | intermedia |
| Instrucciones fijas | qué es cada estado (contrato §3.3) y cuándo abstenerse | qué es un plan y cuándo decir que ninguna consulta sirve | contestar solo con los conteos |
| Dato | un turno | la pregunta, el catálogo y los alias de canal | la pregunta, las instrucciones de la caja y las filas |
| Salida estructurada | `{etiqueta}`, lista cerrada de seis | `{consulta, parametros}` o ninguna | `{texto}` |
| Esfuerzo | bajo | bajo | bajo |

- **Salida estructurada en las tres.** Aun así se comprueba el motivo de parada: solo vale
  `end_turn`. Una negativa, un corte por tamaño o un esquema no cumplido es «sin
  respuesta».
- **El esquema no lleva datos.** El proveedor lo guarda hasta 24 horas aparte de los
  mensajes. Por eso los alias de canal van en el mensaje y no en el esquema.
- **Cuando ninguna consulta sirve,** `elegir` devuelve `plan: null` y la caja contesta
  que no sabe. Es una respuesta correcta, no un error.
- **Sin modelo de respaldo.** El proveedor permite que otro modelo conteste cuando el
  primero se niega. Aquí no se usa: contestaría uno que no pasó el banco.
- **Lo que no se usa,** porque guarda contenido del lado del proveedor: lotes
  asíncronos, archivos, hilos y ejecución de código. Los lotes asíncronos costarían la mitad,
  pero pueden tardar horas y el relay espera cinco minutos.
- **Reintentos:** uno, y solo si cabe en el plazo. Un `401`, un `403` o un `404` no se
  reintenta: es la llave o el modelo, y se ve en `/salud` y en el registro.
- **Ocho peticiones a la vez** para sentimiento. BObee tiene sus propios cupos: un lote
  grande no hace esperar a una persona.

**El plazo de BObee es corto (F-118).** La caja da 10 segundos a cada viaje, dentro de
los 30 que espera `bob-web`. El drone corta la petición a los 9 segundos y contesta
`504`. La familia intermedia de hoy siempre razona antes de contestar y no
se puede apagar; si 9 segundos alcanzan se mide en el banco, no se supone.

---

## 5 · La versión que se declara (DQ-2)

La caja compara `modelo` con el del banco y se apaga sola si no es igual. Eso cubre
un cambio de modelo, pero no un cambio en lo que se le pide.

- `modelo` pasa a ser `<id del modelo>.<huella>`, por ejemplo
  `claude-haiku-5-5.3f9a1c07`. La huella son los primeros 8 caracteres del SHA-256 de lo que
  fija la respuesta de ese trabajo: instrucciones, esquema, esfuerzo y topes.
- Cabe en el `^[a-z0-9._-]{1,64}$` que ya exigen el relay y el CHECK previsto para
  `bob.orga_labels`. **La caja no cambia.**
- El id del modelo **sale de la respuesta de Claude**, no de la configuración. Si
  contesta otro, la caja lo ve y se apaga.
- BObee tiene una sola huella para sus dos preguntas: comparten banco.
- **Lo que la huella no ve:** el catálogo y las instrucciones de redacción, que
  viajan desde la caja. Un guard en CI guarda la huella de esos dos textos junto al
  banco y falla si cambian sin que cambie la versión del banco.
- **Retiro de un modelo.** El proveedor avisa con al menos 60 días, por correo, a la
  cuenta del cliente. Quien lo recibe nos lo reenvía; el banco del modelo nuevo se
  corre antes de esa fecha. Según lo publicado hoy, los dos de DQ-6 no se retiran
  antes de octubre y de diciembre de 2027.

---

## 6 · Lo que el drone no guarda ni registra

- **Nada en disco.** Raíz de solo lectura, sin volúmenes de datos, sin *swap* para el
  contenedor y sin volcados de memoria. Un lote vive en memoria, como máximo diez minutos.
- **El registro lleva:** hora, ruta, código, cuántos turnos, cuántos sin respuesta y por
  qué código, duración, tokens y el `modelo`. **Nunca** el texto, la pregunta, la
  respuesta, las filas, una `ref`, la llave ni el mensaje de error del proveedor.
- **El registro del SDK está apagado,** y el programa no arranca si alguien lo enciende
  por variable de entorno: en modo detallado escribe el cuerpo de las peticiones.
- **Lo que guarda el proveedor es otra cosa** y no lo controla el drone (DQ-7, F-119).

---

## 7 · Secretos y certificados

| Qué | Dónde | Quién lo crea |
|---|---|---|
| Llave de la API de Claude | `/opt/drone/secrets/claude.key`, modo 0400 | El cliente, en un espacio de trabajo solo para esto y con tope de gasto |
| Certificado y llave del drone | `/opt/drone/secrets/` | La llave, el drone; la firma, nosotros |
| Certificados `relay` y `bobee` | En la caja, un lector cada uno (`drone-relay.env`, `drone-inferencia.env`) | La llave, la caja; la firma, nosotros |
| La autoridad que firma | Fuera de los dos servidores, en custodia de Henry | Nosotros, una por cliente |

- **El cliente nunca nos envía la llave de Claude**, ni nosotros la pedimos. El programa
  la lee de un fichero, no de una variable, y no arranca si otros usuarios pueden leerlo.
- **Los certificados vencen al año.** El drone lo avisa en `/salud` y en el registro
  desde 30 días antes. Vencido, la caja no conecta y se cuenta como `classifier_down`.
- **Revocar** es firmar de nuevo con otra autoridad y cambiar `ca.pem` en los dos lados.
  Cada autoridad es de un solo cliente y firma tres certificados: no hay lista de
  revocación que consultar ni que olvidar (F-122).

---

## 8 · Qué pasa cuando algo falla

| Falla | El drone | La caja |
|---|---|---|
| Claude no responde o está saturado | Un reintento; después, turnos sin respuesta | `classifier_down`; BObee «no disponible» |
| La llave no vale o se acabó el saldo | Lo mismo, y `/salud` lo dice | Lo mismo, hasta arreglarlo |
| Se reinicia con lotes dentro | Los olvida | `classifier_down` al vencer el plazo |
| Cambia el modelo o una instrucción | Declara otro `modelo` | Se apaga sola hasta que haya otro banco |
| El servidor está caído | — | `classifier_down`; BObee «no disponible». El tablero sigue funcionando |

Ninguna de estas detiene a BOb ni toca los datos ya escritos.

---

## 9 · Pruebas de aceptación

En `tests/drone*.test.mjs`, con un proveedor de prueba local. Ninguna prueba de CI
necesita una llave ni obtiene una respuesta de Claude. Una sola llega hasta la API:
`drone/probar-imagen.sh` corre `comprobar` con una llave falsa y un texto inventado, y
espera el rechazo.

- **DP-1 · Habla con la caja real.** `crearDrone` de `inferencia/bordes/` y
  `crearRelay` completan sus viajes contra el drone levantado de verdad, con mTLS.
- **DP-2 · Sin certificado no se entra.** Sin certificado, con uno de otra autoridad
  o vencido, no hay respuesta.
- **DP-3 · Cada certificado, sus rutas.** El de `relay` recibe `403` en BObee, y al revés.
  Un lote ajeno es `404`.
- **DP-4 · Forma cerrada al entrar.** Cada forma inválida es `400` o `413`, y el
  proveedor de prueba registra cero llamadas.
- **DP-5 · Una instrucción en un turno no toca a otro.** Cada petición al proveedor
  lleva exactamente un turno, y el texto nunca está en las instrucciones.
- **DP-6 · Lo que no es `end_turn` no es respuesta.** Negativa, corte y esquema no
  cumplido dejan el turno fuera de `etiquetas`; ninguno sale `abstained`.
- **DP-7 · La huella cambia.** Cambiar una instrucción, el esquema o el esfuerzo
  cambia `modelo`; reiniciar no.
- **DP-8 · Otro modelo se ve.** Si el proveedor contesta con otro id, ese es el
  que se declara, y el relay se apaga solo.
- **DP-9 · Nada queda.** Tras un lote y una pregunta con un texto reconocible, el texto
  no está en el registro ni en ningún fichero, tampoco cuando el proveedor falla
  devolviendo ese texto en su error.
- **DP-10 · Diez minutos.** Un lote vencido es `404` y su texto ya no está en memoria.
- **DP-11 · No arranca mal puesto.** Llave legible por otros, llave en una variable,
  registro del SDK encendido o certificado ausente: sale con un código claro.
- **DP-12 · Los topes.** El lote 21 y el noveno pedido de BObee reciben `503`; un
  lote grande no retrasa a BObee.
- **DP-13 · El plazo.** Con un proveedor lento, `elegir` contesta antes de los 10
  segundos de la caja.

**El banco** no es una prueba de CI: corre por el drone, con la cuenta del cliente
(slice-4-sentiment-producer §7 y bobee-inference §7.2), y además mide la
duración de cada viaje y el gasto.

---

## 10 · Para el cliente: instalar y operar

Esta sección se entrega al cliente con la imagen. Los comandos de instalar y comprobar
los corre CI contra la imagen en cada cambio (`drone/probar-imagen.sh`).

**Lo que pone el cliente**
1. **Un servidor solo para esto.** Propuesta, por confirmar con la imagen real: Linux
   de 64 bits con soporte vigente, 2 procesadores, 2 GB de memoria, 20 GB de disco, Docker y
   una dirección pública fija.
2. **Una cuenta de API de Claude** a nombre de la empresa, con un espacio de trabajo solo
   para el drone y un tope de gasto mensual.
3. **Dos personas con nombre:** quien opera el servidor y quien recibe los correos del
   proveedor (retiro de modelos, facturación).

**Instalar**
1. Crear el servidor y cerrar el cortafuegos: entra el puerto 8443 solo desde la
   dirección de la caja, que les damos; entra SSH solo desde su red; sale el 443
   hacia `api.anthropic.com`, el DNS y la hora.
2. Cargar la imagen que les entregamos y comprobar su firma.
3. Generar el certificado en el servidor y enviarnos **solo la solicitud**, nunca la
   llave. Les devolvemos el certificado firmado.
4. Guardar la llave de Claude en su fichero. No se envía por correo ni por chat.
5. Arrancar y correr la comprobación.

```bash
sudo install -d -m 0750 -o 65534 -g 65534 /opt/drone/secrets
# paso 3: la llave se queda aquí; nos envían solo /opt/drone/drone.csr
sudo openssl req -newkey rsa:3072 -nodes -subj /CN=drone \
  -keyout /opt/drone/secrets/drone.key -out /opt/drone/drone.csr
# les devolvemos ca.pem y drone.pem: van en /opt/drone/secrets/
# paso 4: pegar la llave de Claude en una sola línea, guardar y cerrar
sudo nano /opt/drone/secrets/claude.key
sudo chown -R 65534:65534 /opt/drone/secrets
sudo chmod 0400 /opt/drone/secrets/claude.key /opt/drone/secrets/drone.key
# paso 5, desde la carpeta del compose.yml, con DRONE_IMAGEN en su fichero .env
docker compose up -d
docker compose run --rm drone comprobar
```

**Comprobar.** El último comando revisa ficheros, permisos, vencimiento del certificado
y salida al proveedor, y hace dos peticiones con textos inventados. Termina con
`"que":"todo","bien":true`; si no, `error` dice qué parte falla. No imprime secretos y su
salida se nos puede enviar. La prueba desde la caja la hacemos nosotros.

**Operar**

| Cuándo | Qué |
|---|---|
| Cada semana | Que el programa siga arriba y que el gasto sea el esperado |
| Cada mes | Actualizaciones de seguridad del sistema. Reiniciar no necesita aviso |
| Al recibir una imagen nuestra | Instalarla en la fecha acordada: puede exigir repetir el banco |
| Al recibir un aviso de retiro de modelo | Reenviárnoslo ese mismo día |
| Una vez al año | Renovar el certificado |
| Si se sospecha de la llave | Anularla en la consola del proveedor, crear otra y reiniciar |

**Apagar.** Detener el programa basta: BOb sigue funcionando sin IA. Para retirar el
permiso de forma definitiva hay que avisarnos, porque el interruptor está en la caja.

**Lo que no hay que hacer:** abrir el puerto a internet, encender registros de depuración,
hacer copias de la memoria, instalar otra cosa en ese servidor ni usar esa llave para otro
fin.

---

## 11 · Costo, a ojo

Con los precios publicados el 24 dic 2026 (familia pequeña, 0,10 y 0,50 dólares por
millón de tokens de entrada y de salida; intermedia, 2 y 10). **Son estimaciones,
no mediciones**; el banco da la cifra real.

| | Supuesto | Costo aproximado |
|---|---|---|
| 1.000 turnos de sentimiento | 1.000 tokens de entrada y 150 de salida por turno | 0,18 dólares |
| Una pregunta de BObee | Dos viajes, 9.000 de entrada y 800 de salida | 0,03 dólares |
| Una pregunta con 500 filas | 33.000 de entrada y 800 de salida | 0,07 dólares |

El servidor se paga aparte. El tope de gasto de la cuenta es la defensa, no esta tabla.

---

## 12 · Hallazgos, y lo que queda fuera

- **F-117 · El banco no ve un cambio de instrucciones.** La caja compara solo el
  modelo. Se resuelve en §5 sin tocar la caja, con DQ-2, aceptada el 31 dic.
- **F-118 · Nadie ha medido si 10 segundos alcanzan** para un viaje de BObee con la
  familia intermedia, que siempre razona. Si no alcanzan, hay que mover el reparto de los
  30 segundos de `bob-web` o usar la familia pequeña para elegir.
- **F-119 · La aceptación del cliente no nombra la retención del proveedor.** Por
  defecto, hasta 30 días, y hasta 2 años lo marcado por uso indebido. Ni la ADR 0002 ni el
  pedido de aceptación lo dicen. Tiene que estar escrito antes de firmar.

Están en `Documentation/contract-amendments.md`.

**Fuera de esta spec:** temas y alucinaciones, que usarían el mismo drone con rutas
nuevas (ADR 0005 y 0006); la salida de la caja hacia el drone (F-84, de Federico); la
imagen del servicio de BObee (F-93); el umbral del banco (F-115); y el riesgo legal
de la transferencia internacional, que es de Henry.

**Consultado el 24 dic 2026, en la documentación pública del proveedor:** modelos y
precios (`platform.claude.com/docs/en/about-claude/models/overview`), retiro de modelos
(`…/about-claude/model-deprecations`), salida estructurada
(`…/build-with-claude/structured-outputs`), retención de la API
(`…/manage-claude/api-and-data-retention`) y retención comercial
(`privacy.claude.com`, artículo 7996866).
