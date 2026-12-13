// BOb-40 · the Colombian recognizers of the shared Presidio.
//
// docs/bobee-inference.md §7.1 and docs/slice-4-sentiment-producer.md §5: every
// question to BObee and every sentiment turn goes through `bob-presidio` before
// it leaves the box. The minimum entities are a person's name, phone, email,
// identity document (cédula, NIT, passport), address, and account or card
// number, and the Colombian ones need recognizers of their own and the Spanish
// model. Redaction is a reasonable effort and not a filter (ADR 0002): it is
// measured, and it does not block.
//
// So this file has two halves.
//   - The configuration, presidio/recognizers.yaml: Spanish only, the Spanish
//     spaCy model, every minimum entity covered, every regex portable. These
//     assertions block, because a config that drops an entity is a hole.
//   - The fictitious set, presidio/fixtures/casos.json: what the pattern
//     recognizers would redact, measured here without a network. The numbers
//     are reported, never asserted. What needs the NER model (names) or a
//     predefined recognizer (email, card) is measured by the manual step in
//     presidio/README.md, against a running container.
//
// Pure: no database, no container, no new dependency. The YAML is read by the
// small reader below, which accepts only the subset the file declares in its
// header and fails on anything else.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CONFIG = join(ROOT, 'presidio/recognizers.yaml')
const CASES = join(ROOT, 'presidio/fixtures/casos.json')

// The minimum entities of §7.1, each with the Presidio entities that may cover
// it. A category with none of them configured for `es` is a hole.
const MINIMUM = {
  'nombre de persona': ['PERSON'],
  'teléfono': ['PHONE_NUMBER'],
  'correo': ['EMAIL_ADDRESS'],
  'cédula': ['CO_CEDULA'],
  'NIT': ['CO_NIT'],
  'pasaporte': ['CO_PASSPORT'],
  'dirección': ['CO_ADDRESS'],
  'cuenta o tarjeta': ['CO_BANK_ACCOUNT', 'CREDIT_CARD'],
}

// ---------------------------------------------------------------------------
// The YAML subset: block mappings and block sequences by indentation, plain or
// single-quoted scalars, integers and floats, `#` comments on their own line.
// No flow collections, anchors, tags, multi-line or double-quoted scalars.

function scalar(raw, where) {
  if (raw.startsWith("'")) {
    if (!raw.endsWith("'") || raw.length < 2) throw new Error(`${where}: unterminated quote`)
    return raw.slice(1, -1).replaceAll("''", "'")
  }
  if (/^["[{&*!|>]/.test(raw)) throw new Error(`${where}: outside the YAML subset: ${raw}`)
  if (/^-?\d+$/.test(raw)) return Number(raw)
  if (/^-?\d+\.\d+$/.test(raw)) return Number(raw)
  if (raw === 'true' || raw === 'false') return raw === 'true'
  if (/\s#/.test(raw)) throw new Error(`${where}: trailing comment, outside the subset`)
  return raw
}

function readYaml(text) {
  const lines = text.split('\n')
    .map((l, i) => ({ n: i + 1, indent: l.length - l.trimStart().length, body: l.trim() }))
    .filter((l) => l.body && !l.body.startsWith('#'))
  for (const l of lines) if (/\t/.test(text.split('\n')[l.n - 1].slice(0, l.indent))) throw new Error(`line ${l.n}: tab`)
  let i = 0

  function block(indent) {
    if (lines[i].body.startsWith('- ') || lines[i].body === '-') return seq(indent)
    return map(indent)
  }
  function map(indent) {
    const out = {}
    while (i < lines.length && lines[i].indent === indent && !lines[i].body.startsWith('-')) {
      const { n, body } = lines[i]
      const m = body.match(/^([A-Za-z_][A-Za-z0-9_]*):(?:\s+(.*))?$/)
      if (!m) throw new Error(`line ${n}: expected a key`)
      if (m[1] in out) throw new Error(`line ${n}: duplicate key ${m[1]}`)
      i++
      if (m[2] !== undefined) out[m[1]] = scalar(m[2], `line ${n}`)
      else if (i < lines.length && lines[i].indent > indent) out[m[1]] = block(lines[i].indent)
      else if (i < lines.length && lines[i].indent === indent && lines[i].body.startsWith('-')) out[m[1]] = seq(indent)
      else throw new Error(`line ${n}: empty value`)
    }
    return out
  }
  function seq(indent) {
    const out = []
    while (i < lines.length && lines[i].indent === indent && lines[i].body.startsWith('-')) {
      const { n, body } = lines[i]
      const rest = body.slice(1).trimStart()
      if (!rest) throw new Error(`line ${n}: empty sequence item`)
      if (/^[A-Za-z_][A-Za-z0-9_]*:(\s|$)/.test(rest)) {
        // A mapping that starts on the dash line: re-read it at its own column.
        lines[i] = { n, indent: indent + (body.length - rest.length), body: rest }
        out.push(map(lines[i].indent))
      } else {
        out.push(scalar(rest, `line ${n}`))
        i++
      }
    }
    return out
  }

  const doc = block(lines[0].indent)
  if (i !== lines.length) throw new Error(`line ${lines[i].n}: unexpected indentation`)
  return doc
}

// ---------------------------------------------------------------------------

const config = readYaml(readFileSync(CONFIG, 'utf8'))
const registry = config.recognizer_registry
const recognizers = registry.recognizers

const languagesOf = (r) => r.supported_language
  ? [r.supported_language]
  : (r.supported_languages ?? []).map((l) => (typeof l === 'string' ? l : l.language))
const entitiesOf = (r) => r.supported_entity
  ? [r.supported_entity]
  : r.supported_entities ?? (r.name === 'SpacyRecognizer' ? ['PERSON'] : PREDEFINED[r.name] ?? [])
const contextOf = (r) => r.context
  ?? (r.supported_languages ?? []).flatMap((l) => (typeof l === 'object' ? l.context ?? [] : []))

// The entities each predefined recognizer this file uses is known to emit.
const PREDEFINED = {
  EmailRecognizer: ['EMAIL_ADDRESS'],
  CreditCardRecognizer: ['CREDIT_CARD'],
  SpacyRecognizer: ['PERSON'],
}

// Python `re` and JavaScript must read every regex the same way, because the
// offline measurement runs it in JavaScript. These constructs differ or do not
// exist in one of them.
const NOT_PORTABLE = [
  [/\(\?P</, 'Python named group'],
  [/\(\?[aiLmsux]+\)/, 'inline flags'],
  [/\\[AZz]/, 'Python anchors'],
  [/[*+?}]\+/, 'possessive quantifier'],
  [/\\[pP]\{/, 'unicode property'],
]

// Presidio's global_regex_flags is a Python re bitmask.
function jsFlags(mask) {
  let f = 'g'
  if (mask & 2) f += 'i'
  if (mask & 8) f += 'm'
  if (mask & 16) f += 's'
  return f
}

describe('presidio/recognizers.yaml', () => {
  test('the reader rejects what is outside its subset', () => {
    assert.throws(() => readYaml('a: [1, 2]\n'))
    assert.throws(() => readYaml('a: "x"\n'))
    assert.throws(() => readYaml('a: 1\na: 2\n'))
    assert.deepEqual(readYaml("a:\n  - b: 'x''y'\n    c: 0.5\n"), { a: [{ b: "x'y", c: 0.5 }] })
  })

  test('Spanish only, with the Spanish spaCy model', () => {
    assert.deepEqual(config.supported_languages, ['es'])
    assert.deepEqual(registry.supported_languages, ['es'])
    const nlp = config.nlp_configuration
    assert.equal(nlp.nlp_engine_name, 'spacy')
    assert.deepEqual(nlp.models.map((m) => m.lang_code), ['es'])
    assert.ok(config.default_score_threshold > 0 && config.default_score_threshold < 1)
    assert.match(nlp.models[0].model_name, /^es_core_news_(sm|md|lg)$/)
    // spaCy's Spanish NER says PER, not PERSON: without the mapping no name is found.
    assert.equal(nlp.ner_model_configuration.model_to_presidio_entity_mapping.PER, 'PERSON')
    for (const r of recognizers) {
      assert.deepEqual(languagesOf(r), ['es'], `${r.name} is not configured for es only`)
    }
  })

  // Presidio validates the registry with extra="forbid" (2.2.362,
  // RecognizerRegistryConfig): an unknown key and the whole analyzer refuses
  // to start, which is how `load_predefined_recognizers` was found. A registry
  // read from configuration loads only what it lists, so the English defaults
  // (US_SSN, UK_NHS…) stay out without a key for it.
  test('the registry carries only the keys Presidio accepts', () => {
    const extra = Object.keys(registry)
      .filter((k) => !['supported_languages', 'global_regex_flags', 'recognizers'].includes(k))
    assert.deepEqual(extra, [], `Presidio refuses to start on: ${extra.join(', ')}`)
  })

  test('every minimum entity of §7.1 is covered for es', () => {
    const covered = new Set(recognizers.flatMap(entitiesOf))
    const holes = Object.entries(MINIMUM)
      .filter(([, entities]) => !entities.some((e) => covered.has(e)))
      .map(([category]) => category)
    assert.deepEqual(holes, [], `no recognizer covers: ${holes.join(', ')}`)
  })

  test('every custom recognizer is well formed', () => {
    const names = recognizers.map((r) => r.name)
    assert.equal(new Set(names).size, names.length, 'duplicate recognizer names')
    for (const r of recognizers.filter((x) => x.type === 'custom')) {
      assert.ok(r.supported_entity, `${r.name}: no supported_entity`)
      assert.ok(Array.isArray(r.patterns) && r.patterns.length, `${r.name}: no patterns`)
      assert.ok(contextOf(r).length, `${r.name}: no context words, so a low score is never raised`)
      for (const p of r.patterns) {
        assert.ok(p.name && p.regex, `${r.name}: pattern without name or regex`)
        assert.ok(typeof p.score === 'number' && p.score > 0 && p.score <= 1, `${r.name}/${p.name}: score`)
        for (const [re, what] of NOT_PORTABLE) {
          assert.doesNotMatch(p.regex, re, `${r.name}/${p.name}: ${what} reads differently in Python and JavaScript`)
        }
        assert.doesNotThrow(() => new RegExp(p.regex, jsFlags(registry.global_regex_flags)), `${r.name}/${p.name}`)
      }
    }
    for (const r of recognizers.filter((x) => x.type !== 'custom')) {
      assert.equal(r.type, 'predefined', `${r.name}: type must be custom or predefined`)
      assert.ok(r.name in PREDEFINED, `${r.name}: a predefined recognizer this test does not know`)
    }
  })
})

// ---------------------------------------------------------------------------
// The fictitious set.

const { casos } = JSON.parse(readFileSync(CASES, 'utf8'))
const umbral = config.default_score_threshold

// Obviously fake, per CLAUDE.md: the repository is public. A number is fake
// when, past its first three digits (and a leading 57 country code), it is one
// digit repeated. Emails are at example.com, .org or .net
// (RFC 2606; Presidio drops a domain whose TLD is not real, so .invalid would
// measure nothing); names say Demo,
// Ejemplo or Prueba.
function obviouslyFake(entity, value) {
  if (entity === 'EMAIL_ADDRESS') return /@(?:[a-z0-9-]+\.)*example\.(com|org|net)$/i.test(value)
  if (entity === 'PERSON') return /\b(Demo|Ejemplo|Prueba)\b/.test(value)
  let digits = value.replace(/\D/g, '')
  if (digits.length > 10 && digits.startsWith('57')) digits = digits.slice(2)
  const tail = digits.length > 3 ? digits.slice(3) : digits
  return tail.length > 0 && /^(\d)\1*$/.test(tail)
}

// What Presidio would do with one custom recognizer's patterns, approximated:
// each match scores its pattern's score, raised by the context enhancer's
// default (+0.35, floor 0.4) when a context word sits in the five words before
// it, and is redacted at or above the threshold.
function hits(text) {
  const out = []
  for (const r of recognizers.filter((x) => x.type === 'custom')) {
    const ctx = contextOf(r).map((w) => w.toLowerCase())
    for (const p of r.patterns) {
      for (const m of text.matchAll(new RegExp(p.regex, jsFlags(registry.global_regex_flags)))) {
        const before = text.slice(0, m.index).toLowerCase().split(/[^a-z0-9áéíóúñü]+/).filter(Boolean).slice(-5)
        const boosted = before.some((w) => ctx.includes(w))
        const score = boosted ? Math.max(Math.min(p.score + 0.35, 1), 0.4) : p.score
        if (score >= umbral) out.push({ entity: r.supported_entity, start: m.index, end: m.index + m[0].length })
      }
    }
  }
  return out
}

const OFFLINE = new Set(recognizers.filter((x) => x.type === 'custom').map((r) => r.supported_entity))

describe('presidio/fixtures/casos.json', () => {
  test('every case is well formed and every value obviously fake', () => {
    const ids = casos.map((c) => c.id)
    assert.equal(new Set(ids).size, ids.length, 'duplicate case ids')
    for (const c of casos) {
      assert.ok(c.texto && Array.isArray(c.esperado), `${c.id}: texto and esperado`)
      for (const e of c.esperado) {
        assert.ok(c.texto.includes(e.valor), `${c.id}: «${e.valor}» is not in the text`)
        assert.ok(obviouslyFake(e.entidad, e.valor), `${c.id}: «${e.valor}» does not look obviously fake`)
      }
    }
  })

  test('every minimum entity has cases, and there are cases that must stay untouched', () => {
    const present = new Set(casos.flatMap((c) => c.esperado.map((e) => e.entidad)))
    const missing = Object.entries(MINIMUM)
      .filter(([, entities]) => !entities.some((e) => present.has(e)))
      .map(([category]) => category)
    assert.deepEqual(missing, [], `no case for: ${missing.join(', ')}`)
    assert.ok(casos.some((c) => c.esperado.length === 0), 'no negative case')
  })

  // The measurement. Reported, never asserted: ADR 0002 makes redaction a
  // reasonable effort, and the bench is what decides what is good enough.
  test('measurement of the pattern recognizers, offline (reported, not asserted)', (t) => {
    const per = {}
    const row = (e) => (per[e] ??= { esperados: 0, redactados: 0 })
    let falsePositives = 0
    const fpCases = []
    for (const c of casos) {
      const found = hits(c.texto)
      for (const e of c.esperado.filter((x) => OFFLINE.has(x.entidad))) {
        const start = c.texto.indexOf(e.valor)
        const end = start + e.valor.length
        row(e.entidad).esperados++
        if (found.some((h) => h.start < end && h.end > start)) row(e.entidad).redactados++
      }
      const expectedSpans = c.esperado.map((e) => [c.texto.indexOf(e.valor), c.texto.indexOf(e.valor) + e.valor.length])
      const stray = found.filter((h) => !expectedSpans.some(([s, e]) => h.start < e && h.end > s))
      if (stray.length) { falsePositives += stray.length; fpCases.push(c.id) }
    }
    for (const [e, r] of Object.entries(per).sort()) {
      t.diagnostic(`${e}: ${r.redactados}/${r.esperados} redactados`)
    }
    t.diagnostic(`redacciones de más: ${falsePositives}${fpCases.length ? ` (${fpCases.join(', ')})` : ''}`)
    const manual = [...new Set(casos.flatMap((c) => c.esperado.map((e) => e.entidad)))]
      .filter((e) => !OFFLINE.has(e)).sort()
    t.diagnostic(`sin medir aquí, paso manual de presidio/README.md: ${manual.join(', ')}`)
  })
})
