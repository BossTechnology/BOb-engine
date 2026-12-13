# presidio · los reconocedores colombianos del Presidio compartido

El contenedor `bob-presidio` de `/opt/bob` es el mismo para BObee
(`docs/bobee-inference.md` §7.1) y para el relay de sentimiento
(`docs/slice-4-sentiment-producer.md` §5). Todo lo que sale de la caja pasa por
él, y lo que vuelve también. Aquí está su configuración. Como todo lo de D55,
se construye apagado: este directorio no enciende nada ni lo monta ningún
servicio todavía.

La redacción es un esfuerzo razonable y no un filtro (ADR 0002). Se mide y no
bloquea un turno. Si Presidio no responde, no sale nada (BQ-8, SQ-5).

## Archivos

| Archivo | Qué es |
|---|---|
| `recognizers.yaml` | La configuración completa del analizador para `AnalyzerEngineProvider(analyzer_engine_conf_file=...)`: solo español, el modelo `es_core_news_md` de spaCy y el registro de reconocedores |
| `fixtures/casos.json` | El juego ficticio: textos con lo que se debería redactar y casos que no se deben tocar. Todo valor es inventado y evidentemente falso |
| `../tests/presidio-recognizers.test.mjs` | Valida la configuración y mide los reconocedores de patrones sobre el juego, sin red |

## Entidades

| Mínimo de §7.1 | Entidad | Reconocedor |
|---|---|---|
| Nombre de persona | `PERSON` | `SpacyRecognizer`, con el NER en español (`PER` → `PERSON`) |
| Teléfono | `PHONE_NUMBER` | `CoPhoneRecognizer`: móviles 3xx y fijos 60x, con o sin +57 |
| Correo | `EMAIL_ADDRESS` | `EmailRecognizer` |
| Cédula | `CO_CEDULA` | `CoCedulaRecognizer`: con puntos de miles o de seis a diez dígitos, con contexto |
| NIT | `CO_NIT` | `CoNitRecognizer`: nueve dígitos y dígito de verificación tras guion |
| Pasaporte | `CO_PASSPORT` | `CoPassportRecognizer`: dos letras y siete dígitos, con contexto |
| Dirección | `CO_ADDRESS` | `CoAddressRecognizer`: Calle, Carrera, Avenida, Diagonal o Transversal con `#` o `No.` |
| Cuenta o tarjeta | `CO_BANK_ACCOUNT`, `CREDIT_CARD` | `CoBankAccountRecognizer` (3-6-2 con guiones, o una cifra larga con contexto) y `CreditCardRecognizer` (Luhn) |

El registro carga solo lo que la lista nombra, así que los predefinidos en
inglés de Presidio (US_SSN, UK_NHS…) quedan fuera. Presidio valida el registro
sin claves de más: una clave desconocida y el analizador no arranca.

Los patrones de puntuación baja (cédula sin puntos, pasaporte, cuenta larga)
solo pasan el umbral (`default_score_threshold`, 0.4) cuando una palabra de
contexto está cerca. Una cédula de dígitos sueltos sin la palabra «cédula» no
se redacta: es lo que se paga por no redactar cada pedido o radicado.

Los regex se escriben en lo que Python `re` y JavaScript leen igual (sin grupos
con nombre, banderas en línea ni `\A` `\Z`), porque la medición sin red los
corre en JavaScript. El test lo comprueba.

## Medición

### Sin red (CI)

```bash
node --test --test-concurrency=1 tests/presidio-recognizers.test.mjs
```

Mide los reconocedores de patrones (`type: custom`) y aproxima el realce por
contexto de Presidio (+0.35 si una palabra de contexto está en las cinco
anteriores). Imprime, como diagnóstico, cuántos se redactaron por entidad y las
redacciones de más. **No lo afirma:** el banco decide qué es suficiente.
`PERSON`, `EMAIL_ADDRESS` y `CREDIT_CARD` no se miden aquí: necesitan el modelo
o el código de Presidio.

### Con el contenedor (paso manual, fuera de CI)

No hay job: no está verificado que la imagen corra en el runner. La imagen
oficial trae solo `en_core_web_lg`; el modelo en español se descarga a mano. En
una máquina de desarrollo, nunca en una caja.

La imagen define por defecto `NLP_CONF_FILE` y `RECOGNIZER_REGISTRY_CONF_FILE`,
y esas dos le ganan a las secciones de este archivo: hay que dejarlas vacías, o
el analizador arranca en inglés y sin los reconocedores colombianos.

```bash
docker run -d --name presidio-prueba -p 127.0.0.1:5002:3000 \
  -v "$PWD/presidio/recognizers.yaml:/conf/recognizers.yaml:ro" \
  -e ANALYZER_CONF_FILE=/conf/recognizers.yaml \
  -e NLP_CONF_FILE= -e RECOGNIZER_REGISTRY_CONF_FILE= \
  --entrypoint sleep mcr.microsoft.com/presidio-analyzer:latest infinity
docker exec presidio-prueba python -m spacy download es_core_news_md
docker exec -d -w /app -e PORT=3000 -e WORKERS=1 presidio-prueba ./entrypoint.sh
until curl -sf http://127.0.0.1:5002/health >/dev/null; do sleep 3; done

jq -c '.casos[]' presidio/fixtures/casos.json | while read -r caso; do
  texto=$(jq -r .texto <<<"$caso")
  jq -n --arg t "$texto" '{text: $t, language: "es"}' \
    | curl -s -H 'Content-Type: application/json' -d @- http://127.0.0.1:5002/analyze \
    | jq -c --argjson c "$caso" --arg t "$texto" \
        '{id: $c.id, esperado: [$c.esperado[].entidad], hallado: [.[] | {e: .entity_type, v: $t[.start:.end], s: .score}]}'
done
docker rm -f presidio-prueba
```

El resultado (versión de la imagen, del modelo, aciertos por entidad,
redacciones de más) va al registro del banco, no a este repositorio.

### Última medición con contenedor (12 dic)

`presidio-analyzer` 2.2.362 (imagen `latest`, digest `sha256:286e3fa7…`),
spaCy 3.8.11, `es_core_news_md` 3.8.0, sobre los 30 casos del juego:

| Entidad | Redactados |
|---|---|
| `PERSON` | 2/6 |
| `PHONE_NUMBER` | 5/5 |
| `EMAIL_ADDRESS` | 3/3 |
| `CO_CEDULA` | 3/4 |
| `CO_NIT` | 2/2 |
| `CO_PASSPORT` | 1/1 |
| `CO_ADDRESS` | 3/3 |
| `CO_BANK_ACCOUNT` | 2/2 |
| `CREDIT_CARD` | 1/1 |

Ninguna redacción de más. Los nombres perdidos («Cliente Demo», «María Ejemplo
Prueba», «Laura Demo Prueba») el modelo los ve como entidad, pero los etiqueta
`MISC` y no `PER`, y `MISC` se ignora a propósito: tomarlo como persona
redactaría marcas y productos. La cédula perdida es la que no lleva la palabra
«cédula» cerca.
