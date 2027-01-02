// Every test file must be invoked by a CI job.
//
// `tests/simulator-bridge.test.mjs` shipped as a permanent guard "so the next
// rename fails here rather than at runtime in a file nobody opened" — and no CI
// job ran it. It was visible rather than blocking, which is exactly the
// distinction ID-12 draws for tenancy.
//
// The cause is the same one behind the naming test's two failures: the workflow
// ENUMERATES test files by name, so anything new is orphaned by default. The
// tenancy tests discover their tables from information_schema and are immune.
// This does the same for the workflow — a new test file is covered or the build
// fails, without anyone remembering to extend a list.
//
// It asserts itself, which is the point: if this file is ever dropped from CI,
// nothing else notices.

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import { REPO_ROOT } from './helpers/db.mjs'

const WORKFLOW = join(REPO_ROOT, '.github/workflows/ci.yml')

// Test files that deliberately do not run in CI. Empty, and it should stay
// that way — an entry here is a guard someone has switched off.
const NOT_IN_CI = new Set([])

// Every test file under tests/, at any depth. Slice 2's property tests are the
// kind of thing that lands in a subdirectory, and a top-level read would never
// see them to report them orphaned.
function testFiles() {
  return readdirSync(join(REPO_ROOT, 'tests'), { recursive: true })
    .filter((f) => f.endsWith('.test.mjs') && !f.split(sep).includes('node_modules'))
    .map((f) => `tests/${f.split(sep).join('/')}`)
    .sort()
}

// What the workflow actually runs, following `npm run <script>` into
// package.json so a script rename cannot silently orphan a file.
function filesCoveredByCI() {
  const yml = readFileSync(WORKFLOW, 'utf8')
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'))
  const scripts = pkg.scripts || {}

  const commands = []

  // Direct invocations in the workflow.
  for (const m of yml.matchAll(/run:\s*(.+)/g)) commands.push(m[1])

  // Resolve npm scripts named by the workflow, including bare `npm test`.
  for (const m of yml.matchAll(/npm (?:run )?([a-z0-9:_-]+)/g)) {
    const name = m[1] === 'test' ? 'test' : m[1]
    if (scripts[name]) commands.push(scripts[name])
  }

  const joined = commands.join('\n')

  // A recursive glob covers the whole tree; a one-level glob covers only the
  // top level, and a file in a subdirectory stays orphaned under it. The glob
  // has to reach node quoted: an unquoted ** is expanded by sh, which has no
  // globstar, as a single level and never reaches the top.
  const covered = new Set()
  if (/['"]tests\/\*\*\/\*\.test\.mjs['"]/.test(joined)) {
    for (const f of testFiles()) covered.add(f)
  }
  if (/tests\/\*\.test\.mjs/.test(joined)) {
    for (const f of testFiles()) if (!f.slice('tests/'.length).includes('/')) covered.add(f)
  }

  for (const m of joined.matchAll(/tests\/[a-z0-9._/-]+\.test\.mjs/g)) covered.add(m[0])
  return covered
}

// The names listed in the header comment as required status checks: the lines
// that follow it, to the end of that block. Indentation is not part of the
// match, so reformatting the comment cannot quietly empty the list.
function requiredChecksNamed(yml) {
  const header = yml.split(/^jobs:/m)[0].split('\n')
  const start = header.findIndex((l) => /required status check/i.test(l))
  if (start === -1) return []

  const names = []
  for (const line of header.slice(start + 1)) {
    if (!line.startsWith('#')) break
    const text = line.replace(/^#/, '').trim()
    if (text) names.push(text)
    else if (names.length) break
  }
  return names.sort()
}

// Every job's name, discovered from the workflow rather than listed here. Job
// keys sit at two spaces and their fields at four; step names are deeper.
function jobNames(yml) {
  const body = yml.split(/^jobs:/m)[1] ?? ''
  return [...body.matchAll(/^ {4}name:\s*(.+?)\s*$/gm)]
    .map((m) => m[1].replace(/^(['"])(.*)\1$/, '$2'))
    .sort()
}

describe('the build runs every guard it contains', () => {
  test('no test file is orphaned from CI', () => {
    const covered = filesCoveredByCI()
    const orphaned = testFiles()
      .filter((f) => !covered.has(f) && !NOT_IN_CI.has(f))

    assert.deepEqual(
      orphaned, [],
      'these test files run in no CI job, so they are visible rather than ' +
      'blocking:\n  ' + orphaned.join('\n  ') +
      '\n\nAdd them to .github/workflows/ci.yml, or to NOT_IN_CI with a reason.',
    )
  })

  test('the workflow names no test file that does not exist', () => {
    const present = new Set(testFiles())
    const stale = [...filesCoveredByCI()].filter((f) => !present.has(f))
    assert.deepEqual(
      stale, [],
      'CI invokes test files that are not there — a job that silently runs ' +
      `nothing:\n  ${stale.join('\n  ')}`,
    )
  })

  // ID-12's other half. The workflow can make a check visible; only branch
  // protection makes it blocking, and a workflow cannot set that for itself.
  test('the required checks are named where a human can find them', () => {
    const yml = readFileSync(WORKFLOW, 'utf8')
    assert.match(yml, /required status check/i,
      'ci.yml does not say which jobs must be required in branch protection, ' +
      'so the one step a workflow cannot perform for itself is undocumented')
  })

  // That list is only useful while it matches the jobs. Rename a job and branch
  // protection keeps waiting for the old name: the check never reports under
  // it, and every pull request blocks on something that will never arrive.
  test('the required-checks list names exactly the jobs that exist', () => {
    const yml = readFileSync(WORKFLOW, 'utf8')
    const named = requiredChecksNamed(yml)
    const jobs = jobNames(yml)

    assert.ok(named.length > 0 && jobs.length > 0,
      'the discovery is broken, not the workflow: ' +
      `${named.length} names listed, ${jobs.length} jobs found`)

    assert.deepEqual(named, jobs,
      'the required-checks comment and the jobs disagree. Branch protection is ' +
      'configured from that list, so a name on one side only is a check that ' +
      `never reports:\n  listed: ${named.join(', ')}\n  jobs:   ${jobs.join(', ')}`)
  })

  // F-16. With `version: latest`, setup-cli asks the GitHub API for the latest
  // release, unauthenticated, and a required check went red on the rate limit.
  // A concrete version makes no lookup. Every install is discovered, so a job
  // added with `latest`, or with a version of its own, fails here.
  test('every Supabase CLI install uses the one pinned version', () => {
    const yml = readFileSync(WORKFLOW, 'utf8')
    const header = yml.split(/^jobs:/m)[0]
    const pinned = header.match(/^ {2}SUPABASE_CLI_VERSION:\s*['"]?(.*?)['"]?\s*$/m)
    assert.match(pinned?.[1] ?? '', /^\d+\.\d+\.\d+$/,
      'SUPABASE_CLI_VERSION in the workflow env is missing or not a concrete ' +
      `version (found: ${pinned?.[1] ?? 'nothing'}). "latest" brings the ` +
      'unauthenticated release lookup back.')

    // Each setup-cli step with the lines indented under it.
    const installs = [...yml.matchAll(/uses:\s*supabase\/setup-cli@.*((?:\n {8,}.*)*)/g)]
    assert.ok(installs.length > 0,
      'the discovery is broken, not the workflow: no setup-cli step found')

    const versions = installs.map((m) => m[1].match(/version:\s*(.+?)\s*$/m)?.[1] ?? '(omitted)')
    const stray = versions.filter((v) => v !== '${{ env.SUPABASE_CLI_VERSION }}')
    assert.deepEqual(stray, [],
      'a setup-cli step does not read SUPABASE_CLI_VERSION. Omitted, it falls ' +
      'back to the lockfile and then to "latest":\n  ' + stray.join('\n  '))
  })
  // F-125. A job that starts the stack reserves its ports first: an outgoing
  // connection of the runner can hold one otherwise, and `supabase start` dies.
  test('every job that starts the stack reserves its ports before, and leaves mailpit out', () => {
    const jobs = readFileSync(WORKFLOW, 'utf8').split(/^jobs:/m)[1].split(/^ {2}(?=[\w-]+:\s*$)/m).slice(1)
    const starts = jobs.filter((j) => /^[^#\n]*\bsupabase start\b/m.test(j))
    assert.ok(starts.length > 0, 'the discovery is broken, not the workflow: no job starts the stack')
    for (const j of starts) {
      const name = j.split(':')[0]
      const reserve = j.search(/^ {8}run: sudo sysctl -w net\.ipv4\.ip_local_reserved_ports=54320-54329$/m)
      assert.ok(reserve >= 0 && reserve < j.search(/^[^#\n]*\bsupabase start\b/m), `${name} starts the stack without reserving its ports`)
      for (const [line] of j.matchAll(/^[^#\n]*\bsupabase start\b.*$/gm)) assert.match(line, /-x mailpit\b/, `${name}: ${line.trim()}`)
    }
  })
})
