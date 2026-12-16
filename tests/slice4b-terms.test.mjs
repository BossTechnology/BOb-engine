// Slice 4b · the feeder's side of the term minimum (P11 a) and of the fold (P7 a),
// against docs/slice-4b-topics.md §4.3 and §12. No database: these are the
// rules the feeder applies before it writes a term, so that the CHECK on
// proj_terms is a net it never touches (G20). proj_terms itself waits for D55,
// and nothing calls termsToWrite yet.
//
// P11 a, Henry 29 Nov: the minimum is per organization, in
// bob.topic_config.term_min_count, default 5 there and nowhere else.
// Undeclared, no term is written: NULL is neither zero nor infinity (A-04).
// The value the database holds is exercised in tests/slice4b-topics.test.mjs.
//
// The comparison of foldLabel with bob.topic_label_norm runs against the
// database, in tests/slice4b-topics.test.mjs.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { foldLabel, termsToWrite, TERM_MAX_LENGTH, FOLD_CASES } from '../feeder/terms.mjs'

describe('P7 · the fold: case, accents and spaces, nothing else', () => {
  test('«Facturación», «facturacion» and «FACTURACIÓN» fold to one key', () => {
    assert.equal(foldLabel('Facturación'), 'facturacion')
    assert.equal(foldLabel('facturacion'), 'facturacion')
    assert.equal(foldLabel('FACTURACIÓN'), 'facturacion')
  })

  test('spaces collapse and trim; ñ stays a letter of its own', () => {
    assert.equal(foldLabel('  Cambio \t de   año\n'), 'cambio de año')
    assert.equal(foldLabel('AÑO'), 'año')
    assert.notEqual(foldLabel('año'), foldLabel('ano'))
  })

  test('every shared case folds as the list says', () => {
    assert.ok(FOLD_CASES.length >= 10, 'the shared list is too short to compare anything')
    for (const [input, folded] of FOLD_CASES) assert.equal(foldLabel(input), folded, JSON.stringify(input))
  })

  test('a fold is idempotent', () => {
    for (const [input] of FOLD_CASES) assert.equal(foldLabel(foldLabel(input)), foldLabel(input))
  })
})

describe('P11 · the term minimum, applied before writing', () => {
  const terms = [
    { term: 'Hola', count: 2 },
    { term: 'hola', count: 1 },
    { term: 'Envío', count: 1 },
    { term: 'x'.repeat(TERM_MAX_LENGTH + 1), count: 9 },
  ]

  test('undeclared (NULL or absent): nothing is written, and the terms are counted as discarded', () => {
    for (const min of [null, undefined]) {
      const r = termsToWrite(terms, min)
      assert.deepEqual(r.write, [])
      assert.equal(r.discarded.min_count_not_declared, 2, 'two folded terms of a writable length')
      assert.equal(r.discarded.term_too_long, 1)
      assert.equal(r.discarded.below_min_count, 0)
    }
  })

  test('declared: what folds to one term is summed first, then held to the minimum', () => {
    const r = termsToWrite(terms, 3)
    assert.deepEqual(r.write, [{ term: 'hola', event_count: 3 }])
    assert.equal(r.discarded.below_min_count, 1)
    assert.equal(r.discarded.term_too_long, 1)
    assert.equal(r.discarded.min_count_not_declared, 0)
  })

  test('a minimum of 1 writes every term of a writable length, folded', () => {
    const r = termsToWrite(terms, 1)
    assert.deepEqual(r.write.map((w) => w.term).sort(), ['envio', 'hola'])
  })

  test('a term over the length, or empty after the fold, never reaches the CHECK', () => {
    const r = termsToWrite([{ term: '   ', count: 5 }, { term: 'é'.repeat(TERM_MAX_LENGTH), count: 5 }], 1)
    assert.deepEqual(r.write, [{ term: 'e'.repeat(TERM_MAX_LENGTH), event_count: 5 }])
    assert.equal(r.discarded.term_empty, 1)
    for (const w of r.write) {
      assert.equal(w.term, foldLabel(w.term))
      assert.ok([...w.term].length >= 1 && [...w.term].length <= TERM_MAX_LENGTH)
    }
  })

  test('a minimum that is not a whole number of at least 1 is a configuration error, not a default', () => {
    for (const bad of [0, -1, 1.5, '3', Number.NaN, true]) {
      assert.throws(() => termsToWrite(terms, bad), /term_min_count/, String(bad))
    }
  })

  test('the module carries no minimum of its own', async () => {
    const mod = await import('../feeder/terms.mjs')
    const numbers = Object.entries(mod).filter(([k, v]) => typeof v === 'number' && k !== 'TERM_MAX_LENGTH')
    assert.deepEqual(numbers, [], 'a numeric export is a default minimum by another name')
  })
})
