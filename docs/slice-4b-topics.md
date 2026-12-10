# BOb v1 · Slice 4b · Temas y términos — spec, para aprobar

**Estado: PROPUESTA (29 nov), corregida tras la revisión del PR #79. Henry no
la ha aprobado y no se construye nada.** La forma viene de Federico (Relevo,
tarjeta 16, la decisión de temas del 10–12 nov), y esta spec no la cambia: la
traduce al esquema de `bob` y marca dónde choca con lo que ya está en el
repositorio. Esos choques no se resuelven aquí: son las preguntas de §1. Lo que
esta spec añade y la decisión no dice va marcado **[PROPUESTA]**. Federico
condicionó la parte de los dos granos a D55 (Relevo, tarjeta 14), que no está
firmada: «Not built until [D55] says what comes back». **No entra en la ventana
de Febor del lunes 30 nov ni en la cadena de instalación:** nada de esto toca
`scripts/instalar-bob.sh`, `supabase/provision/install-chain.sha256`,
`scripts/f58/` ni `supabase/provision/`.

**Qué es el Slice 4b.** El lado de la base de los temas y los términos:
- el registro de temas por organización, con sus estados y sus alias;
- dos proyecciones de temas, una por grano (conversación y turno);
- una proyección de términos sin registrar, para la vista de frecuencia de
  palabras;
- el tope de temas propuestos, con la fila de rechazo;
- la versión de la lista de términos, estampada en lo que se contó.

La aplicación solo pinta, como en Slice 3. Las pantallas son de bob-web, fuera de
este repositorio. Ni el emparejador de términos ni el proveedor viven aquí: viven
en el drone (D55).

**Hecho cuando:**
- los tests de §10 pasan, y cada uno se vio fallar primero;
- no se pueden sumar filas de granos distintos, por construcción (§4);
- ninguna fila de proyección lleva texto libre de un tema: solo `topic_id` (§5);
- lo que el tope rechaza queda como fila con su motivo, nunca como un error
  atrapado (§6);
- lo ausente se ve ausente, nunca cero (§8);
- BObee no ve nada de esto (§9).

**Entradas.**
- Relevo, tarjeta 16 (Federico, 10 a 12 nov): las decisiones que esta spec
  lleva tal cual (§3).
- Contrato 0.5.3/0.6: §1 (quién es dueño de qué), §2 (tenant), §3 (grano,
  particiones, la función única, 13 meses, C-14), §4 (procedencia y sellado),
  §5 (ausente, cero, no configurado), §6 (las ocho tablas), §7.4 (lo que lee el
  alimentador), §8 (obligaciones del alimentador), §9 (configuración), §10
  (los guards, «Exactly eight»).
- `docs/slice-3-absent-not-zero.md` (una sola implementación del estado de la
  celda) y `docs/slice-4-sentiment.md` §9, D55-d («out of Slice 4», con registro
  y tope propios).
- `docs/slice-5-thresholds.md` §8 y `20261127100400_slice5_outbox_suppressed.sql`:
  un rechazo es una fila con su motivo (D-31, F-49).
- `20261118100200_projections.sql` (las ocho, `bob.proj_ensure_partition`),
  `20261121140000_member_refs_seen.sql` (el patrón de staging),
  `20261128110000_slice4_sentiment_config.sql` (configuración por organización)
  y `tests/slice2-schema.test.mjs` (los guards de §10 del contrato).

---

## 1 · Preguntas para Henry (P1 a P12, contestadas en la ADR 0005)

> Henry contestó las doce. Las respuestas están en `docs/adr/0005-temas-sin-texto-de-clientes.md`: sin `proj_terms` en v1, y P4 con el «analicé N» del drone. Lo que sigue queda como el planteamiento original.

Ninguna tiene respuesta todavía. Cada una lleva una opción recomendada cuando la
hay, para que contestar sea elegir, no redactar.

**P1 · El contrato dice ocho proyecciones, y esto añade tres.** La cuenta está
fijada en cinco sitios:
- §6 del contrato se titula «The eight tables», y §10 tiene la fila «Exactly
  eight»;
- `tests/slice2-schema.test.mjs` lee los nombres buscando el encabezado literal
  `'## 6 · The eight tables'`, exige `named.length, 8` y, en el test de
  particiones, `partitions.length, 8`;
- `bob.proj_ensure_partition` compara contra ocho OID (H1);
- §8.3 dice que una tabla de marca de agua sería «a ninth projection to the
  F-18 guard», y §8.6 que una novena «breaks the count of eight».

*Recomendada:* proponer a Federico una versión del contrato con once en §6, con
el encabezado sin número («## 6 · The projection tables») y que el guard lea los
nombres de ahí y compare con la lista, no con una constante. **Habrá un estado
intermedio de nueve**, porque `proj_terms` y las dos de temas no llegan juntas
(§14). G1 y G2 no llevan un número: comparan lo que hay en `bob` con los nombres
de §6 y con la lista de la función, así que el contrato nombra nueve mientras
haya nueve, y once cuando lleguen las otras dos. Sin esta respuesta no se
construye ninguna de las tres.

**P2 · El alimentador escribiría configuración.** El auto-registro de un tema
propuesto es una escritura en `topics`, y §9 dice que la configuración la escribe
`bob_app`; §1 dice que el alimentador no lee configuración fuera de sus dos
vistas.
*Recomendada:* (a) una función `SECURITY DEFINER`, `bob.topic_register_proposed`,
con EXECUTE solo para `bob_feeder`, como `proj_ensure_partition` (§6). Devuelve el
`topic_id`, así que **quizá no hace falta la tercera vista** de §12 (F-66): el
alimentador resolvería cada etiqueta llamando a la función. La alternativa (b),
staging y que `bob_app` registre, deja las filas sin `topic_id` hasta una
reconstrucción.

**P3 · Ya hay reglas de texto con texto libre.** `bob.text_rules` tiene
`metric_id IN ('temas','acciones','faq','words')`, un `value TEXT` libre,
`ON DELETE CASCADE` desde `organizations` y `response_rules.text_rule_id`
apuntándole. La decisión dice «nunca texto libre» y «un tema propuesto no admite
umbrales». ¿`text_rules` pasa a `topic_id` (y qué es `words` frente a
`proj_terms`) o se queda como herencia del simulador? Esta spec no lo toca.

**P4 · El denominador cuando ningún tema aparece.** La decisión pone el
denominador en cada fila de tema. Un bucket con 40 conversaciones y ningún tema
no tiene filas, y se lee igual que uno que nadie analizó. Abierto con D55:
depende de si el drone devuelve «analicé N y no hubo temas». Opciones en §8.2.

**P5 · Qué significa `observed = false`.** La columna (PR-10) solo existe hoy en
`proj_channel_health`, donde la escribe la sonda. *Recomendada:* llevarla con
`DEFAULT true`, como dice la decisión, y que su `false` se defina con D55. En la
primera construcción no tiene escritor.

**P6 · Las capacidades.** Para que voz salga «no configurado» sin inferirlo del
tipo de canal (Relevo, tarjeta 10), hace falta declararlo. *Recomendada:* tres
capacidades nuevas en §9.1, `topics_conversation`, `topics_turn` y `terms`, que
amplían la CHECK de `channel_capabilities` (hoy catorce valores, con
`coverage_records` de Slice 7). Es un cambio de contrato, para Federico.

**P7 · Plegar acentos sin `unaccent`.** `unaccent` no está entre las cinco
extensiones aprobadas (`scripts/box-checks.mjs`). *Recomendada:* una función
`IMMUTABLE` en `bob` con `lower()` y `translate()` sobre un mapa fijo. Ninguna
extensión nueva.

**P8 · Reconstruir con el tope.** §8.5 pide que una reconstrucción pinte lo
mismo. El registro y los rechazos son configuración y no se reconstruyen, y el
alimentador no lee `topic_rejections`. *Recomendada:* la reconstrucción vuelve a
llamar a la función con cada etiqueta. Lo que ya está registrado o propuesto
devuelve el mismo `id`; lo que se rechazó se vuelve a rechazar mientras el
cupo siga lleno. **La reconstrucción solo pinta lo mismo si el cupo y el
registro no cambiaron desde la primera vez.** Si alguien retiró un tema o subió
el tope, una etiqueta antes rechazada entra y la historia cambia, y eso es
correcto: es una reconstrucción. `seen_count` sube con cada llamada, también en
una reconstrucción, así que no es una cifra de menciones y no se pinta como tal
(§6).

**P9 · Texto del drone y de los clientes en `bob`.** Hasta hoy ninguna tabla de
BOb guarda texto de una conversación. Esto añade tres:
- `proj_terms.term`: cadenas que dijo un cliente;
- `topics.label`: la etiqueta que propuso el drone;
- `topic_rejections.label_norm`: la etiqueta que el tope rechazó.

*Recomendada:* las tres solo reciben texto **después de la redacción de D55**, bajo RLS, y el contrato del drone lo dice. La base no puede comprobarlo, y
la CHECK de largo no impide guardar un correo o un teléfono que la redacción dejó
pasar (§4.3). Que Henry diga si lo acepta, con qué retención (P12) y si quiere un
filtro de forma en la base (por ejemplo, rechazar `@` y secuencias de siete
dígitos) como segunda línea.

**P10 · Tope sin declarar.** El valor del tope es configuración, no una
constante. *Recomendada:* NULL no es cero ni infinito (A-04): sin tope declarado,
todo tema propuesto nuevo se rechaza con `cap_not_declared`.

**P11 · Un mínimo de conteo para los términos.** Un término con conteo 1 en un
bucket de cinco minutos puede identificar una conversación (un apellido raro,
una dirección). *Recomendada:* un mínimo por organización,
`topic_config.term_min_count`, que el alimentador aplica al **escribir** (no se
guarda un término por debajo, y se cuenta como descartado, §4.3) y la lectura
aplica otra vez sobre la suma del marco. Sin declarar, no se escribe ningún
término. El valor lo da Henry.

El mínimo al escribir es por bucket de cinco minutos: un piso de privacidad
que se acepta sabiendo que **subestima en marcos largos** (un término que sale
una vez en cada uno de cien buckets no se guarda nunca, aunque sume cien en el
día). La protección real es el mínimo al leer, sobre la suma del marco que se
pide; el de escribir solo evita guardar lo que nunca debería estar.

**P12 · Baja y retención.** «Nunca DELETE» deja el registro sin vía de baja, y
`organizations` no cae en cascada a estas tablas (a diferencia de `text_rules`).
*Recomendada:* las proyecciones se van con sus particiones a los 13 meses (C-14);
`topic_rejections` se poda por `last_seen_at` a los 13 meses, con una función
con nombre que corre como dueño (`bob.topic_rejections_prune`), y **no se
aplica hasta que exista el temporizador de la aplicación** de la capa P5
(`docs/p5-application-layer.md`, el que ya corre la reconciliación de
fantasmas); hasta entonces no se poda nada, como la retención de las
proyecciones antes de Slice 5; y la baja de una organización borra su registro con una
función de baja con nombre, como dueño, nunca por un rol que corre. Ningún rol
que corre gana DELETE. Que Henry diga si la baja es esa, y si la etiqueta de un
tema retirado se borra antes.

---

## 2 · Qué espera a D55 y qué no

La línea es una pregunta: **¿hace falta saber qué devuelve el drone?** El
registro, el tope, los alias y la versión no lo necesitan. Las dos tablas de
temas sí, porque su corte supone que el drone devuelve los dos granos, y
`proj_terms` también, porque lo que el drone devuelve como término no está
firmado.

| Pieza | ¿Depende de D55? | Dónde |
|---|---|---|
| El registro `topics`, sus estados y su clave normalizada | No (P2, P7) | §5 |
| Los alias, la bandera `exact` y la versión de la lista | No | §5.3, §7 |
| `bob.topic_config`, el tope y el mínimo de términos | No (P10, P11) | §6 |
| La función de auto-registro y la fila de rechazo | No (P2) | §6 |
| Los guards de registro, tope, permisos y BObee | No | §10 |
| `proj_terms` | **Sí**, y P1, P9, P11 | §4.3, §12 |
| `proj_topics_conversation` y `proj_topics_turn` | **Sí** | §4.1, §4.2, §12 |
| El denominador sin temas | **Sí** (P4) | §8.2 |
| Cómo llegan los temas al alimentador (`v1/bob/eventos`, columnas permitidas) | **Sí**, y es de Bzzz | §12 |
| Cómo recibe el drone la lista de términos y su versión | **Sí** | §7, §12 |
| Que el drone pliegue igual que la base | **Sí** (P7) | §12 |

Detalle en §11 y §12.

---

## 3 · Qué entra y qué no

**Entra** (Relevo, tarjeta 16, tal cual):
1. Dos tablas por grano, no por tipo: `proj_topics_conversation` (kind `theme`,
   denominador conversaciones del bucket) y `proj_topics_turn` (kind `question`
   o `action`, denominador turnos del bucket).
2. `proj_terms` aparte: frecuencia de cadenas sin registrar, sin límite por
   diseño. Solo alimenta una vista de frecuencia de palabras.
3. El registro `topics` es configuración por organización. Las proyecciones
   referencian `topic_id`, con la clave compuesta `(org_id, topic_id)`. Nunca
   DELETE.
4. Un tema no registrado se auto-registra y se cuenta. La decisión lo llama
   `pending`; en el esquema es `proposed` (§5.2), porque `pending` ya es un
   estado de la celda. No admite umbrales. Hay un tope por organización.
5. Los términos registrados se emparejan en local, antes de la redacción, en el
   drone. La lista va versionada.

**No entra:**
- el emparejador, el proveedor, el drone ni la redacción (D55);
- ninguna pantalla (bob-web);
- umbrales sobre temas (P3; Slice 5 ya tiene la maquinaria);
- BObee (§9);
- la ventana de Febor y la cadena de instalación;
- ninguna lectura de `proj_terms` como métrica: es una vista de palabras, no
  una celda con umbral.

---

## 4 · Las tablas

Las tres van en `bob`, `PARTITION BY RANGE (bucket_start)`, por meses UTC, con
13 meses de retención (C-14). Las tres pasan por `bob_grant_projection()` (PR-4)
y llevan RLS por `org_id` en el padre y en cada partición (§2, F-18). Las
particiones las crea el alimentador vacías y luego escribe (0.2 Q7), con la
función única de §3 (§4.4).

Columnas comunes, de §3 y §4 del contrato:
`bucket_start` con la CHECK de grano de cinco minutos (F-23), `sealed BOOLEAN
NOT NULL DEFAULT false`, `computed_at`, `source_watermark`, `feeder_version`.

### 4.1 `proj_topics_conversation` (espera a D55)

```sql
CREATE TABLE bob.proj_topics_conversation (
  org_id             UUID        NOT NULL,
  channel_id         UUID        NOT NULL REFERENCES bob.channels(id),
  actor_type         TEXT        NOT NULL
                     CHECK (actor_type IN ('user','asa','human','arep')),
  bucket_start       TIMESTAMPTZ NOT NULL,
  topic_id           UUID        NOT NULL,
  kind               TEXT        NOT NULL CHECK (kind = 'theme'),
  event_count        BIGINT      NOT NULL DEFAULT 0,
  conversation_count BIGINT      NOT NULL,          -- denominador
  term_list_version  BIGINT      NOT NULL,          -- §7 [PROPUESTA]
  observed           BOOLEAN     NOT NULL DEFAULT true,   -- PR-10 (P5)
  sealed, computed_at, source_watermark, feeder_version,   -- §4
  FOREIGN KEY (org_id, topic_id) REFERENCES bob.topics (org_id, id),
  CHECK (extract(epoch FROM bucket_start) % 300 = 0),
  PRIMARY KEY (org_id, channel_id, actor_type, topic_id, bucket_start)
) PARTITION BY RANGE (bucket_start);
```

Un tema de conversación cae en el bucket del **cierre** de la conversación
(D-15, contrato §3).

### 4.2 `proj_topics_turn` (espera a D55)

La misma forma, con `kind TEXT NOT NULL CHECK (kind IN ('question','action'))`,
`turn_count` como denominador y `kind` en la clave primaria:
`(org_id, channel_id, actor_type, topic_id, kind, bucket_start)`. Un tema de
turno cae en el bucket del **turno** (D-17, contrato §3).

**Por qué no se pueden mezclar.** Cada tabla tiene un solo denominador y un solo
`kind` posible. No hay columna `grain` que alguien pueda olvidar en un `WHERE`.
Sumar `event_count` de las dos es escribir un `UNION` a propósito, y un guard lo
busca (§10, G3).

**Los temas no son excluyentes.** Una conversación puede tener tres temas. Las
proporciones `event_count / conversation_count` no suman 1 y nunca se apilan al
100 %.

### 4.3 `proj_terms` (espera a D55; provisional, sin escritor)

```sql
CREATE TABLE bob.proj_terms (
  org_id            UUID        NOT NULL,
  channel_id        UUID        NOT NULL REFERENCES bob.channels(id),
  actor_type        TEXT        NOT NULL
                    CHECK (actor_type IN ('user','asa','human','arep')),
  bucket_start      TIMESTAMPTZ NOT NULL,
  term              TEXT        NOT NULL
                    CHECK (term = bob.topic_label_norm(term)
                           AND length(term) BETWEEN 1 AND 64),   -- P9
  event_count       BIGINT      NOT NULL,
  term_list_version BIGINT      NOT NULL,                        -- [PROPUESTA]
  observed          BOOLEAN     NOT NULL DEFAULT true,
  sealed, computed_at, source_watermark, feeder_version,
  CHECK (extract(epoch FROM bucket_start) % 300 = 0),
  PRIMARY KEY (org_id, channel_id, actor_type, term, bucket_start)
) PARTITION BY RANGE (bucket_start);
```

- **Sale del texto posterior a la redacción.** El emparejado de términos
  registrados va antes de la redacción (§5.3); `proj_terms` es lo que queda
  después, sin registrar. **LOCATION nunca se desenmascara aquí:** un lugar
  enmascarado llega como su máscara o no llega.
- **La CHECK de largo no protege nada.** 64 caracteres caben de sobra en un
  correo o un teléfono. Que no lleguen es trabajo de la redacción (P9).
- **Un mínimo de conteo** (P11): por debajo de `term_min_count`, el término no se
  escribe.
- **Lo que no cabe no es un error.** La CHECK rechazaría un término sin plegar o
  largo, y un rechazo del motor no es una fila. Por eso el alimentador pliega con
  la misma regla, y descarta, antes de escribir, lo que mide más de 64 o queda
  bajo el mínimo. Cuenta lo descartado por motivo (`term_too_long`,
  `below_min_count`), sin guardar el texto. **Son dos cuentas aparte del par
  de §8.6 del contrato** (eventos sin mapear y refs sin resolver): no se suman
  con ellas ni entre sí, y el test de §8.6 que afirma que ese par es cero no
  cambia. Estas no tienen por qué ser cero: `below_min_count` es el mínimo
  haciendo su trabajo. §8.6 gana una frase que lo dice (F-64). La CHECK queda como red, y un test
  prueba que el alimentador no la toca nunca (§10, G20).
- **Cadenas sin registrar.** Un término que coincide con un alias registrado
  cuenta en su tema, no aquí. `term_list_version` dice con qué lista se decidió
  que no estaba registrado.
- **Sin `topic_id` y sin FK. Sin denominador:** es frecuencia, no proporción. No
  tiene celda ni umbral.

### 4.4 La función de particiones

`bob.proj_ensure_partition` compara hoy el padre contra las ocho por OID (H1).
Con P1 aceptada, la lista crece en un `CREATE OR REPLACE` de la misma firma, una
vez por cada migración que añade proyecciones (§14). Lo aplica `bob_migrador`,
que es su dueño después del traspaso y tiene EXECUTE sobre
`bob_grant_projection` (P5, `bob.sql`). No hace falta la cadena de instalación.
El guard de H1 sigue rechazando cualquier padre que no esté en la lista.

---

## 5 · El registro `topics`

### 5.1 La tabla

```sql
CREATE TABLE bob.topics (
  org_id        UUID        NOT NULL REFERENCES bob.organizations(id),
  id            UUID        NOT NULL DEFAULT gen_random_uuid(),
  label         TEXT        NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  label_norm    TEXT        GENERATED ALWAYS AS (bob.topic_label_norm(label)) STORED,
  state         TEXT        NOT NULL DEFAULT 'proposed'
                CHECK (state IN ('proposed','registered','retired')),
  origin        TEXT        NOT NULL CHECK (origin IN ('drone','person')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  registered_at TIMESTAMPTZ,
  registered_by UUID,
  retired_at    TIMESTAMPTZ,
  retired_by    UUID,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, label_norm)
);
```

- **`UNIQUE (org_id, id)`** es la clave primaria. La FK de las proyecciones es
  compuesta, así que una fila de la organización A nunca apunta a un tema de B,
  aunque alguien copie un `topic_id`.
- **La clave única es la etiqueta normalizada por organización.** Se registra
  con `INSERT … ON CONFLICT (org_id, label_norm) DO NOTHING` y luego se lee el
  `id`. «Facturación», «facturacion» y «FACTURACIÓN» son un solo tema.
- **`bob.topic_label_norm(text)`** es `IMMUTABLE`, en `bob`, y solo pliega
  mayúsculas, acentos y espacios. Sin `unaccent` (P7).
- **La etiqueta de origen `drone` es texto redactado** (P9).
- **Nunca DELETE.** Ningún rol que corre tiene DELETE ni TRUNCATE sobre `topics`
  ni sobre `topic_aliases`. Un tema se retira con `state = 'retired'`. Las filas
  viejas siguen apuntando a él. La única baja es la de P12.
- **`organizations` no borra en cascada hacia aquí.** La FK no lleva
  `ON DELETE CASCADE`, a diferencia de `text_rules` (P3, P12).
- **El guard de permisos de `bob_app` no la reconoce hoy** (§10 del contrato,
  `slice2-schema`): descubre la configuración por una clave primaria de una sola
  columna, `org_id`, y `topics` y `topic_aliases` tienen clave compuesta. Sin
  cambiarlo, el guard les exigiría DELETE. El cambio va en F-64.

### 5.2 Los estados

La decisión llama `pending` al primer estado. En el esquema es **`proposed`**,
«propuesto», porque `pending` ya es un estado de la celda (Slice 3) y un tema
propuesto se pinta a menudo en una celda `pending`. **[PROPUESTA]**

| Estado | Quién lo pone | Se cuenta | Admite umbral | Va en la lista del drone |
|---|---|---|---|---|
| `proposed` | el alimentador, por la función de §6 | Sí | **No** | No |
| `registered` | una persona (`bob_app`, admin o analyst) | Sí | Sí | Sí, con sus alias |
| `retired` | una persona | No: lo nuevo se rechaza con `topic_retired` | No | No |

Transiciones, con un trigger:
- `proposed → registered`, `proposed → retired`, `registered → retired` y
  `retired → registered`;
- nunca se vuelve a `proposed`;
- `registered_at`, `registered_by`, `retired_at` y `retired_by` los pone el
  trigger, nunca quien escribe;
- `label` no cambia después del alta: renombrar es dar de alta otro tema y
  retirar el viejo, para que una fila vieja no cambie de nombre;
- un viewer no cambia estados, como en Slice 5.

**Las IAs proponen, las personas firman.** El drone puede crear un tema
propuesto. Solo una persona lo pasa a `registered`, y solo entonces admite
umbral.

### 5.3 Los alias

```sql
CREATE TABLE bob.topic_aliases (
  org_id     UUID    NOT NULL,
  id         BIGINT  GENERATED ALWAYS AS IDENTITY,
  topic_id   UUID    NOT NULL,
  alias      TEXT    NOT NULL CHECK (length(alias) BETWEEN 1 AND 120),
  alias_norm TEXT    GENERATED ALWAYS AS (bob.topic_label_norm(alias)) STORED,
  exact      BOOLEAN NOT NULL,          -- sin DEFAULT: la persona elige
  retired_at TIMESTAMPTZ,
  FOREIGN KEY (org_id, topic_id) REFERENCES bob.topics (org_id, id),
  PRIMARY KEY (org_id, id)
);
CREATE UNIQUE INDEX topic_aliases_active
  ON bob.topic_aliases (org_id, alias_norm) WHERE retired_at IS NULL;
```

- **`exact` no tiene valor por defecto.** Quien da de alta un alias dice si es
  exacto. Una marca que también es palabra común (una marca llamada «Puerta»,
  por ejemplo) va con `exact = true`: solo cuenta con sus mayúsculas y acentos
  tal cual.
- **Un alias activo pertenece a un solo tema por organización.** El índice único
  es parcial: un alias retirado no impide volver a darlo de alta.
- **Un alias no choca con la etiqueta de otro tema.** Un trigger rechaza un
  alias cuyo `alias_norm` sea la `label_norm` de otro tema de la organización, y
  un tema nuevo cuya `label_norm` sea un alias activo de otro. Si no, «Puerta»
  contaría en dos temas.
- **La sobrecuenta ambigua se acepta.** Un alias «Puerta» cuenta también en
  «la Puerta Azul de la esquina». La base no la corrige ni la marca.
- **LOCATION nunca se desenmascara.** Un alias que la redacción enmascara como
  lugar no se empareja. La regla es del drone; aquí queda escrita (§12).

---

## 6 · El tope y la fila de rechazo

**El tope es configuración por organización:**

```sql
CREATE TABLE bob.topic_config (
  org_id            UUID    PRIMARY KEY REFERENCES bob.organizations(id),
  proposed_cap      INTEGER CHECK (proposed_cap IS NULL OR proposed_cap >= 0),
  term_min_count    INTEGER CHECK (term_min_count IS NULL OR term_min_count >= 1), -- P11
  term_list_version BIGINT  NOT NULL DEFAULT 0,      -- §7, solo el trigger
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

`proposed_cap` NULL quiere decir sin declarar, y entonces no se acepta ningún
tema propuesto nuevo (P10). 0 es un tope: ninguno. No hay constante en el código.

**El auto-registro** (P2, opción a): `bob.topic_register_proposed(org_id,
label) RETURNS uuid`, `SECURITY DEFINER`, dueño `bob_migrador`, EXECUTE solo
para `bob_feeder`. En una transacción:
1. toma un candado por organización (`pg_advisory_xact_lock`), para que dos
   corridas no pasen el tope a la vez;
2. si la etiqueta normalizada ya existe, devuelve su `id` cuando está
   `proposed` o `registered`. Cuando está `retired`, anota un rechazo
   `topic_retired` y devuelve NULL;
3. si es un alias activo de un tema (§5.3), devuelve el `topic_id` de ese
   alias cuando el tema está `registered` o `proposed`; si el tema está
   `retired`, anota un rechazo `alias_collision` y devuelve NULL. Así el
   trigger de colisión de §5.3 nunca salta desde esta función: la comprobación
   va antes del INSERT;
4. si no existe, cuenta los `proposed` de la organización. Si está bajo el tope,
   hace `INSERT … ON CONFLICT DO NOTHING` y devuelve el `id`;
5. si no, anota un rechazo y devuelve NULL. **No lanza error.**

**La fila de rechazo** no necesita `topic_id`, porque el tema no existe:

```sql
CREATE TABLE bob.topic_rejections (
  org_id        UUID        NOT NULL REFERENCES bob.organizations(id),
  id            BIGINT      GENERATED ALWAYS AS IDENTITY,
  label_norm    TEXT        NOT NULL,              -- texto redactado (P9)
  reason        TEXT        NOT NULL CHECK (reason IN
                ('cap_reached','cap_not_declared','topic_retired','alias_collision')),
  cap           INTEGER,                           -- el tope que rigió
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  seen_count    BIGINT      NOT NULL DEFAULT 1,
  PRIMARY KEY (org_id, id),
  UNIQUE (org_id, label_norm, reason)
);
```

- **Una fila por etiqueta y motivo.** Mil menciones de la misma etiqueta
  rechazada no hacen mil filas: la función hace `ON CONFLICT … DO UPDATE` de
  `seen_count` y `last_seen_at`.
- **`seen_count` cuenta llamadas, no menciones.** Una reconstrucción vuelve a
  llamar a la función y lo sube (P8). La pantalla dice «N etiquetas rechazadas
  por el tope» contando filas, y nunca suma `seen_count` como menciones.
- **Nunca se atrapa el error de FK para seguir.** El alimentador escribe una
  fila de proyección solo con un `topic_id` que la función le devolvió. Si
  devolvió NULL, no hay fila de tema: hay una fila de rechazo. Un guard busca
  cualquier manejador de `foreign_key_violation` en `bob` (§10, G9).
- Lo que se rechaza no se cuenta en ningún tema.
- `bob_feeder` no tiene permisos directos sobre ella: escribe solo por la
  función. `bob_app` la lee y no la cambia. Por eso no es una tabla de staging
  (`bob_grant_feeder_staging` le daría DELETE a `bob_app`).

---

## 7 · La versión de la lista de términos **[PROPUESTA]**

La decisión pide que la lista vaya versionada y que la versión quede «estampada
en lo que contó». No dice dónde. Esto es lo que propone esta spec, para Federico:

- `topic_config.term_list_version` sube en uno con cada cambio que mueve la
  lista del drone: un tema que entra o sale de `registered`, o un alias que se
  crea, se retira o cambia `exact`. Lo sube un trigger `SECURITY DEFINER`, dueño
  `bob_migrador`, porque el cambio que lo dispara lo hace `bob_app`, que no
  tiene UPDATE sobre esa columna.
- **Nadie más la escribe.** `bob_app` tiene INSERT y UPDATE sobre `topic_config`
  por columna (`org_id`, `proposed_cap`, `term_min_count` para INSERT; las dos
  últimas para UPDATE), nunca `term_list_version`. Un trigger de
  `topic_config` rechaza además cualquier cambio de `term_list_version` que no
  venga de la función de subida (la marca con una variable de transacción que
  solo ella pone), así que no rechaza su propia subida (G21).
- El drone empareja con una versión y la devuelve con lo que contó. Cada fila
  de `proj_topics_*` y de `proj_terms` la lleva en `term_list_version`.
- **Un desfase se ve.** La lectura devuelve el motivo `term_list_stale` en toda
  fila con una versión menor que la vigente, y la versión de cada lado. No
  recalcula nada: la reconstrucción es el camino (§8.5).
- No se guarda qué tenía cada versión. Si hace falta ver qué cambió entre la 3
  y la 4, es otra tabla, y queda abierto (§15).

---

## 8 · Cómo se ve lo ausente

Ausente no es cero (PR-10, FR-30). Los estados son los de Slice 3 y el estado
del canal sale de `bob_cell_state`, no se recalcula. **Hay motivos nuevos**, que
van al vocabulario de Slice 3 y a `CONTEXT.md` cuando se construya:
`capability_not_declared:topics_conversation`, `:topics_turn` y `:terms`,
`drilldown_not_available:topics_turn` y `term_list_stale`.

### 8.1 Estados

| Estado de la celda | Para un tema | Motivo |
|---|---|---|
| `not_configured` | El canal no declara la capacidad (P6) | `capability_not_declared:topics_turn`, `:topics_conversation`, `:terms` |
| `pending` | Sin sellar, o el canal sin lag declarado | `not_sealed`, `lag_not_declared` |
| `not_observed` | Capacidad declarada, sellado, sin filas | `no_rows_for_source` |
| `observed` | Hay fila. Un 0 es un 0 y lleva motivo (UI-03) | `none_observed` |

- **Voz.** En voz no hay turnos: el texto es un solo bloque. Un canal de voz no
  declara `topics_turn`, así que sus preguntas y acciones salen `not_configured`,
  nunca 0. Es una declaración, no una inferencia del tipo de canal.
- **En voz, las menciones de temas registrados son una señal por canal y no un
  drill-down.** La lectura devuelve, para un canal sin `topics_turn`, el motivo
  `drilldown_not_available:topics_turn`. La pantalla lo dice con esas palabras.
- **Un tema propuesto** se pinta como tema, con su estado al lado. Un tema
  `retired` sigue en la historia con su nombre y su estado.

### 8.2 El denominador sin temas (P4, abierto)

Un bucket sin ningún tema no tiene filas, así que se lee `not_observed` aunque
hubiera 40 conversaciones analizadas. Opciones:

- **(a)** Tomar el denominador de `proj_metric_counts` (`session_count`). Cuenta
  las conversaciones que hubo, no las que el drone analizó. Mezcla dos cosas.
- **(b)** Una fila de cobertura por bucket, que diga «analicé N». Pide un sitio
  nuevo: o un `topic_id` reservado (rompe «nunca texto libre» por la puerta de
  atrás), o una tabla más (P1 otra vez).
- **(c)** Aceptarlo: sin filas es `not_observed`, nunca cero. Honesto y pobre.

Sin recomendación: depende de lo que devuelva el drone por bucket (D55).

---

## 9 · RLS y permisos

| Objeto | `bob_feeder` | `bob_app` | `authenticated` | `bob_ai_ro` (BObee) |
|---|---|---|---|---|
| `proj_topics_conversation`, `proj_topics_turn`, `proj_terms` | SELECT, INSERT, UPDATE, DELETE (PR-4) | SELECT | nada | **nada** |
| `topics`, `topic_aliases` | nada directo | SELECT, INSERT, UPDATE | SELECT | **nada** |
| `topic_config` | nada | SELECT; INSERT de `org_id`, `proposed_cap` y `term_min_count`; UPDATE de las dos últimas | SELECT | **nada** |
| `topic_rejections` | nada directo | SELECT | SELECT | **nada** |
| `topic_register_proposed()` | EXECUTE | nada | nada | nada |
| `v_feeder_topic_map` (§12, si hace falta) | SELECT | nada | nada | nada |

- **Quién escribe las proyecciones: `bob_feeder`, solo.** `bob_app` las lee.
- **Ningún rol que corre tiene DELETE ni TRUNCATE** sobre la configuración
  (F-50, F-58). La baja es la de P12.
- RLS por `org_id` en todas, con la política de siempre. La suite de tenancy las
  encuentra sin código nuevo; el guard de permisos de `bob_app`, con el cambio
  de F-64.
- **BObee nunca.** Ninguna vista `v_ai_*` lee estas tablas en v1, y `bob_ai_ro`
  no tiene ningún permiso sobre ellas. Un guard lo descubre (§10, G13).
- Las funciones de lectura que vengan con D55 son invoker, bajo RLS, con cuerpo
  `BEGIN ATOMIC`, para `bob_app` y `authenticated` solamente, como en Slice 4 y
  Slice 7.

---

## 10 · Guards y tests (`tests/slice4b-topics.test.mjs`)

Cada uno se escribe primero y se ve fallar contra la cadena sin su migración o
contra un sabotaje. El sabotaje de cada uno va en
`Documentation/contract-amendments.md`. Los guards descubren, no enumeran.

| | Guard | Se ve fallar con | ¿D55? |
|---|---|---|---|
| G1 | Las proyecciones de `bob` son exactamente las que nombra §6 del contrato, sin un número fijo (P1) | crear una proyección sin su línea en el contrato | Con la primera proyección |
| G2 | `proj_ensure_partition` acepta las de §6 y rechaza cualquier otra y una fecha a mitad de mes; una partición del mes por cada padre de §6 | la versión de ocho con una novena en `bob` | Con la primera proyección |
| G3 | Ninguna vista ni función de `bob` depende a la vez de `proj_topics_conversation` y `proj_topics_turn` (por `pg_depend`) | una vista que suma las dos | Sí |
| G4 | `kind` no cruza de tabla: `theme` solo en conversación; `question` y `action` solo en turno | quitar la CHECK | Sí |
| G5 | Un alias con el `topic_id` de otra organización se rechaza; con D55, también una fila de proyección | una FK sobre `id` solo | No (`topic_aliases`) |
| G6 | Ningún rol que corre tiene DELETE ni TRUNCATE sobre `topics`, `topic_aliases`, `topic_config` ni `topic_rejections` (descubiertas por `org_id`) | dar DELETE a `bob_app` | No |
| G7 | «Facturación», «facturacion» y «FACTURACIÓN» dan un solo `id`, con `ON CONFLICT` | la UNIQUE sobre `label` sin normalizar | No |
| G8 | Con tope 2, el tercer propuesto devuelve NULL y deja una fila `cap_reached`; no sale ningún error | una versión que lanza | No |
| G9 | Ninguna función de `bob` atrapa `foreign_key_violation` ni `23503` (por el cuerpo, en `pg_proc`) | un `EXCEPTION WHEN foreign_key_violation` | No |
| G10 | Tope NULL: todo propuesto nuevo se rechaza con `cap_not_declared` | tratar NULL como sin límite | No |
| G11 | Dos sesiones registrando a la vez no pasan el tope | quitar el candado | No |
| G12 | `bob_feeder` no inserta en `topics` directamente; la función solo la ejecuta `bob_feeder` y es `SECURITY DEFINER` | un GRANT INSERT a `bob_feeder` | No |
| G13 | `bob_ai_ro` no tiene ningún permiso sobre nada de este slice, y ninguna `v_ai_*` depende de ello | una `v_ai_` sobre `topics` | No |
| G14 | Un tema propuesto no admite umbral (dónde, según P3) | quitar el trigger | No (P3) |
| G15 | La versión sube con cada cambio de la lista, y una fila con versión vieja trae `term_list_stale` | un trigger que no cubre `exact` | Lo que sube, no; lo que se estampa, sí |
| G16 | Con el mismo cupo y el mismo registro, reconstruir con el tope lleno pinta lo mismo y no crea filas de rechazo nuevas | una reconstrucción que reintenta como tema lo rechazado | Sí |
| G17 | Voz sin `topics_turn`: `not_configured`, cifra NULL, nunca 0, y `drilldown_not_available:topics_turn` | mapear el tipo de canal | Sí |
| G18 | Todo NULL o 0 que devuelve la lectura lleva al menos un motivo (UI-03) | quitar el motivo de `none_observed` | Sí |
| G19 | Las transiciones de estado son las de §5.2; volver a `proposed` y cambiar `label` se rechazan | quitar el trigger | No |
| G20 | El alimentador pliega y descarta antes de escribir: un término largo o bajo el mínimo no llega a la CHECK y sale en su cuenta de descartados, aparte del par de §8.6 | escribir sin plegar | Sí |
| G21 | `bob_app` no cambia `term_list_version` a mano, ni al insertar ni al actualizar; un alias que `bob_app` da de alta sí la sube | dar UPDATE de fila, o un trigger de subida que no es `SECURITY DEFINER` | No |
| G23 | La función, con una etiqueta que es alias activo de otro tema, devuelve el `topic_id` de ese tema, o un rechazo `alias_collision` si está retirado; nunca un error | quitar la comprobación previa | No |
| G22 | Un alias retirado se puede volver a dar de alta; un alias igual a la etiqueta de otro tema se rechaza, y al revés | la clave sobre `(org_id, alias_norm)` sin filtro | No |

Un test de reconstrucción que pase por `bzzz-vecinos` no existe todavía para
ninguna tabla (§8.5). Este slice no lo arregla.

---

## 11 · Qué se puede construir sin D55

Propuesta: construir ya lo que no depende de lo que devuelva el drone, con P1
(solo si se construye `proj_terms`, que aquí no), P2, P7, P10 y P12 contestadas.

1. `bob.topic_label_norm`, `bob.topics`, `bob.topic_aliases` y `bob.topic_config`,
   con sus estados, su trigger de transiciones, el de colisiones de alias y el
   de la versión (§5, §6, §7).
2. `bob.topic_register_proposed` y `bob.topic_rejections` (§6).
3. El cambio del guard de permisos de `bob_app` para la configuración de clave
   compuesta (F-64).
4. Los guards G5 (sobre `topic_aliases`), G6 a G13, G19 y G21 a G23.

Esto deja listo el lado que firma una persona: el registro, el tope y la lista
con su versión. Ninguna proyección nueva, así que la cuenta de ocho no se mueve
todavía. Lo que firma D55 entra después como un productor y tres tablas, no como
un slice.

## 12 · Qué espera a D55

- **`proj_topics_conversation` y `proj_topics_turn`.** El corte en dos supone
  que el drone devuelve los dos granos. Si D55 dice que solo vuelve uno, sobra
  una tabla; si vuelve otro grano, falta. Una migración propia, para que cambiar
  eso sea cambiar un archivo.
- **`proj_terms`.** Lo que el drone devuelve como término (antes o después de qué
  redacción, con qué forma) no está firmado. Con P1, P9 y P11.
- **El denominador sin temas** (P4) y el significado de `observed = false` (P5).
- **Cómo llegan los temas al alimentador.** El alimentador lee
  `v1/bob/eventos` de `bzzz-vecinos`, con la lista de columnas permitidas de
  Bzzz. Los temas tienen que pasar por ahí, y eso es un cambio de Bzzz.
- **Quizá una tercera vista para el alimentador**, `v_feeder_topic_map`
  (`org_id`, `topic_id`, `label_norm`, `state`). §7.4 dice «exactamente dos
  vistas». Si la función de P2 devuelve el `id`, no hace falta (F-66).
- **Cómo recibe el drone la lista de términos** (temas `registered`, sus alias,
  `exact` y `term_list_version`). Es la frontera del drone, y la decide D55 y P5.
- **Que el drone pliegue igual que `bob.topic_label_norm`** (P7). Un test que
  compare las dos con una lista común, como el que compara `ZERO_RULES` con
  `bob.cell_catalog`.
- **Las reglas del drone que la base no puede comprobar:** emparejar antes de
  la redacción, no desenmascarar LOCATION, y que `proj_terms`, `topics.label` y
  `topic_rejections.label_norm` solo reciban texto redactado (P9).
- **Las capacidades y el catálogo** (P6): la CHECK de `channel_capabilities` y
  las filas de `bob.cell_catalog`, cuya columna `source` hoy no admite estas
  tablas.
- **Las funciones de lectura** (`bob_topic_panel` o similar) y los guards G1 a
  G4, G16 a G18 y G20.

---

## 13 · Hallazgos

Propuestas para el contrato, a Federico. Ninguna aceptada.

- **F-64 · Once proyecciones, no ocho** (P1). Cambia, en el contrato, el
  encabezado de §6, la fila «Exactly eight» de §10 y el texto de §8.3 y §8.6 (que además gana una frase: las cuentas de descartados de `proj_terms` son aparte de su par, no se suman y no tienen por qué ser cero); en
  `tests/slice2-schema.test.mjs`, el encabezado literal que busca, `named.length,
  8` y `partitions.length, 8`; y la lista de `proj_ensure_partition`. Pasa por
  un estado de nueve. También cambia el guard de permisos de `bob_app` (§10 del
  contrato, en `slice2-schema`), que descubre la configuración por una clave de
  una columna `org_id` y no ve `topics` ni `topic_aliases`.
- **F-65 · El alimentador escribe un dato de configuración** (P2). §1 y §9 dicen
  que la configuración la escribe `bob_app`. El auto-registro lo escribe el
  alimentador, por una función con nombre.
- **F-66 · Quizá una tercera vista para el alimentador** (§12). §7.4. Sobra si
  la función de P2 basta.
- **F-67 · `text_rules` guarda temas como texto libre** (P3).
- **F-68 · Plegar acentos sin una extensión aprobada** (P7).
- **F-69 · Un bucket sin temas no tiene denominador** (P4).
- **F-70 · Tres capacidades nuevas** (P6). §9.1, la CHECK de catorce valores y
  `bob.cell_catalog`.
- **F-71 · Texto del drone y de los clientes en `bob`, con su baja** (P9, P11,
  P12).
- **F-72 · El primer estado de un tema se llama `proposed`, no `pending`**
  (§5.2), para no chocar con el estado de la celda.

(Se toman después de revisar `main` y las ramas abiertas el 29 nov: el más alto
en uso es F-63.)

---

## 14 · Migraciones

Después de lo que tenga `main` al empezar la construcción; lo que importa es el
orden. Todas en `bob`, nada en `public` (F-51): las empuja `bob_migrador`.

| Contenido | ¿D55? |
|---|---|
| `slice4b_topics_registry`: `topic_label_norm`, `topics`, `topic_aliases`, `topic_config`, triggers, RLS, permisos | No |
| `slice4b_topic_proposed`: `topic_register_proposed`, `topic_rejections` | No |
| `slice4b_capabilities`: la CHECK de `channel_capabilities` con las tres nuevas y la de `cell_catalog.source` | **Sí** (P6) |
| `slice4b_proj_topics`: las dos tablas de temas y `proj_ensure_partition` con su lista | **Sí** |
| `slice4b_proj_terms`: `proj_terms` y `proj_ensure_partition` con su lista | **Sí** (P1, P9, P11) |
| `slice4b_topic_read`: las funciones de lectura | **Sí** |

**Ninguna entra en `supabase/provision/install-chain.sha256`.** Esa lista es la
cadena que aplica `postgres` una vez, al instalar. Estas van en el paso «resto»
de `scripts/instalar-bob.sh`, como `bob_migrador`, y una caja las instala solo
cuando Henry firma la instalación que las trae.

---

## 15 · Abierto, fuera de esta spec

- D55 entera (Relevo, tarjeta 14): qué devuelve el proveedor por turno y por
  conversación.
- Si se guarda qué contenía cada versión de la lista.
- La retención y la baja de las tablas con texto (P9, P12).
- Umbrales sobre temas, y qué hace `text_rules` con ellos (P3).
- Las pantallas, en bob-web.
