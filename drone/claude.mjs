// The provider, behind one function · docs/drone.md §4, §6.
//
// `pedir(trabajo, dato, { plazoMs, reintentos })` gives { valor, modelo, tokens }
// or throws ErrorProveedor with a code. The provider's own message never goes
// further than here: it can quote the text it was sent.

import Anthropic from '@anthropic-ai/sdk'

export const ORIGEN = 'https://api.anthropic.com'

export class ErrorProveedor extends Error {
  constructor(codigo) {
    super(codigo)
    this.codigo = codigo
  }
}

function codigoDe(e) {
  if (e instanceof ErrorProveedor) return e.codigo
  if (e instanceof Anthropic.APIUserAbortError || e instanceof Anthropic.APIConnectionTimeoutError) return 'plazo'
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return 'llave'
  if (e instanceof Anthropic.NotFoundError) return 'modelo'
  if (e instanceof Anthropic.RateLimitError) return 'limite'
  if (e instanceof Anthropic.BadRequestError) return 'pedido'
  if (e instanceof Anthropic.APIConnectionError) return 'conexion'
  return 'proveedor'
}

const REINTENTABLES = new Set(['limite', 'conexion', 'proveedor'])

export function crearClaude({ llave, origen = ORIGEN }) {
  // Everything the SDK would read from the environment is said here, and its log
  // is off: at debug level it writes the body of the requests.
  const cliente = new Anthropic({ apiKey: llave, baseURL: origen, maxRetries: 0, logLevel: 'off' })

  async function intentar(modelo, t, dato, plazoMs) {
    const r = await cliente.messages.create({
      model: modelo, max_tokens: t.maxTokens, system: t.instrucciones,
      output_config: { effort: t.esfuerzo, format: { type: 'json_schema', schema: t.esquema } },
      messages: [{ role: 'user', content: dato }],
    }, { signal: AbortSignal.timeout(Math.max(1, Math.ceil(plazoMs))) })
    // A refusal, a cut or an unmet schema is no answer, whatever the content says.
    if (r.stop_reason !== 'end_turn') throw new ErrorProveedor('parada')
    let valor
    try { valor = JSON.parse(r.content.filter((b) => b.type === 'text').at(-1).text) } catch { throw new ErrorProveedor('forma') }
    return { valor, modelo: r.model, tokens: { entrada: r.usage?.input_tokens ?? 0, salida: r.usage?.output_tokens ?? 0 } }
  }

  return {
    // The deadline is of the whole thing, the second attempt included.
    async pedir(modelo, trabajo, dato, { plazoMs, pausaMs = 500 }) {
      const tope = performance.now() + plazoMs
      for (let intento = 1; ; intento++) {
        try { return await intentar(modelo, trabajo, dato, tope - performance.now()) } catch (e) {
          const codigo = codigoDe(e)
          if (intento === 2 || !REINTENTABLES.has(codigo) || tope - performance.now() <= pausaMs) throw new ErrorProveedor(codigo)
          await new Promise((ok) => { setTimeout(ok, pausaMs) })
        }
      }
    },
  }
}
