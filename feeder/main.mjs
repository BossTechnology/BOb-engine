// The feeder's entry point: reads its configuration, builds the HTTPS truth
// store of task 3.7 and runs `runFeeder` against it. How it is invoked, what it
// reads and what it prints: feeder/README.md. Scheduling it belongs to the box's
// compose (Bob-New, deploy/caja), not to this repository.
//
//   node feeder/main.mjs                          the last BOB_FEEDER_LOOKBACK_SECONDS up to the watermark
//   node feeder/main.mjs --from ISO --to ISO      a window, or a rebuild: stepped, one transaction per tenant per step
//   node feeder/main.mjs --member-refs            also ask for member_refs_seen (not covered: reported, not fatal)
//
// Exit code: 0 the run completed; 1 a step failed (the line says where to resume);
// 2 the configuration is wrong. Warnings and anomalies do not change it: they are
// printed in the final report, because a quiet run and a run that noticed something
// must not look the same.
//
// It prints one JSON line per event to stdout, and never a credential: the files
// are named, the database URL is not echoed.

import { readFileSync, openSync, fstatSync, readSync, closeSync, constants as fsConstants } from 'node:fs'
import { isIPv6 } from 'node:net'
import { pathToFileURL } from 'node:url'
import {
  VecinosTruthStore, VecinosError, DEFAULT_WINDOW_SECONDS, MAX_PAGE_LIMIT,
} from './vecinos-truth-store.mjs'
import {
  runFeeder, stageMemberRefs, readMaps, DEFAULT_CONTEXT_SECONDS, DEFAULT_FEEDER_VERSION,
} from './reference-feeder.mjs'

const FIVE_MINUTES_MS = 300_000
export class ConfigError extends Error {}

const int = (env, name, def, { min = 0, max = Infinity, multipleOf = 1 } = {}) => {
  const raw = env[name]
  if (raw === undefined || raw === '') return def
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max || n % multipleOf !== 0) {
    throw new ConfigError(`${name} must be an integer from ${min} to ${max === Infinity ? 'any' : max}` +
      `${multipleOf > 1 ? `, a multiple of ${multipleOf}` : ''}`)
  }
  return n
}

// The login of bob_feeder, in exactly one of three ways: a full URL file, a full URL
// variable (laboratory), or the box's way: host, port, name and user as variables and the
// password from a KEY=VALUE file (BOB_FEEDER_CLAVE), because the box refuses any mounted
// file that holds a URL with a password in it. Two ways at once is a ConfigError, not a
// silent choice. No message here carries the password, the contents of a file, nor the
// value of a variable: they name the variable.
export const PASSWORD_KEY = 'BOB_FEEDER_CLAVE'
export const MAX_SECRET_FILE_BYTES = 4096
const LOGIN_MODES = ['BOB_FEEDER_DB_URL_FILE', 'BOB_FEEDER_DB_URL', 'BOB_FEEDER_ENV_FILE']

// The password file: a regular file of at most MAX_SECRET_FILE_BYTES, checked on the
// descriptor that is read (not on the path, which could change in between). A FIFO or a
// device is refused before anything is read from it. It is opened O_NONBLOCK so that
// opening a FIFO returns at once (a plain open would wait for a writer) and the fstat
// below can refuse it.
export function readSecretFile(path, max = MAX_SECRET_FILE_BYTES) {
  const fail = (code) => Object.assign(new Error(code), { code })
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) throw fail('ENOTREGULAR')
    if (st.size > max) throw fail('ETOOBIG')
    const buf = Buffer.alloc(max + 1)
    let n = 0; let r
    while (n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0) n += r
    if (n > max) throw fail('ETOOBIG')
    return buf.subarray(0, n).toString('utf8')
  } finally { closeSync(fd) }
}

function readKeyValue(text, key) {
  let found = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1 || line.slice(0, eq).trim() !== key) continue
    let v = line.slice(eq + 1).trim()
    if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1)
    found = v
  }
  return found
}

// A host is a plain name or address, or a bracketed IPv6 address: nothing that the URL
// parser could read as user info (@), path (/), query (?) or fragment (#).
const HOST = /^[A-Za-z0-9.-]+$|^\[[0-9a-fA-F:]+\]$/

// pg-connection-string decodes the user with decodeURIComponent but the database name
// with decodeURI, which leaves %2F, %23 and the rest of the reserved set escaped. So a
// piece goes into the URL only if pg's decoder gives it back as it was.
function escaped(name, value, decode) {
  let out
  try { out = encodeURIComponent(value) } catch {
    throw new ConfigError(`${name} is not valid text`)
  }
  if (decode(out) !== value) {
    throw new ConfigError(`${name} has a character pg would not read back (one of ; / ? : @ & = + $ , #)`)
  }
  return out
}

function readDbUrl(env, readSecret) {
  if (env[PASSWORD_KEY] !== undefined) {
    throw new ConfigError(`${PASSWORD_KEY} is set in the environment: the password goes in the file that ` +
      'BOB_FEEDER_ENV_FILE names, never in a variable. Unset it')
  }
  const modes = LOGIN_MODES.filter((m) => env[m])
  if (modes.length > 1) {
    throw new ConfigError(`more than one database login is set (${modes.join(', ')}): set only one`)
  }
  if (env.BOB_FEEDER_DB_URL_FILE) {
    try { return readSecret(env.BOB_FEEDER_DB_URL_FILE).trim() } catch (e) {
      throw new ConfigError(`BOB_FEEDER_DB_URL_FILE: cannot read ${env.BOB_FEEDER_DB_URL_FILE}: ${e.code ?? e.message}`)
    }
  }
  if (env.BOB_FEEDER_DB_URL) return env.BOB_FEEDER_DB_URL
  if (!env.BOB_FEEDER_ENV_FILE) {
    throw new ConfigError('no database login: set BOB_FEEDER_ENV_FILE (a KEY=VALUE file with ' +
      `${PASSWORD_KEY}) and BOB_FEEDER_DB_HOST, or BOB_FEEDER_DB_URL_FILE / BOB_FEEDER_DB_URL (see .env.example)`)
  }
  if (!env.BOB_FEEDER_DB_HOST) throw new ConfigError('BOB_FEEDER_DB_HOST is not set (see .env.example)')
  const host = env.BOB_FEEDER_DB_HOST
  if (!HOST.test(host) || (host.startsWith('[') && !isIPv6(host.slice(1, -1)))) {
    throw new ConfigError('BOB_FEEDER_DB_HOST must be a name or address of letters, digits, dots and hyphens, ' +
      'or an IPv6 address in brackets')
  }
  const rawPort = env.BOB_FEEDER_DB_PORT
  if (rawPort !== undefined && rawPort !== '' && !/^[0-9]+$/.test(rawPort)) {
    throw new ConfigError('BOB_FEEDER_DB_PORT must be digits only, from 1 to 65535')
  }
  const port = int(env, 'BOB_FEEDER_DB_PORT', 5432, { min: 1, max: 65535 })
  const dbName = env.BOB_FEEDER_DB_NAME || 'postgres'
  // Only the name goes in the path: the URL parser resolves a segment of dots, so pg would get no
  // database. (The user sits before the @, where dots are ordinary characters.)
  if (/^\.{1,2}$/.test(dbName)) throw new ConfigError('BOB_FEEDER_DB_NAME cannot be only dots (a path segment)')
  const name = escaped('BOB_FEEDER_DB_NAME', dbName, decodeURI)
  const user = escaped('BOB_FEEDER_DB_USER', env.BOB_FEEDER_DB_USER || 'bob_feeder', decodeURIComponent)

  let text
  try { text = readSecret(env.BOB_FEEDER_ENV_FILE) } catch (e) {
    throw new ConfigError(`BOB_FEEDER_ENV_FILE: cannot read ${env.BOB_FEEDER_ENV_FILE}: ${e.code ?? 'error'}`)
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_SECRET_FILE_BYTES) {
    throw new ConfigError(`BOB_FEEDER_ENV_FILE: ${env.BOB_FEEDER_ENV_FILE} is over ${MAX_SECRET_FILE_BYTES} bytes`)
  }
  const password = readKeyValue(text, PASSWORD_KEY)
  if (!password) throw new ConfigError(`BOB_FEEDER_ENV_FILE: ${env.BOB_FEEDER_ENV_FILE} has no ${PASSWORD_KEY}`)
  return `postgresql://${user}:${encodeURIComponent(password)}@${host}:${port}/${name}`
}

// Everything the entry point needs, from the environment and the files it names.
// `readText` is injected so a test does not need the files; the database login is read
// with `readSecret`, which by default is readSecretFile and, when a test injects
// `readText`, that same function.
const readUtf8 = (p) => readFileSync(p, 'utf8')
export function readConfig(env, readText = readUtf8, readSecret = readText === readUtf8 ? readSecretFile : readText) {
  const need = (name) => {
    if (!env[name]) throw new ConfigError(`${name} is not set (see .env.example)`)
    return env[name]
  }
  const file = (name) => {
    const path = need(name)
    try { return readText(path) } catch (e) {
      throw new ConfigError(`${name}: cannot read ${path}: ${e.code ?? e.message}`)
    }
  }
  const url = need('BOB_VECINOS_URL')
  if (!/^https:\/\//.test(url)) throw new ConfigError('BOB_VECINOS_URL must be https:// : the service speaks mutual TLS')

  const dbUrl = readDbUrl(env, readSecret)

  return {
    // The box's own tenant. Required: it is what keeps another tenant's event out
    // of the projections (P5 §8, objection 3), so a run cannot start without it.
    tenant: need('BOB_VECINOS_TENANT'),
    sources: env.BOB_VECINOS_SOURCES ? env.BOB_VECINOS_SOURCES.split(',').map((s) => s.trim()).filter(Boolean) : null,
    dbUrl,
    store: {
      baseUrl: url,
      ca: file('BOB_VECINOS_CA_FILE'), cert: file('BOB_VECINOS_CERT_FILE'), key: file('BOB_VECINOS_KEY_FILE'),
      windowSeconds: int(env, 'BOB_VECINOS_WINDOW_SECONDS', DEFAULT_WINDOW_SECONDS, { min: 300, multipleOf: 300 }),
      pageLimit: int(env, 'BOB_VECINOS_PAGE_LIMIT', MAX_PAGE_LIMIT, { min: 1, max: MAX_PAGE_LIMIT }),
      watermarkDays: int(env, 'BOB_VECINOS_WATERMARK_DAYS', 2, { min: 1, max: 30 }),
      timeoutMs: int(env, 'BOB_VECINOS_TIMEOUT_MS', 30_000, { min: 1 }),
      maxRetries: int(env, 'BOB_VECINOS_MAX_RETRIES', 3, { min: 0, max: 20 }),
      retryBaseMs: int(env, 'BOB_VECINOS_RETRY_BASE_MS', 1_000, { min: 1 }),
    },
    feeder: {
      stepSeconds: int(env, 'BOB_FEEDER_STEP_SECONDS', 86_400, { min: 300, multipleOf: 300 }),
      lookbackSeconds: int(env, 'BOB_FEEDER_LOOKBACK_SECONDS', 86_400, { min: 300, multipleOf: 300 }),
      contextSeconds: int(env, 'BOB_FEEDER_CONTEXT_SECONDS', DEFAULT_CONTEXT_SECONDS, { min: 0 }),
      readAheadSeconds: env.BOB_FEEDER_READ_AHEAD_SECONDS ? int(env, 'BOB_FEEDER_READ_AHEAD_SECONDS', null, { min: 0 }) : null,
      version: env.BOB_FEEDER_VERSION || `${DEFAULT_FEEDER_VERSION}+vecinos`,
    },
  }
}

export function readArgs(argv) {
  const out = { from: null, to: null, memberRefs: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--from' || a === '--to') {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new ConfigError(`${a} needs a value`)
      out[a.slice(2)] = argv[++i]
    } else if (a === '--member-refs') out.memberRefs = true
    else throw new ConfigError(`unknown argument ${a}`)
  }
  if ((out.from === null) !== (out.to === null)) throw new ConfigError('--from and --to go together')
  for (const k of ['from', 'to']) {
    if (out[k] !== null) {
      const t = new Date(out[k]).getTime()
      if (Number.isNaN(t) || t % FIVE_MINUTES_MS !== 0) {
        throw new ConfigError(`--${k} ${out[k]} is not a time on a five-minute boundary`)
      }
    }
  }
  if (out.from !== null && !(new Date(out.to) > new Date(out.from))) throw new ConfigError('--from must be before --to')
  return out
}

// [from, to) cut in steps of `stepSeconds` from `from`, the last one shorter.
export function stepsOf(from, to, stepSeconds) {
  const out = []
  const end = new Date(to).getTime()
  for (let s = new Date(from).getTime(); s < end; s += stepSeconds * 1000) {
    out.push({ from: new Date(s).toISOString(), to: new Date(Math.min(s + stepSeconds * 1000, end)).toISOString() })
  }
  return out
}

// SR-2 says channels.source_key equals bzzz.source and nothing checks it: a
// source_key with no source returns nothing and looks like a quiet channel. This
// reads both sides. `sources`: what v1/bob/marca_de_agua lists; `channels`: BOb's
// channels of this tenant, with their declared lag (null when undeclared, O1).
export function checkSources({ sources, channels, now }) {
  const out = []
  const bySource = new Map(sources.map((s) => [s.source, s]))
  const keys = new Set(channels.map((c) => c.source_key))
  for (const c of channels) {
    const s = bySource.get(c.source_key)
    if (!s) {
      out.push({ kind: 'channel_without_source', source: c.source_key,
        message: `channel ${c.source_key} has no source in the box (or none with events in the last days): it reads as a quiet channel` })
      continue
    }
    // The declared lag is what seals; the watermark is what says it still holds.
    if (c.lag_seconds !== null && c.lag_seconds !== undefined &&
        s.ingestedUntil.getTime() < new Date(now).getTime() - c.lag_seconds * 1000) {
      out.push({ kind: 'source_stale', source: c.source_key,
        message: `source ${c.source_key} last ingested at ${s.ingestedUntil.toISOString()}, older than its declared lag of ${c.lag_seconds} s` })
    }
  }
  for (const s of sources) {
    if (!keys.has(s.source)) {
      out.push({ kind: 'source_without_channel', source: s.source,
        message: `source ${s.source} is in the box and in no channel of BOb: its events are not mapped` })
    }
  }
  return out
}

const floor5 = (ms) => Math.floor(ms / FIVE_MINUTES_MS) * FIVE_MINUTES_MS

// The run. `deps` is for the tests; the defaults are the real ones.
export async function run({ env = process.env, argv = process.argv.slice(2), deps = {} } = {}) {
  const log = deps.log ?? ((o) => process.stdout.write(`${JSON.stringify(o)}\n`))
  const now = deps.now ?? (() => new Date())
  let cfg; let args
  try {
    args = readArgs(argv)
    cfg = readConfig(env, deps.readText)
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e
    log({ event: 'config_error', message: e.message })
    return { exitCode: 2 }
  }

  const connect = deps.connect ?? (async (url) => {
    const { default: pg } = await import('pg')
    const c = new pg.Client({ connectionString: url })
    // Without a listener a socket error (ETIMEDOUT while closing, say) is an uncaught
    // exception: said instead, and the run's own exit code stands.
    c.on('error', (e) => log({ event: 'db_error', code: e.code ?? null, message: e.message }))
    await c.connect()
    return c
  })
  const feeder = deps.runFeeder ?? runFeeder
  const stage = deps.stageMemberRefs ?? stageMemberRefs
  const makeStore = deps.makeStore ?? ((c) => new VecinosTruthStore(c))

  const db = await connect(cfg.dbUrl)
  let store
  try {
    // BOb's channels of this box: their source_keys are the sources the watermark is the minimum over.
    const maps = await (deps.readMaps ?? readMaps)(db)
    const channels = [...maps.channelByKey.values()].filter((c) => c.tenant_slug === cfg.tenant && c.source_key)
    if (channels.length === 0) {
      log({ event: 'no_channels', tenant: cfg.tenant,
        message: 'BOb has no channel with a source_key for this tenant: there is nothing to feed' })
      return { exitCode: 1 }
    }
    store = makeStore({ ...cfg.store, tenant: cfg.tenant,
      sources: cfg.sources ?? [...new Set(channels.map((c) => c.source_key))] })

    let from = args.from && new Date(args.from).toISOString()
    let to = args.to && new Date(args.to).toISOString()
    if (from === null) {
      // The ordinary run: the last lookback up to the watermark. A run that replays
      // a window is the same as one that fills it (§8.5), so it can overlap the last.
      const wm = await store.watermark()
      to = new Date(floor5(wm.getTime())).toISOString()
      from = new Date(new Date(to).getTime() - cfg.feeder.lookbackSeconds * 1000).toISOString()
    }
    const found = checkSources({ sources: await store.sourceWatermarks(), channels, now: now() })
    for (const w of found) log({ event: 'warning', ...w })

    const steps = stepsOf(from, to, cfg.feeder.stepSeconds)
    log({ event: 'start', tenant: cfg.tenant, from, to, steps: steps.length,
      windowSeconds: cfg.store.windowSeconds, stepSeconds: cfg.feeder.stepSeconds })
    const done = []
    for (const [i, step] of steps.entries()) {
      try {
        const r = await feeder(db, store, {
          from: step.from, to: step.to, boxTenant: cfg.tenant, feederVersion: cfg.feeder.version,
          contextSeconds: cfg.feeder.contextSeconds, readAheadSeconds: cfg.feeder.readAheadSeconds,
        })
        done.push({ ...step, unmappedEvents: r.unmappedEvents, unresolvedAgentRefs: r.unresolvedAgentRefs })
        log({ event: 'step_done', step: i + 1, of: steps.length, ...step,
          unmappedEvents: r.unmappedEvents, unresolvedAgentRefs: r.unresolvedAgentRefs,
          untypedTurns: r.untypedTurns ?? 0, translatedWithoutRef: r.translatedWithoutRef ?? 0,
          supersededCalls: r.supersededCalls ?? 0,
          repeatedCloses: r.repeatedCloses ?? 0,
          watermark: new Date(r.watermark).toISOString() })
      } catch (e) {
        // The steps before this one are committed (one transaction per tenant per step), and the
        // state of this one is untouched or whole. A replay of it is the same as its first run.
        log({ event: 'step_failed', step: i + 1, of: steps.length, ...step, code: e.code ?? null, message: e.message,
          resume: `--from ${step.from} --to ${to}` })
        log({ event: 'report', ok: false, ...store.report?.() })
        return { exitCode: 1, done }
      }
    }

    let memberRefs = 'skipped'
    if (args.memberRefs) {
      // Not covered by the two views of Wednesday: the store refuses, stageMemberRefs
      // catches it per tenant and says so. It does not stop the run.
      memberRefs = await stage(db, store, { from, to, boxTenant: cfg.tenant })
      for (const [orgId, r] of Object.entries(memberRefs)) {
        if (r.error) log({ event: 'member_refs_failed', orgId, staged: r.staged, error: r.error })
      }
    }
    log({ event: 'report', ok: true, steps: done.length, memberRefs, ...store.report?.() })
    return { exitCode: 0, done, memberRefs }
  } finally {
    store?.close?.()
    await closeDb(db, { log, ms: deps.closeMs })
  }
}

// How long the feeder waits for the database to finish closing the connection.
export const DB_CLOSE_MS = 5_000

// pg's end() sends Terminate, half-closes the socket and resolves only when the other
// side closes too. Something in between that does not pass the close on (model-01,
// 30 Nov) left every run hanging after its last line until the box's timeout cut it
// (124, no cron). So the close is bounded: past DB_CLOSE_MS the socket is destroyed,
// said with a line, and the run's own exit code stands. The timer is not unref'd:
// with it unref'd a close that hangs without holding the loop would end the process
// before run() resolves, with exit code 0.
export async function closeDb(db, { log = () => {}, ms = DB_CLOSE_MS } = {}) {
  if (!db?.end) return
  const LATE = Symbol('late')
  let timer
  const late = new Promise((r) => { timer = setTimeout(() => r(LATE), ms) })
  let clean = false
  try {
    const outcome = await Promise.race([Promise.resolve(db.end()), late])
    if (outcome === LATE) {
      log({ event: 'db_close_timeout', seconds: ms / 1000,
        message: 'the database did not finish closing the connection; the socket is destroyed' })
    } else clean = true
  } catch (e) {
    log({ event: 'db_close_failed', message: e.message })
  } finally {
    clearTimeout(timer)
  }
  if (!clean) db.connection?.stream?.destroy?.()
}

// Run as a script.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().then((r) => { process.exitCode = r.exitCode }).catch((e) => {
    // An error that is not the run's own (a bug, the database down): said, with a code.
    process.stdout.write(`${JSON.stringify({ event: 'fatal', code: e instanceof VecinosError ? e.code : null, message: e.message })}\n`)
    process.exitCode = 1
  })
}
