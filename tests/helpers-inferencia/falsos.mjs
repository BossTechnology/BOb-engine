// Fakes for the BObee service tests (docs/bobee-inference.md §8.2).
//
// The service reaches GoTrue, Presidio and the drone through ports. Here each
// port is a fake that records what it was given and opens no connection: this
// suite calls no model, no real Presidio and no network. The pool is real (a
// pg.Pool against the local stack), wrapped in a spy that records every query
// text the driver received.

// A token checker: a token is a key into a table of claims. An unknown token
// throws, as GoTrue refusing it would.
export function tokensFalsos(tabla) {
  const vistos = []
  return {
    vistos,
    async verificar(token) {
      vistos.push(token)
      if (!Object.hasOwn(tabla, token)) throw new Error('token desconocido')
      return tabla[token]
    },
  }
}

// Presidio: replaces the fake personal data the tests sow with a placeholder.
// `caido` makes it throw, as a Presidio that does not answer.
export function presidioFalso({ caido = false } = {}) {
  const llamadas = []
  return {
    llamadas,
    async redactar(texto) {
      llamadas.push(texto)
      if (caido) throw new Error('presidio no responde')
      return texto
        .replace(/\b3\d{9}\b/g, '<TELEFONO>')
        .replace(/[\w.+-]+@example\.com/g, '<CORREO>')
    },
  }
}

// The drone: `plan` is what the model would return in step 3 (an object, a
// string, or a function of what it was sent); `texto` is the answer of step 6.
export function droneFalso({ plan, texto = 'Respuesta de prueba.' } = {}) {
  const elegir = []
  const redactar = []
  let alElegir = () => {}
  return {
    elegir, redactar,
    // Called once the plan is handed over, so a test can mark the moment.
    despuesDeElegir(fn) { alElegir = fn },
    puertos: {
      async elegir(pedido) {
        elegir.push(pedido)
        const p = typeof plan === 'function' ? plan(pedido) : plan
        alElegir()
        return p
      },
      async redactar(pedido) {
        redactar.push(pedido)
        return { texto: typeof texto === 'function' ? texto(pedido) : texto }
      },
    },
  }
}

// A log sink that keeps every line as the service would print it.
export function registroFalso() {
  const lineas = []
  return { lineas, registrar(entrada) { lineas.push(JSON.stringify(entrada)) } }
}

// The driver's spy: every query text a client of the pool received, with the
// backend pid that ran it.
export function poolEspia(pool) {
  const consultas = []
  return {
    consultas,
    totalCount: () => pool.totalCount,
    async connect() {
      const client = await pool.connect()
      const query = client.query.bind(client)
      return new Proxy(client, {
        get(target, prop) {
          if (prop === 'query') {
            return (texto, ...rest) => {
              consultas.push({
                texto: typeof texto === 'string' ? texto : texto?.text,
                params: Array.isArray(rest[0]) ? rest[0] : undefined,
                pid: target.processID,
              })
              return query(texto, ...rest)
            }
          }
          const v = Reflect.get(target, prop)
          return typeof v === 'function' ? v.bind(target) : v
        },
      })
    },
  }
}

// The sabotage of BS-1: the claim fixed with `false`, so it outlives its
// transaction, and the set_config skipped on the second request. A request
// runs two transactions (canales, then the plan's query), so "the second
// request" is the first call for another tenant. Same signature as fijarClaim
// in inferencia/consulta.mjs.
export function fijarClaimSaboteado() {
  let primero = null
  return async (client, orgId) => {
    primero ??= orgId
    if (orgId !== primero) return
    await client.query(`SELECT set_config('request.jwt.claim', '', false)`)
    await client.query(`SELECT set_config('request.jwt.claims',
      json_build_object('org_id', $1::uuid, 'bob_tx', bob.ai_tx_seal())::text, false)`, [orgId])
  }
}

// A claim that is not JSON: bob.ai_org() raises on it instead of giving NULL
// (follow-up of T-1's APTO). The service never writes one; this is how the
// suite checks that, if one were there, its error reaches no one.
export async function fijarClaimNoJson(client) {
  await client.query(`SELECT set_config('request.jwt.claim', '', true)`)
  await client.query(`SELECT set_config('request.jwt.claims', 'no es json {', true)`)
}
