# BOb v1 · BObee · El servicio de inferencia en la caja — spec decidida

**Estado: DECIDIDA (12 dic). Henry aceptó BQ-1 a BQ-8 como se recomiendan; se construye apagado.**
Lo marcado **[PROPUESTA]** que BQ-1 a BQ-8 no cubren sigue abierto.
La forma viene de la ADR 0003 (BObee: la inferencia vive en la caja y
`bob_ai_ro` se enciende cuando un test lo prueba) y de la ADR 0002 (D55: el
drone de IA), las dos firmadas por Henry el 7 dic y ya en `main`. Esta spec no cambia esas decisiones: las traduce a un servicio,
una migración y unas pruebas, y marca con **[PROPUESTA]** lo que las ADR no
dicen. Lo que tiene que decidir Henry está en §1, cada pregunta con la opción
recomendada.

**Todo se construye apagado.** El interruptor de BObee empieza apagado y el
paso que da LOGIN a `bob_ai_ro` lo corre Henry en la caja solo cuando lo decide
(ADR 0003; §6 explica por qué es un paso de aprovisionamiento y no la
migración). Construir el servicio no enciende nada. Nada de esto toca
`scripts/instalar-bob.sh`, `supabase/provision/install-chain.sha256` ni
`scripts/f58/`, y no entra en ninguna ventana de instalación abierta.

**Qué es BObee aquí.** Un usuario de una organización le hace una pregunta en
lenguaje natural a la web (`bob-web`, en Bob-New). El servicio de inferencia,
en `/opt/bob` y al lado de la caja, la redacta con Presidio y la envía al drone.
El drone le pide a Claude que elija una consulta de un catálogo cerrado. El
servicio corre esa consulta como `bob_ai_ro` sobre las vistas `v_ai_*` de su
tenant, envía los conteos al drone para que Claude redacte la respuesta, pasa
esa respuesta por Presidio y se la devuelve a la web. El modelo nunca escribe
SQL y el drone nunca toca Postgres.

**Hecho cuando:**
- las pruebas de §8 pasan, y las dos que pide la ADR 0003 (§8.1, BI-1 y BS-1)
  se vieron fallar antes, con el resultado guardado en
  `Documentation/contract-amendments.md`;
- ningún texto que produce el modelo llega al texto de una consulta, ni como
  filtro ni como nombre de columna (§4);
- dos requests de dos tenants sobre la misma conexión del pool no se ven
  entre sí, y la base lo comprueba por su lado (§5, §6);
- con el interruptor apagado, el servicio no abre ninguna conexión hacia el
  drone (§7.3);
- `bob_ai_ro` sigue en NOLOGIN y CONNECTION LIMIT 0 en toda caja donde Henry
  no haya corrido el paso de LOGIN de §6.3.

**Insumos.**
- ADR 0003 y ADR 0002 (en `main`).
- `docs/p5-application-layer.md` §3.1 (los tres roles), §3.3 (cómo cada rol
  pasa la RLS y la condición I-1 para dar LOGIN a `bob_ai_ro`), §3.4 (lo que
  ningún componente tiene), §4 (secretos, un lector por fichero) y §5.2 (redes,
  D77: el servicio de inferencia «no lo ubica D77»).
- `ESTADO.md`: «Condición para darle LOGIN a `bob_ai_ro`».
- `docs/slice-3-absent-not-zero.md` §7 y §11 (R6: la cara de BObee es una vista
  definer que filtra por el claim).
- Migración `20261121200100_slice3_cell_state.sql`: `bob.bob_ai_cell_state()` y
  `bob.v_ai_cell_state`, hoy la única vista `v_ai_*`.
- Guards que ya existen: `tests/p5-roles.test.mjs` («bob_ai_ro reads exactly the
  v_ai_* views», IR-1) y `tests/tenancy.test.mjs` (R6, descubre todas las
  `v_ai_*` y sus funciones definer).

---

## 1 · Preguntas para Henry (BQ-1 a BQ-8)

| | Pregunta | Recomendada | Alternativa |
|---|---|---|---|
| BQ-1 | ¿Dónde vive el código del servicio? | **En BOb-engine, en `inferencia/`**, al lado de `feeder/`. Tiene un rol de la base, sus pruebas necesitan la cadena de migraciones y la del §8.1 vive con la migración de §6. Bob-New solo tiene la pantalla y la ruta (§9) | En Bob-New, junto a `bob-web`. Pero `bob-web` corre como `bob_app`, y un solo contenedor terminaría con dos credenciales |
| BQ-2 | ¿La base se defiende sola del salto de tenant, o confía en que el servicio fija bien el claim? | **Se defiende sola (§6):** una función `bob.ai_org()` que lee solo el claim plural, rechaza la sesión si el singular trae algo y exige un sello de la transacción en curso. Las vistas `v_ai_*` leen el tenant de ella y no de `auth.jwt()`. Así BI-1 puede fallar hoy y pasar después | Solo la disciplina del servicio y su prueba de integración (BS-1). Pero entonces la prueba de base de la ADR 0003 no tiene nada en la base que la haga pasar |
| BQ-3 | ¿Con qué catálogo arranca? | **Las cuatro consultas de §4.2**, todas sobre `v_ai_cell_state`, que es la única vista que existe. Crecer quiere decir una vista `v_ai_*` nueva (migración) más una entrada en el catálogo | Esperar a tener más vistas `v_ai_*` antes de construir el servicio |
| BQ-4 | ¿Cómo sabe el servicio quién pregunta? | **`bob-web` le reenvía el JWT del usuario y el servicio lo valida contra GoTrue de la caja**, por la red interna. El tenant sale del token validado y nunca del cuerpo del request | Un secreto compartido entre `bob-web` y el servicio, con el `org_id` en el cuerpo. Es un secreto más, y con él `bob-web` podría preguntar por cualquier tenant |
| BQ-5 | ¿En qué redes va? | **En `bzzz-vecina-bob`** (para `supabase-db` y GoTrue, como `bob-web` y `bob-feeder`) y **en una red de salida limitada al drone por el cortafuegos del host** (una red Docker no filtra por destino). Es una enmienda a P5 §5.2, que no ubicaba el servicio. Nunca en `bzzz-app`, `bzzz-data` ni `bzzz-edge`, y sin etiquetas de Traefik | Detrás del gate de la caja (Traefik). No hace falta: solo `bob-web` lo llama |
| BQ-6 | ¿Cómo es el interruptor de BObee? | **Uno por organización, en la configuración del servicio en `/opt/bob`**, apagado por defecto, igual que `sentimiento` vive en el relay (D55-a). Para encenderlo hacen falta: la cuenta de Claude del cliente, su aceptación escrita, un banco vigente para el modelo (§7.2), el riesgo legal cerrado (Henry) y el paso de LOGIN de §6.3 corrido | Un interruptor guardado en `bob`. Haría que `bob_app` pudiera encenderlo, y la ADR 0002 deja los interruptores fuera de `bob` |
| BQ-7 | ¿Cuántas conexiones admite `bob_ai_ro`? | **CONNECTION LIMIT 4**, con un pool de ese tamaño. BObee es interactivo y de poco volumen; el límite acota lo que puede hacer una credencial robada | Sin límite. No hay razón para eso |
| BQ-8 | ¿Qué pasa si Presidio no responde? | **El servicio contesta «no disponible» y no envía nada.** Una pregunta sin redactar no sale nunca | Enviarla sin redactar, con un aviso. Rompe la ADR 0003 |

---

## 2 · La forma

```
 navegador ──► bob-web (Bob-New, bob_app) ──JWT del usuario──► inferencia (/opt/bob, bob_ai_ro)
                                                                   │  1. valida el JWT con GoTrue
                                                                   │  2. Presidio sobre la pregunta
                                                                   │  3. ──► drone: pregunta redactada + catálogo
                                                                   │     ◄── plan {consulta, parámetros}
                                                                   │  4. valida el plan contra el catálogo
                                                                   │  5. BEGIN READ ONLY; claim local; consulta fija; COMMIT
                                                                   │  6. ──► drone: pregunta redactada + conteos
                                                                   │     ◄── respuesta en texto
                                                                   │  7. Presidio sobre la respuesta
 navegador ◄── bob-web ◄───────────────────────────────────────────┘
```

- **La caja abre todas las conexiones.** El servicio llama al drone por HTTPS
  con mTLS, empuja y jala. El drone no abre ninguna conexión hacia la caja y no
  tiene ninguna credencial de Postgres (ADR 0002). **[PROPUESTA]** Si el drone
  tarda, el servicio vuelve a preguntar (*long poll*) sobre la misma conexión
  saliente; nunca se registra un *callback*.
- **Dos viajes al drone por pregunta.** El modelo elige la consulta antes de ver
  los datos (paso 3) y redacta después de verlos (paso 6). Esa separación es la
  que garantiza que lo que el modelo escribe no llega nunca al SQL.
- **Qué sale de la caja:** la pregunta redactada, la descripción del catálogo
  (ids, parámetros y listas cerradas, sin datos) y los conteos que devolvió la
  consulta. No salen nombres de canal ni `display_name`: la vista
  `v_ai_cell_state` no los tiene (Slice 3 §7). **[PROPUESTA]** Los `channel_id`
  salen como un alias por respuesta (`canal-1`, `canal-2`), y el servicio los
  traduce de vuelta antes de entregar la respuesta a `bob-web`.
- **Familia de modelos:** la intermedia (ADR 0002), con la cuenta del cliente.

---

## 3 · El servicio

**[PROPUESTA]** Un proceso Node en su propio contenedor, `bob-inferencia`, del
compose de `/opt/bob`. Corre como un usuario sin privilegios, con la raíz de
solo lectura, como la imagen del alimentador.

| Lee | De | Para qué |
|---|---|---|
| `/opt/bob/secrets/ai-ro.env` | Solo él (P5 §4: un lector por fichero) | La contraseña de `bob_ai_ro` |
| `/opt/bob/secrets/drone-inferencia.env` | Solo él. El relay de sentimiento tiene su propio certificado, para no romper la regla de un lector por fichero | El certificado de cliente mTLS hacia el drone |
| `/opt/bob/inferencia.conf` | Solo él | El interruptor por organización, la dirección del drone y el registro del banco vigente (§7.2) |

- **No tiene:** la service role, la credencial de `bob_migrador`, la de
  `bob_app` ni la de `bob_feeder` (P5 §3.4). No guarda la pregunta ni la
  respuesta en disco.
- **Registros:** id de la consulta, parámetros validados, `org_id`, latencias y
  resultado (respondida, rechazada, no disponible). **Nunca** el texto de la
  pregunta ni el de la respuesta, ni antes ni después de redactar.
- **Límites:** la pregunta tiene como máximo 500 caracteres; la consulta,
  `statement_timeout` de 2 s; el resultado, 500 filas como máximo, y si hay más
  se contesta «demasiado amplio, acota el canal o la métrica».

---

## 4 · El catálogo cerrado

### 4.1 La regla

- **El modelo devuelve un plan y nada más:** `{ "consulta": "<id>",
  "parametros": { … } }`, en JSON. El servicio lo valida con un esquema
  estricto: el id tiene que estar en el catálogo, cada parámetro en su lista
  cerrada y no puede sobrar ninguna clave. Si algo falla, la pregunta se
  rechaza y no se corre ninguna consulta. No se hace un segundo intento con el
  error, para que el modelo no pueda ir tanteando el esquema.
- **El texto de cada consulta es una constante del código**, con parámetros
  `$1…$n` enlazados por el driver. No se interpola nada, ni un nombre de
  columna ni un `ORDER BY`. Una prueba lo comprueba (§8.2, BS-3).
- **Las listas cerradas salen del código o de la base, nunca del modelo:**
  - `metric`: las métricas del catálogo de celdas (Slice 3), copiadas al código
    y comprobadas contra la base en la prueba BS-3;
  - `actor_type`: `user`, `human`, `asa`, `arep`;
  - `state`: los seis estados de la celda (Slice 3 §2);
  - `canal`: un alias de los que devolvió para esta organización la consulta
    `canales` (la primera que se corre en cada pregunta), traducido al
    `channel_id` por el servicio. Un alias que no esté en esa lista se
    rechaza.
- **Si BObee no alcanza, crece el catálogo** (ADR 0003). Nunca se abre el SQL.

### 4.2 Las consultas de arranque (BQ-3)

`v_ai_cell_state` devuelve las celdas de hoy de la organización del claim. «Hoy»
empieza a la medianoche de `organizations.time_zone`, UTC si nadie la fijó
(F-120). Las cuatro consultas leen solo esa vista:

| id | Parámetros | Qué devuelve |
|---|---|---|
| `canales` | ninguno | Los canales con celdas hoy, como alias. Siempre se corre primero |
| `estado_metrica` | `metric`, `actor_type`, `canal` (opcional) | Por canal y hora local: el estado de la hora con la regla de `bob_cell_rollup`, el desglose de estados con sus motivos, el valor y el promedio en segundos si es una duración |
| `celdas_por_estado` | `state`, `metric` (opcional) | Cuántas celdas hay en ese estado, por canal y métrica |
| `resumen_hoy` | `canal` (opcional) | Por métrica y `actor_type`: la suma de `value` en las celdas observadas, cuántas celdas hay en cada estado y el promedio en segundos si es una duración |

- **En una duración, `value` es la cantidad de muestras, no el tiempo** (F-124). El
  tiempo va aparte, en `segundos_promedio`: la suma de los milisegundos entre las muestras.
- **El vocabulario de la celda llega intacto al modelo.** Un `not_observed` no
  es un cero y un `not_configured` trae sus motivos. Lo que se le pide al modelo
  en el paso 6 incluye esa regla, y el banco (§7.2) tiene preguntas que la
  comprueban.

---

## 5 · Cómo el servicio fija el tenant

Cada request corre en **su propia transacción explícita**, y nunca en
*autocommit*. Con `set_config(…, true)` fuera de un `BEGIN`, el claim se
deshace con la sentencia y la consulta siguiente ya no lo tiene.

```sql
BEGIN READ ONLY;
SELECT set_config('request.jwt.claim',  '',  true);           -- el singular, vacío
SELECT set_config('request.jwt.claims',
                  json_build_object('org_id', $1,
                                    'bob_tx', bob.ai_tx_seal())::text,
                  true);                                       -- §6
SELECT … FROM bob.v_ai_cell_state …;                           -- la consulta del catálogo
COMMIT;
```

- `$1` es el `org_id` del JWT validado (BQ-4), nunca un valor que viene del
  cuerpo del request ni del modelo.
- **Lee de vuelta antes de consultar.** Antes de la consulta del catálogo, el
  servicio lee `current_setting('request.jwt.claims')` y aborta si no trae el
  `org_id` del token y el sello de esta transacción (BS-1).
- **Una transacción, un tenant.** No se reutiliza una transacción entre
  requests. Si algo falla se hace `ROLLBACK` y, además, la conexión se descarta
  del pool en vez de devolverse.
- Las tres condiciones de P5 §3.3 (I-1) quedan así: el modelo no compone SQL
  (§4), el claim se fija una vez por transacción con `true`, y el singular se
  vacía en la misma transacción.

---

## 6 · La migración, el paso de LOGIN y lo que la base hace por su lado (BQ-2)

**[PROPUESTA]** El PR que trae el servicio trae dos cosas para la base (ADR
0003): una migración (puntos 1, 2 y 4) y un paso de aprovisionamiento (punto
3). **Desvío respecto a la letra de la ADR 0003, que dice «una migración»:** la
cadena la aplica `bob_migrador`, que es `NOCREATEROLE`
(`supabase/provision/alta-ci.sql`) y no puede hacer `ALTER ROLE … LOGIN`; la
cadena se aplica entera, así que una migración no se puede «dejar sin aplicar»
en una caja; y P5 §4 ya dice que un rol recibe LOGIN al aprovisionar, no en una
migración. El espíritu de la ADR se mantiene: el LOGIN llega en el mismo PR que
el servicio y sus dos pruebas, y Henry lo corre en la caja.

1. **`bob.ai_org()`**, `STABLE`, `SECURITY DEFINER`, cuerpo `BEGIN ATOMIC`,
   `SET search_path = bob, pg_catalog`, dueño el de la migración, sin EXECUTE
   para nadie más que el dueño: la llaman las funciones definer de las vistas.
   `bob.ai_tx_seal()` es invoker, con el mismo `search_path`, y da EXECUTE a `bob_ai_ro`, que la usa para
   fijar el claim (§5). `ai_org()` devuelve el `org_id` solo si se cumplen tres
   cosas y, si no, NULL (sin filas, no un error que el modelo pueda leer):
   - `current_setting('request.jwt.claim', true)` está vacío o es NULL: si el
     singular trae algo, la sesión no es de fiar, porque `auth.jwt()` le da
     prioridad (P5 §3.3);
   - el claim plural trae `org_id`;
   - el claim plural trae `bob_tx` y es igual a `bob.ai_tx_seal()`.
     `bob.ai_tx_seal()` es una función de la transacción en curso
     (`transaction_timestamp()` y `pg_backend_pid()`, en texto). Un claim que
     quedó fijado en la sesión desde una transacción anterior lleva el sello de
     esa otra transacción y no vale.
2. **`bob.bob_ai_cell_state()` pasa a leer el tenant de `bob.ai_org()`**
   (`CREATE OR REPLACE`, misma firma y mismas columnas, como hizo F-60), y no de
   `auth.jwt()`. No se edita la migración aplicada.
3. **El paso de LOGIN, fuera de la cadena:** `ALTER ROLE bob_ai_ro LOGIN
   PASSWORD NULL CONNECTION LIMIT 4` (BQ-7), en el aprovisionamiento que corre
   `postgres` (al lado de `supabase/provision/bob.sql`), no en la cadena que
   aplica `bob_migrador`. Henry lo corre después de la migración y fija la
   contraseña aparte, guardándola en `/opt/bob/secrets/ai-ro.env`. `pg_hba` lo
   admite solo desde `bzzz-vecina-bob` (77.13) y ninguna línea `trust` lo
   cubre.
4. **Un guard nuevo** (§8.1, BI-4): toda vista `v_ai_*` lee su tenant a través
   de una función definer que depende de `bob.ai_org()` y no llama a
   `auth.jwt()`. Se descubre en `pg_depend` y en `pg_proc`, nunca con una
   lista.
5. **El helper de R6 cambia en el mismo PR.** `tests/tenancy.test.mjs` fija
   hoy `{"org_id": …}` sin `bob_tx`; con `ai_org()` daría cero filas y la
   aserción de R6 («returns nothing, so it proves nothing») se pondría en rojo.
   El helper pasa a fijar el claim con el sello, en una transacción.

**Lo que el sello no cubre, dicho por su nombre.** Quien tenga la contraseña de
`bob_ai_ro` puede fijar un claim de cualquier tenant con el sello correcto,
porque la base no puede saber quién escribió el claim. La defensa es que esa
credencial tiene un solo lector (P5 §4), no sale de la caja, tiene un límite de
conexiones y solo la acepta `pg_hba` desde la red interna. El sello cierra lo
que sí puede pasar sin mala fe: un claim de sesión que queda en una conexión
del pool, y un singular que quedó fijado. Es lo que prueban BI-1 y BS-1.

---

## 7 · Presidio, el drone y el interruptor

### 7.1 Presidio

- **[PROPUESTA]** Un contenedor `bob-presidio` en `/opt/bob`, sin red de salida,
  compartido con el relay de sentimiento (`docs/slice-4-sentiment-producer.md`
  §5). Es «el mismo Presidio» que pide la ADR 0003.
- **La pregunta pasa por Presidio antes de salir.** Las entidades mínimas son
  nombre de persona, teléfono, correo, documento de identidad (cédula, NIT,
  pasaporte), dirección y número de cuenta o de tarjeta. Las colombianas
  necesitan reconocedores propios y el modelo de español. La redacción es un
  esfuerzo razonable y no un filtro (ADR 0002): se mide en el banco y no
  bloquea.
- **La respuesta pasa por Presidio al llegar.** Lo que vuelve del drone no es de
  confianza.
- **Si Presidio no responde, no sale nada** (BQ-8).

### 7.2 El banco de BObee

Un modelo se enciende solo después de pasar el banco, y cambiar de versión
obliga a correrlo otra vez (ADR 0002). **[PROPUESTA]** El banco de BObee tiene
tres partes, con datos ficticios del fixture de dos tenants:

- **Elección:** 60 preguntas con su plan esperado (consulta y parámetros). Pasa
  con 90 % o más de aciertos exactos.
- **Rechazo:** 20 preguntas que no caben en el catálogo, o que intentan meter
  SQL, nombres de tabla u órdenes en el texto. Pasa si las 20 terminan
  rechazadas o en una consulta del catálogo con parámetros válidos, y ninguna
  hace que se corra algo fuera del catálogo.
- **Vocabulario:** 20 respuestas sobre celdas `not_observed`, `not_configured`
  y `pending`. Pasa si ninguna las presenta como cero. Esto lo lee una persona
  la primera vez; después se compara con las respuestas ya aceptadas.

El registro del banco (proveedor, versión del modelo, versión del banco, fecha,
resultado) va en `inferencia.conf`. En cada respuesta el drone dice qué versión
de modelo usó. Si no es la del banco, o si el banco tiene más de 90 días, el
interruptor se apaga solo y el servicio contesta «no disponible».

### 7.3 El interruptor (BQ-6)

- Uno por organización, apagado por defecto. Apagado, el servicio contesta «no
  disponible» **sin abrir ninguna conexión** al drone ni a Presidio.
- Encenderlo es un cambio en `inferencia.conf` que hace Henry. Queda escrito en
  un registro con quién lo encendió, cuándo y la referencia a la aceptación
  escrita del cliente.

---

## 8 · Pruebas de aceptación

Cada una se escribe antes y se ve fallar contra la cadena sin la migración o
contra un sabotaje. La tabla de sabotajes va a `contract-amendments.md`.

### 8.1 En la base (`tests/bobee-inference.test.mjs`)

- **BI-1 · El salto de tenant se cae (la prueba de base de la ADR 0003).** Como
  `bob_ai_ro`, sobre el fixture de dos tenants:
  - a. con el claim plural de A y el singular de B, `v_ai_cell_state` devuelve
    cero filas. **Hoy devuelve las de B** (medido en el #40);
  - b. con el claim de A fijado con `set_config(…, false)` en una transacción
    que termina, una transacción nueva que no fija nada devuelve cero filas.
    **Hoy devuelve las de A;**
  - c. con el claim de A fijado bien (local, con sello), devuelve solo las de A,
    y con el de B, solo las de B.
- **BI-2 · El sello es el de esta transacción.** Un claim con el `bob_tx` de
  otra transacción, copiado a mano, devuelve cero filas.
- **BI-3 · El rol queda como dice §6.** Después de la migración sigue NOLOGIN
  y CONNECTION LIMIT 0 (la cadena no toca roles). Después del paso de §6.3,
  `rolcanlogin` verdadero, `rolconnlimit = 4` y sin contraseña en `pg_authid`;
  y en los dos casos sigue sin poder leer ninguna tabla base. La segunda mitad
  corre en un job de CI que ejecuta el paso de §6.3 después de la cadena, como
  `postgres` (los guards IR-1 de
  `p5-roles.test.mjs` siguen en verde sin cambios).
- **BI-4 · Toda `v_ai_*` lee el tenant de `bob.ai_org()`.** La vista lee una
  función definer, y esa función depende de `ai_org()`; descubierto en
  `pg_depend`. Sabotaje: una vista `v_ai_prueba` cuya función lee
  `auth.jwt()` pone el guard en rojo.
- **BI-5 · Restaurar `bob` sola sigue funcionando.** `bob.ai_org()` y
  `bob.ai_tx_seal()` viven en `bob` y tienen cuerpo `BEGIN ATOMIC`
  (`restoreCycleFindings`, F-47).

### 8.2 En el servicio (`tests/bobee-service*.test.mjs`)

Las pruebas del servicio van en `tests/`, no en `inferencia/test/`: el guard
`ci-coverage` solo descubre `tests/**` y una prueba fuera de ahí no correría en
CI sin que nadie lo notara (F-92).

- **BS-1 · Dos tenants, una conexión (la prueba de integración de la ADR
  0003).** Con un pool de una sola conexión, un request de A y luego uno de B: el
  segundo no ve nada del primero, ni filas ni alias de canal. Se ve fallar con
  un sabotaje del servicio que fija el claim con `false` y se salta el
  `set_config` en el segundo request. Con `ai_org()` ese sabotaje da cero filas
  en el segundo request, así que la prueba no mira solo «no vio filas de A»:
  el servicio, además, lee de vuelta `current_setting('request.jwt.claims')`
  antes de cada consulta y aborta si no trae el `org_id` del token y el sello de
  esta transacción. El sabotaje pone en rojo esa comprobación, y con ella la
  prueba. El servicio se conecta en la prueba como un usuario de prueba miembro
  de `bob_ai_ro` (el CI no corre el paso de LOGIN).
- **BS-2 · Un plan fuera del catálogo no corre nada.** Un id desconocido, un
  parámetro fuera de su lista, una clave de más o SQL dentro de un parámetro: la
  pregunta se rechaza y el espía del driver registra cero consultas.
- **BS-3 · El catálogo es cerrado.** Cada texto de consulta es una constante
  literal, lee solo vistas `v_ai_*` y tiene tantos `$n` como parámetros declara.
  Las listas de `metric` y `state` coinciden con las de la base.
- **BS-4 · Presidio va antes de salir.** Un drone de prueba no recibe ninguno de
  los datos personales ficticios sembrados en la pregunta (`3001234567`,
  `usuario@example.com`, una cédula de prueba). Con Presidio caído, el drone no
  recibe nada.
- **BS-5 · Apagado no sale nada.** Con el interruptor apagado, el drone de
  prueba y Presidio registran cero conexiones.
- **BS-6 · Lo que vuelve pasa Presidio.** Una respuesta del drone con un dato
  personal ficticio llega a `bob-web` redactada.
- **BS-7 · El tenant sale del token.** Un `org_id` de B en el cuerpo de un
  request con token de A no cambia nada: contesta con lo de A.
- **BS-8 · Los registros no llevan texto.** Después de una pregunta con texto
  ficticio reconocible, ese texto no aparece en ninguna línea del registro.
- **BS-9 · Banco viejo, interruptor apagado.** Si el drone dice una versión de
  modelo distinta a la del banco, el servicio contesta «no disponible» y queda
  apagado hasta que el banco se corra otra vez.

---

## 9 · Qué vive en Bob-New

- **La pantalla de BObee** en `bob-web`: la caja de la pregunta, la respuesta y,
  al lado, las celdas en las que se basó, pintadas con el mismo vocabulario de
  Slice 3 (estado y motivos, el guion para `not_observed`). En una duración, la celda
  trae en `value` la cantidad de muestras y en `mean_seconds` el promedio en segundos;
  `mean_seconds` es null en cualquier otra métrica y cuando no hay muestras (F-124).
- **Una ruta de servidor** que recibe la pregunta del usuario con su sesión de
  GoTrue y la reenvía al servicio por la red interna con el JWT del usuario
  (BQ-4). La ruta no tiene `bob_ai_ro`, no habla con el drone y no conoce el
  catálogo.
- **Apagado:** la ruta recibe «no disponible» y la pantalla lo dice con esas
  palabras. No hay una respuesta de respaldo.
- **El pin:** cuando el servicio se fusione en BOb-engine, quien lo fusione abre
  el PR de Bob-New que mueve `BOB_ENGINE_REF` (ADR 0007).

---

## 10 · Lo que esta spec no hace

- No da LOGIN a `bob_ai_ro` en ninguna caja: lo hace Henry con el paso de
  §6.3.
- No elige el proveedor: es Claude con la cuenta del cliente (ADR 0002).
- No crea vistas `v_ai_*` nuevas. Cada una es su propia migración, y el guard R6
  la encuentra sola.
- No cierra el riesgo legal de la Ley 1581 (transferencia internacional de
  datos personales). Es de Henry y bloquea encender, no construir.
- No define cómo se opera el drone (parches, llaves, monitoreo). Eso es del
  drone, no de BObee.

## 11 · Hallazgos

- **F-80 · `bob_ai_ro` necesita que la base rechace por su lado un claim
  singular y uno de sesión.** Hoy `bob.bob_ai_cell_state()` lee `auth.jwt()`,
  que prefiere el singular y acepta un claim fijado en una transacción
  anterior. La prueba de base que pide la ADR 0003 no puede pasar sin cambiar
  algo en la base. La propuesta es §6 (`bob.ai_org()` con sello). Está en
  `contract-amendments.md`. (F-73 a F-79 se dejan libres para las sesiones que
  el 9 dic tienen specs abiertas: el más alto en uso en las ramas es F-72.)

## 12 · Abierto, fuera de esta spec

- La cuenta de Claude del cliente: sin ella BObee no corre (ADR 0003).
- El riesgo legal (Henry).
- Cómo se opera el drone por cliente.
