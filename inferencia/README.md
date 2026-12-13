# The inference service (BObee), its core

The service that answers a BObee question in the box (`docs/bobee-inference.md`
§2 to §5). This directory holds its core: the closed catalog, the plan's
validation, the sealed transaction and the flow of one question. **Built off**:
nothing here runs on a box yet, nothing gives `bob_ai_ro` a login, and with no
switch the service answers «no disponible» to every organization.

| File | What it does | Spec |
|---|---|---|
| `catalogo.mjs` | The four queries of the catalog, as constant texts with `$1…$n`, and the closed lists (`metric`, `actor_type`, `state`) | §4 |
| `plan.mjs` | `validarPlan`: what the model returns is checked against the catalog, strictly. No second attempt | §4.1 |
| `consulta.mjs` | `correrEnTenant`: `BEGIN READ ONLY`, `statement_timeout`, the claim local and sealed with `bob.ai_tx_seal()`, the read-back, the query, `COMMIT`. On any failure, `ROLLBACK` and the connection is thrown away | §5 |
| `servicio.mjs` | `crearServicio(...).preguntar({ token, cuerpo })`: the seven steps of §2, the limits and the logs | §2, §3 |

## Ports

GoTrue, Presidio and the drone enter as ports. This directory opens no network,
calls no model and holds no key; the real adapters are T-4's.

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

The tests are `tests/bobee-service.test.mjs`, with their fakes in
`tests/helpers-inferencia/`.
