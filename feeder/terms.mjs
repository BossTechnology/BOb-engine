// Slice 4b · what the feeder does to a term before it writes one
// (docs/slice-4b-topics.md §4.3, P7 a, P11 a). Nothing calls this yet:
// proj_terms and what the drone returns as a term wait for D55. The rules are
// here so that the writer, when it comes, does not invent them.
//
// The minimum (P11 a, Henry 29 Nov) is per organization and lives in one
// place: bob.topic_config.term_min_count, whose default is 5 (Henry, 29 Nov).
// There is no default here: the caller passes the organization's value, and
// NULL (no row, or NULL declared) writes no term at all. How the feeder reads
// that value is the drone's frontier (§12) and is not built.

// The CHECK on proj_terms (§4.3): 1 to 64 characters, folded.
export const TERM_MAX_LENGTH = 64

// The fold of bob.topic_label_norm, character for character (P7 a): the
// accented letters, upper and lower case, to their base letter, then lower
// case, then runs of ASCII whitespace to one space, trimmed. ñ and Ñ are a
// letter of their own and only change case. A letter outside this map keeps
// its accent; the database lowers it by its locale and JavaScript by Unicode,
// so the shared list below keeps to ASCII and the mapped letters.
const FROM = 'áàâäãåéèêëíìîïóòôöõúùûüçýÿÁÀÂÄÃÅÉÈÊËÍÌÎÏÓÒÔÖÕÚÙÛÜÇÝÑ'
const TO = 'aaaaaaeeeeiiiiooooouuuucyyaaaaaaeeeeiiiiooooouuuucyñ'
const MAP = new Map([...FROM].map((c, i) => [c, [...TO][i]]))

export function foldLabel(s) {
  const mapped = [...String(s)].map((c) => MAP.get(c) ?? c).join('')
  return mapped.toLowerCase().replace(/[ \t\n\r\v\f]+/g, ' ').trim()
}

// The list both folds are compared on (§12): tests/slice4b-terms.test.mjs
// against this function, tests/slice4b-topics.test.mjs against the database.
export const FOLD_CASES = Object.freeze([
  ['Facturación', 'facturacion'],
  ['FACTURACIÓN', 'facturacion'],
  ['facturacion', 'facturacion'],
  ['  Envíos   a  domicilio ', 'envios a domicilio'],
  ['Cambio\tde\naño', 'cambio de año'],
  ['AÑO', 'año'],
  ['Pingüino', 'pinguino'],
  ['ÁÉÍÓÚ áéíóú', 'aeiou aeiou'],
  ['Façade', 'facade'],
  ['ÀÂÄÃÅ àâäãå', 'aaaaa aaaaa'],
  ['ÈÊËÌÎÏÒÔÖÕÙÛÜ', 'eeeiiioooouuu'],
  ['Ýÿ', 'yy'],
  ['Plan 2026', 'plan 2026'],
  ['', ''],
])

function checkMinCount(min) {
  if (min === null || min === undefined) return null
  if (typeof min !== 'number' || !Number.isInteger(min) || min < 1) {
    throw new Error(`term_min_count must be a whole number of at least 1, or NULL: got ${typeof min}`)
  }
  return min
}

// terms: [{ term, count }] for one bucket of one channel and actor_type, as the
// drone returns them after redaction (P9 a). minCount: the organization's
// term_min_count, or null when it is not declared.
//
// Returns the rows to write, folded and summed, and how many distinct folded
// terms were left out by each reason. The reasons are counted apart from the
// pair of contract §8.6 and are not added to it (F-64).
export function termsToWrite(terms, minCount) {
  const min = checkMinCount(minCount)
  const discarded = { term_empty: 0, term_too_long: 0, below_min_count: 0, min_count_not_declared: 0 }
  const summed = new Map()
  for (const { term, count } of terms) {
    const folded = foldLabel(term)
    summed.set(folded, (summed.get(folded) ?? 0) + count)
  }
  const write = []
  for (const [term, eventCount] of summed) {
    const length = [...term].length
    if (length === 0) discarded.term_empty++
    else if (length > TERM_MAX_LENGTH) discarded.term_too_long++
    else if (min === null) discarded.min_count_not_declared++
    else if (eventCount < min) discarded.below_min_count++
    else write.push({ term, event_count: eventCount })
  }
  return { write, discarded }
}
