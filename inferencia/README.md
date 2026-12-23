# The inference service (BObee)

The service that answers a BObee question in the box (`docs/bobee-inference.md`
§2 to §7). This directory holds its core (the closed catalog, the plan's
validation, the sealed transaction and the flow of one question) and its edges
(GoTrue, Presidio, the drone, the switch and the door bob-web calls). **Built off**:
nothing here runs on a box yet, nothing gives `bob_ai_ro` a login, and with no
switch the service answers «no disponible» to every organization.

| File | What it does | Spec |
|---|---|---|
| `catalogo.mjs` | The four queries of the catalog, as constant texts with `$1…$n`, and the closed lists (`metric`, `actor_type`, `state`) | §4 |
| `plan.mjs` | `validarPlan`: what the model returns is checked against the catalog, strictly. No second attempt | §4.1 |
| `consulta.mjs` | `correrEnTenant`: `BEGIN READ ONLY`, `statement_timeout`, the claim local and sealed with `bob.ai_tx_seal()`, the read-back, the query, `COMMIT`. On any failure, `ROLLBACK` and the connection is thrown away | §5 |
| `servicio.mjs` | `crearServicio(...).preguntar({ token, cuerpo })`: the seven steps of §2, the limits and the logs | §2, §3 |
| `bordes/gotrue.mjs` | `crearVerificador`: GoTrue checks the token; the organization is the token's or, on a box, `BOB_ORG_ID` | BQ-4, F-116 |
| `bordes/presidio.mjs` | `crearPresidio`: asks the analyzer and replaces what it finds. The relay can use the same port | §7.1 |
| `bordes/drone.mjs` | `crearDrone`: HTTPS with a client certificate, one deadline per trip, 64 KiB at most | §2, §7 |
| `bordes/interruptor.mjs` | `inferencia.conf`: the switch per organization, the bench, and off by itself with another version | §7.2, §7.3 |
| `bordes/pedir.mjs` | One bounded HTTP request, with no redirects | §3 |
| `servidor.mjs` | `POST /preguntar` for bob-web, `GET /salud` | §9 |
| `main.mjs` | The entry point: environment, files, exit code 2 when they are wrong | §3 |

## Ports

GoTrue, Presidio and the drone enter the core as ports; `bordes/` has the real ones.

| Port | Shape |
|---|---|
| `verificarToken(token)` | the token's claims (`org_id` among them), or a throw |
| `presidio.redactar(texto)` | the redacted text, or a throw |
| `drone.elegir({ pregunta, catalogo, canales })` | the plan, an object or its JSON text |
| `drone.redactar({ pregunta, instrucciones, consulta, parametros, filas })` | `{ texto }` |
| `encendido(orgId)` | `true` to answer; anything else is off |
| `registrar(entrada)` | one log line per question; stdout as JSON by default |

`pool` is a `pg.Pool` connected as `bob_ai_ro` (or a member of it), of the size
of the role's CONNECTION LIMIT (BQ-7).

## What it answers

`{ estado, texto }`, and for `respondida` also `consulta`, `parametros`,
`canales` (alias to `channel_id`) and `filas`. `estado` is one of
`respondida`, `rechazada`, `demasiado_amplio`, `no_disponible`,
`no_autorizado`. Every text but the answer's is a fixed one (`RESPUESTAS`):
no Postgres error and no plan of the model reaches the user.

## Rules it keeps

- The tenant comes from the validated token alone; the body is read for the
  question and nothing else (BQ-4, BS-7).
- The model never writes SQL: it chooses an id and values from closed lists.
  `canal` is an alias of this answer, translated by the service (§4.1, BS-2,
  BS-3).
- Each query runs in its own transaction, with the claim read back before it
  (§5, BS-1). The claim is built by the base with `json_build_object`, so the
  service never writes one that is not JSON.
- The question has 500 characters at most, the query 2 s, the result 500 rows;
  more than that is «demasiado amplio» (§3).
- The logs carry the query's id, its validated parameters, the `org_id`,
  latencies and the result, and never the question's text or the answer's, nor
  an error's message (§3, BS-8).

The tests are `tests/bobee-service.test.mjs` (the core, against the base) and
`tests/bobee-service-bordes.test.mjs` (the edges, against servers on loopback),
with their fakes in `tests/helpers-inferencia/`.

## Running it

`node inferencia/main.mjs`. An image needs `inferencia/`, `feeder/relay/` (the
bench's rule is one, shared with the relay) and the production dependencies.

| Variable | |
|---|---|
| `BOB_GOTRUE_URL` | required, an origin |
| `BOB_ORG_ID` | the organization of the box, as in bob-web |
| `BOB_INFERENCIA_CONF` | the file of the switch; without it, everything is off |
| `BOB_INFERENCIA_PUERTO` | 8080 |

Only when an organization is switched on:

| Variable | |
|---|---|
| `BOB_PRESIDIO_URL` | required, an origin |
| `BOB_AI_RO_ENV_FILE` | required: the file that holds `BOB_AI_RO_CLAVE=<password>` |
| `BOB_AI_RO_DB_HOST`, `_PORT`, `_NAME` | host required; 5432, `postgres` |
| `BOB_DRONE_CA_FILE`, `BOB_DRONE_CERT_FILE`, `BOB_DRONE_KEY_FILE` | required, PEM files |

```json
{
  "organizaciones": [{ "org_id": "00000000-0000-4000-8000-000000000000", "bobee": false }],
  "drone": { "url": "https://drone.example.test" },
  "banco": { "modelo": "modelo-ejemplo-1", "version": "banco-1", "fecha": "2026-01-01", "aprobado": false }
}
```

Switching one on also needs `aceptacion`, `encendida_por` and `encendida_en`.
