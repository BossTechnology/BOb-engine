// ADR 0007 · every pull request that changes something brings its changes/
// fragment, and CI fails when it does not.
//
// The rule, as the ADR writes it: one new `changes/<name>.md`, one line, not
// empty. Whoever releases gathers them into CHANGELOG.md. The fragments made
// the changelog stop colliding between PRs, but nothing required them, so a PR
// could ship without one and the release would not know it happened.
//
// What this guard decides, and why (Documentation/contract-amendments.md,
// «ADR 0007 · the fragment guard»):
//   - pull_request: the diff from the merge base to the PR head. Empty diff,
//     nothing to say. Otherwise exactly one added top-level changes/*.md, of one
//     non-empty line. Fragments modified or deleted (the release gathering them)
//     are not new and do not count either way.
//   - push to main, or any other event: nothing to compare, the check says so
//     and passes. What reaches main came through a PR that ran it.
//   - dependabot: no exemption. The ADR names none.
//   - a pull_request without its base or head is a red build, never a pass.
//
// Two layers: the rule itself, on lists of changes; then the script run as CI
// runs it, against a real git repository built here, so the diff, the merge
// base and the reading of the fragment from the head are under test too.

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { REPO_ROOT } from './helpers/db.mjs'
import { evaluate } from '../scripts/changes-fragment-check.mjs'

const SCRIPT = join(REPO_ROOT, 'scripts/changes-fragment-check.mjs')

// A diff entry as the script reads it from git: status letter and path.
const A = (path) => ({ status: 'A', path })
const M = (path) => ({ status: 'M', path })
const D = (path) => ({ status: 'D', path })
const reader = (files) => (path) => {
  if (!(path in files)) throw new Error(`read of a file the test did not give: ${path}`)
  return files[path]
}

describe('the rule, on a list of changes', () => {
  test('an empty diff needs no fragment', () => {
    assert.equal(evaluate({ changes: [], read: reader({}) }).ok, true)
  })

  test('a change with one new one-line fragment passes', () => {
    const r = evaluate({
      changes: [M('feeder/main.mjs'), A('changes/una-rama.md')],
      read: reader({ 'changes/una-rama.md': '- fix(feeder): algo cambia.\n' }),
    })
    assert.equal(r.ok, true, r.reason)
    assert.equal(r.fragment, 'changes/una-rama.md')
  })

  test('a PR that only adds its fragment passes', () => {
    const r = evaluate({
      changes: [A('changes/solo.md')],
      read: reader({ 'changes/solo.md': '- docs: solo esto.' }),
    })
    assert.equal(r.ok, true, r.reason)
  })

  test('a fragment with CRLF endings is still one line', () => {
    const r = evaluate({
      changes: [M('README.md'), A('changes/crlf.md')],
      read: reader({ 'changes/crlf.md': '- docs: una línea.\r\n' }),
    })
    assert.equal(r.ok, true, r.reason)
  })

  test('sabotage · a change without a fragment is red', () => {
    const r = evaluate({ changes: [M('feeder/main.mjs')], read: reader({}) })
    assert.equal(r.ok, false)
    assert.match(r.reason, /no new changes\/\*\.md/)
  })

  for (const [what, content] of [
    ['empty', ''],
    ['only blanks', '  \n\t\n'],
  ]) {
    test(`sabotage · an ${what} fragment is red`, () => {
      const r = evaluate({
        changes: [M('feeder/main.mjs'), A('changes/vacio.md')],
        read: reader({ 'changes/vacio.md': content }),
      })
      assert.equal(r.ok, false)
      assert.match(r.reason, /empty/)
    })
  }

  test('sabotage · a fragment of two lines is red', () => {
    const r = evaluate({
      changes: [M('feeder/main.mjs'), A('changes/dos.md')],
      read: reader({ 'changes/dos.md': '- fix: uno.\n- fix: dos.\n' }),
    })
    assert.equal(r.ok, false)
    assert.match(r.reason, /one line/)
  })

  test('sabotage · a fragment with a blank line after its line is red', () => {
    const r = evaluate({
      changes: [M('feeder/main.mjs'), A('changes/cola.md')],
      read: reader({ 'changes/cola.md': '- fix: uno.\n\n' }),
    })
    assert.equal(r.ok, false)
    assert.match(r.reason, /one line/)
  })

  test('sabotage · two new fragments are red', () => {
    const r = evaluate({
      changes: [M('feeder/main.mjs'), A('changes/a.md'), A('changes/b.md')],
      read: reader({ 'changes/a.md': '- a', 'changes/b.md': '- b' }),
    })
    assert.equal(r.ok, false)
    assert.match(r.reason, /2 new/)
    assert.match(r.reason, /changes\/a\.md/)
    assert.match(r.reason, /changes\/b\.md/)
  })

  test('editing an existing fragment is not bringing one', () => {
    const r = evaluate({ changes: [M('changes/vieja.md')], read: reader({}) })
    assert.equal(r.ok, false)
    assert.match(r.reason, /no new changes\/\*\.md/)
  })

  test('a fragment in a subfolder, or not .md, does not count', () => {
    for (const path of ['changes/sub/x.md', 'changes/x.txt', 'docs/changes/x.md', 'changes/.md']) {
      const r = evaluate({ changes: [M('README.md'), A(path)], read: reader({ [path]: '- x' }) })
      assert.equal(r.ok, false, `${path} was taken as a fragment`)
    }
  })

  test('the release, deleting the fragments it gathered, still brings its own', () => {
    const gathered = [D('changes/a.md'), D('changes/b.md'), M('CHANGELOG.md')]
    assert.equal(evaluate({ changes: gathered, read: reader({}) }).ok, false)
    const r = evaluate({
      changes: [...gathered, A('changes/release.md')],
      read: reader({ 'changes/release.md': '- chore: se juntan los fragmentos.' }),
    })
    assert.equal(r.ok, true, r.reason)
  })
})

// The script, run the way the CI step runs it, against a repository made here.
describe('the script, against a real repository', () => {
  let repo

  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.com',
      '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args],
    { cwd: repo, encoding: 'utf8' }).trim()
  const put = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), content)
  }
  const commit = (msg) => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', msg); return git('rev-parse', 'HEAD') }
  const branchFrom = (name, from) => git('checkout', '-q', '-B', name, from)
  const run = (env) => spawnSync(process.execPath, [SCRIPT], {
    cwd: repo,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
  })
  const pr = (base, head, extra = {}) =>
    run({ GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: base, HEAD_SHA: head, ...extra })

  let base
  before(() => {
    repo = mkdtempSync(join(tmpdir(), 'fragment-check-'))
    git('init', '-q')
    put('feeder/main.mjs', 'export {}\n')
    put('changes/vieja.md', '- fix: algo de antes.\n')
    base = commit('base')
  })
  after(() => rmSync(repo, { recursive: true, force: true }))

  test('a PR with its fragment passes', () => {
    branchFrom('bien', base)
    put('feeder/main.mjs', 'export const x = 1\n')
    put('changes/bien.md', '- fix(feeder): x vale 1.\n')
    const head = commit('bien')
    const r = pr(base, head)
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /changes\/bien\.md/)
  })

  test('sabotage · a PR without a fragment is red, with an annotation', () => {
    branchFrom('sin', base)
    put('feeder/main.mjs', 'export const y = 2\n')
    const head = commit('sin')
    const r = pr(base, head)
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stdout + r.stderr, /::error::/)
  })

  test('sabotage · a PR with an empty fragment is red', () => {
    branchFrom('vacio', base)
    put('feeder/main.mjs', 'export const z = 3\n')
    put('changes/vacio.md', '')
    const r = pr(base, commit('vacio'))
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stdout + r.stderr, /empty/)
  })

  test('sabotage · a PR with two fragments is red', () => {
    branchFrom('dos', base)
    put('feeder/main.mjs', 'export const w = 4\n')
    put('changes/uno.md', '- a\n')
    put('changes/otro.md', '- b\n')
    const r = pr(base, commit('dos'))
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stdout + r.stderr, /2 new/)
  })

  test('the fragment is read from the head commit, not the working tree', () => {
    branchFrom('arbol', base)
    put('feeder/main.mjs', 'export const v = 5\n')
    put('changes/arbol.md', '')
    const head = commit('arbol')
    put('changes/arbol.md', '- fix: arreglado solo en disco.\n')
    const r = pr(base, head)
    assert.equal(r.status, 1, r.stdout + r.stderr)
    git('checkout', '-q', '--', '.')
  })

  test('the base moving on after the fork is not the PR\'s diff', () => {
    // main gets a change of its own, with no fragment, after the PR branched;
    // the PR is judged on what it changed since the merge base.
    branchFrom('main-avanza', base)
    put('otro.mjs', 'export {}\n')
    const movedBase = commit('main avanza sin fragmento')
    branchFrom('pr-viejo', base)
    put('feeder/main.mjs', 'export const u = 6\n')
    put('changes/pr-viejo.md', '- fix: u.\n')
    const head = commit('pr viejo')
    const r = pr(movedBase, head)
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })

  test('a release on main after the fork does not hand the PR an old fragment', () => {
    // main gathers changes/vieja.md into the changelog after the PR branched.
    // Compared to main's tip, the PR's tree still holds that fragment and it
    // would read as a second new one; from the merge base it is not the PR's.
    branchFrom('main-libera', base)
    rmSync(join(repo, 'changes/vieja.md'))
    put('CHANGELOG.md', '- fix: algo de antes.\n')
    put('changes/libera.md', '- chore: se juntan los fragmentos.\n')
    const released = commit('main libera')
    branchFrom('pr-antes-de-liberar', base)
    put('feeder/main.mjs', 'export const t = 7\n')
    put('changes/pr-antes.md', '- fix: t.\n')
    const r = pr(released, commit('pr antes de liberar'))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /changes\/pr-antes\.md/)
  })

  test('a PR that changes nothing passes', () => {
    branchFrom('nada', base)
    const head = commit('nada')
    const r = pr(base, head)
    assert.equal(r.status, 0, r.stdout + r.stderr)
  })

  test('file names with spaces or accents are read whole', () => {
    branchFrom('nombres', base)
    put('docs/un archivo ñ.md', 'x\n')
    put('changes/acentuación.md', '- docs: un nombre con acento.\n')
    const r = pr(base, commit('nombres'))
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /acentuación/)
  })

  test('dependabot has no exemption', () => {
    branchFrom('dependabot/npm_and_yarn/pg-9', base)
    put('package.json', '{}\n')
    const head = commit('bump')
    const r = pr(base, head, { GITHUB_ACTOR: 'dependabot[bot]' })
    assert.equal(r.status, 1, r.stdout + r.stderr)
  })

  test('a push to main has nothing to compare, and says so', () => {
    const r = run({ GITHUB_EVENT_NAME: 'push', BASE_SHA: '', HEAD_SHA: '' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    assert.match(r.stdout, /push/)
    assert.match(r.stdout, /not checked/)
  })

  test('a pull_request without its base or head is red, not a pass', () => {
    for (const env of [
      { GITHUB_EVENT_NAME: 'pull_request', HEAD_SHA: base },
      { GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: base },
      { GITHUB_EVENT_NAME: 'pull_request', BASE_SHA: base, HEAD_SHA: 'f'.repeat(40) },
    ]) {
      const r = run(env)
      assert.equal(r.status, 1, `${JSON.stringify(env)}: ${r.stdout}${r.stderr}`)
    }
  })

  test('no event name at all is red too', () => {
    const r = run({ BASE_SHA: base, HEAD_SHA: base })
    assert.equal(r.status, 1, r.stdout + r.stderr)
  })
})
