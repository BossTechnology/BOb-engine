#!/usr/bin/env node
// ADR 0007 · every pull request that changes something brings one new
// changes/<name>.md of one line, and CI fails when it does not.
//
// Run by the "Contracts, schema and naming" job of .github/workflows/ci.yml:
//
//   GITHUB_EVENT_NAME   pull_request is checked; any other event says it was
//                       not checked and passes (a push to main has no PR to
//                       compare against, and what reaches main came through one).
//   BASE_SHA, HEAD_SHA  the PR's base and head. The diff is from their merge
//                       base to the head, so the base moving on is not the PR's.
//
// A pull_request without either sha, with one git cannot resolve, or with no
// event name at all, is red: a guard that cannot look must not pass.
// Dependabot has no exemption; the ADR names none.
//
// Tests: tests/changes-fragment.test.mjs. Rules and sabotages:
// Documentation/contract-amendments.md, «ADR 0007 · the fragment guard».

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// A fragment is a file directly under changes/, with a name, ending in .md.
const FRAGMENT = /^changes\/[^/]+\.md$/
const isFragment = (path) => FRAGMENT.test(path) && path !== 'changes/.md'

// The rule, on a list of { status, path } (git's A, M, D…) and a reader of the
// head's version of a file. Returns { ok, reason, fragment? }.
export function evaluate({ changes, read }) {
  if (changes.length === 0) {
    return { ok: true, reason: 'the diff is empty: nothing changes, no fragment needed' }
  }

  const added = changes.filter((c) => c.status === 'A' && isFragment(c.path)).map((c) => c.path)

  if (added.length === 0) {
    return {
      ok: false,
      reason: 'this PR changes something and adds no new changes/*.md. Add one ' +
        'changes/<branch>.md with a single line saying what changes (ADR 0007). ' +
        'Editing an existing fragment does not count.',
    }
  }
  if (added.length > 1) {
    return {
      ok: false,
      reason: `this PR adds ${added.length} new fragments, and it brings exactly one ` +
        `(ADR 0007): ${added.join(', ')}`,
    }
  }

  const [fragment] = added
  const text = read(fragment).replace(/\r\n/g, '\n').replace(/\n$/, '')
  if (text.trim() === '') {
    return { ok: false, reason: `${fragment} is empty: it holds the one line that says what changes` }
  }
  if (text.includes('\n')) {
    return {
      ok: false,
      reason: `${fragment} has more than one line (blank lines count): a fragment is one line`,
    }
  }
  return { ok: true, reason: `${fragment} is this PR's fragment`, fragment }
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

// --no-renames: a fragment renamed from another file is reported as what it
// is in the head, added. -z: paths come whole, spaces and accents included.
export function changesBetween(base, head) {
  const fields = git(['diff', '--no-renames', '--name-status', '-z', `${base}...${head}`]).split('\0')
  const changes = []
  for (let i = 0; i + 1 < fields.length; i += 2) {
    changes.push({ status: fields[i][0], path: fields[i + 1] })
  }
  return changes
}

function main(env) {
  const event = env.GITHUB_EVENT_NAME
  if (!event) {
    console.log('::error::GITHUB_EVENT_NAME is not set, so there is no telling what to check')
    return 1
  }
  if (event !== 'pull_request') {
    console.log(`fragment not checked on ${event}: there is no pull request to compare (ADR 0007 checks it on the PR)`)
    return 0
  }

  const { BASE_SHA: base, HEAD_SHA: head } = env
  if (!base || !head) {
    console.log('::error::pull_request without BASE_SHA or HEAD_SHA: the fragment cannot be checked')
    return 1
  }

  let result
  try {
    for (const sha of [base, head]) git(['rev-parse', '--verify', '--quiet', `${sha}^{commit}`])
    result = evaluate({
      changes: changesBetween(base, head),
      read: (path) => git(['show', `${head}:${path}`]),
    })
  } catch (err) {
    console.log(`::error::git could not compare ${base} with ${head} (is the history fetched?): ${err.message.split('\n')[0]}`)
    return 1
  }

  if (!result.ok) {
    console.log(`::error::${result.reason}`)
    return 1
  }
  console.log(result.reason)
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.env)
}
