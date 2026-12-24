import test, {type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {assistedCases, bootstrapRecipe, browserSource, browserSuite, committedFiles, detectVerification} from '../engine/verification/verification-detect.ts'

// Commit synthetic blobs through the index. No checkout or fixture scripts run.
function fixture(t: TestContext) {
 const parent = realpathSync(tmpdir())
 const root = mkdtempSync(path.join(parent, 'orbit-verification-'))
 t.after(() => {
  const actual = realpathSync(root)
  assert.equal(actual, root)
  assert.equal(path.dirname(actual), parent)
  assert.match(path.basename(actual), /^orbit-verification-[a-zA-Z0-9]{6}$/)
  rmSync(actual, {recursive: true, maxRetries: 3})
 })
 const git = (args: string[], input = '') =>
  execFileSync(
   process.platform === 'win32' ? 'C:\\Program Files\\Git\\cmd\\git.exe' : '/usr/bin/git',
   ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args],
   {
    cwd: root,
    input,
    windowsHide: true,
    encoding: 'utf8',
    env: {SystemRoot: process.env.SystemRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null'}
   }
  ).trim()
 git(['init', '--quiet', '--template=', '--initial-branch=main'])
 function commit(files: Record<string, string>, links: string[] = []) {
  git(['read-tree', '--empty'])
  const index = Object.entries(files)
   .map(([name, text]) => {
    const oid = git(['hash-object', '-w', '--stdin'], text)
    return (links.includes(name) ? '120000' : '100644') + ' ' + oid + '\t' + name + '\n'
   })
   .join('')
  git(['update-index', '--index-info'], index)
  git(['commit', '--allow-empty', '--quiet', '-m', 'Fixture'])
  return git(['rev-parse', 'HEAD'])
 }
 return {root, commit, ids: async () => (await detectVerification(root)).map(r => r.id)}
}
test('coordinator Node checks distinguish a file header from executable test code', async t => {
 const {root, commit} = fixture(t)
 const body = "const test=require('node:test')\nconst assert=require('node:assert/strict')\ntest('add',()=>assert.equal(1+1,2))\n"
 const accepts = (text: string) => {
  commit({'orbit.verify.test.cjs': text})
  return assistedCases(root, 'coordinator-node')
 }
 const header = '\uFEFF /* Offline checks.\n No browser or subprocess. */\n// No playwright.\r\n'
 assert.equal(await accepts(header + body), true)
 assert.equal(await accepts('/*\n' + body + '*/'), false)
 assert.equal(await accepts('/*\n' + body), false)
 assert.equal(await accepts(header + "require('node:child_process')\n" + body), false)
 assert.equal(await accepts("// description\u2028require('playwright')\n" + body), false)
 assert.equal(await accepts("/* intro */require('node:child_process') /* end */\n" + body), false)
})

const manifest = (scripts: Record<string, string>) => JSON.stringify({scripts})
const nodeCase = "import test from 'node:test'\ntest('adds',()=>{ if (1+1!==2) throw Error() })"
const jsCase = "it('adds',()=>expect(1+1).toBe(2))"

test('only committed regular blobs at HEAD or an explicit commit count', async t => {
 const {root, commit, ids} = fixture(t)
 assert.deepEqual(await ids(), [])
 const first = commit({'one.test.cjs': nodeCase})
 writeFileSync(path.join(root, 'one.test.cjs'), '')
 writeFileSync(path.join(root, 'package.json'), manifest({test: 'jest'}))
 assert.deepEqual(await ids(), ['node-test'])
 commit({'package.json': 'other.json', 'one.test.cjs': 'source.js', 'source.js': nodeCase}, ['one.test.cjs', 'package.json'])
 assert.deepEqual(await ids(), [])
 assert.equal((await detectVerification(root, first))[0].id, 'node-test')
 for (const rev of ['HEAD~1', '--help', 'main', first + ':package.json', 'HEAD^{tree}']) assert.deepEqual(await detectVerification(root, rev), [])
})

test('dedicated verification outranks other scripts and uses the offline setup', async t => {
 const {root, commit, ids} = fixture(t)
 const scripts = {
  'verify:orbit': 'tsc --noEmit && vite build && node --test tests/*.ts',
  verify: 'npm run check && npm test',
  check: 'tsc --noEmit',
  test: 'node --test tests/*.ts'
 }
 commit({'package.json': manifest(scripts), 'package-lock.json': '{}', 'tests/math.test.ts': nodeCase})
 assert.deepEqual(await ids(), ['npm-verify-orbit', 'npm-verify', 'npm-check-test', 'npm-test', 'node-test'])
 const [best] = await detectVerification(root)
 assert.equal(best.check, 'npm.cmd run verify:orbit')
 assert.equal(best.setup, 'npm.cmd ci --offline --ignore-scripts --no-audit --no-fund --logs-max=0')
 commit({'package.json': manifest(scripts), 'tests/math.test.ts': nodeCase, 'tests/browser.mjs': '// browser harness'})
 assert.deepEqual(await ids(), ['npm-verify-orbit'])
})

test('no implicit bootstrapping, empty suites, build-only verification or interactive runners', async t => {
 const {commit, ids} = fixture(t)
 commit({'package.json': manifest({test: 'node --test'}), 'empty.test.mjs': '// add tests here'})
 assert.deepEqual(await ids(), [])
 for (const command of [
  'echo "Error: no test specified" && exit 1',
  'exit 0',
  'vitest --watch',
  'playwright test',
  'jest --passWithNoTests',
  'jest && npm run dev'
 ]) {
  commit({'package.json': manifest({test: command, verify: 'vite build', check: 'eslint .'}), 'a.spec.js': jsCase})
  assert.deepEqual(await ids(), [])
 }
 commit({'package.json': manifest({test: 'vitest run'}), 'a.spec.js': jsCase})
 assert.deepEqual(await ids(), ['npm-test'])
 assert.equal(bootstrapRecipe('bootstrap-node')?.check, 'node --test')
 assert.equal(bootstrapRecipe('bootstrap-python')?.check, 'python -B -m unittest discover')
 assert.equal(bootstrapRecipe('npm-test'), undefined)
})

test('verification cannot inherit hidden lifecycle hooks or arbitrary chained commands', async t => {
 const {commit, ids} = fixture(t)
 const scripts = {test: 'jest', pretest: 'node bootstrap.js', verify: 'npm test', 'verify:orbit': 'jest', 'postverify:orbit': 'node extra.js'}
 commit({'package.json': manifest(scripts), 'math.spec.js': jsCase})
 assert.deepEqual(await ids(), [])
 commit({'package.json': manifest({test: 'jest', verify: 'npm test && node extra.js', 'verify:orbit': 'node extra.js && jest'}), 'math.spec.js': jsCase})
 assert.deepEqual(await ids(), ['npm-test'])
 commit({'package.json': manifest({test: 'node --test missing/*.js'}), 'one.test.js': nodeCase})
 assert.deepEqual(await ids(), ['node-test'])
})

test('Python, Go and Cargo require test cases and use fixed commands', async t => {
 const {commit, root, ids} = fixture(t)
 commit({'go.mod': 'module example', 'Cargo.toml': '[package]', 'tests/test_a.py': 'def test_todo(): pass'})
 assert.deepEqual(await ids(), [])
 commit({
  'go.mod': 'module example',
  'a_test.go': 'package a\nfunc TestAdd(t *testing.T) { t.Log(2) }',
  'Cargo.toml': '[package]',
  'src/lib.rs': '#[test]\nfn sum() { assert_eq!(2, 1+1); }',
  'tests/test_a.py': 'import unittest\nclass Cases(unittest.TestCase):\n def test_add(self): self.assertEqual(1+1, 2)',
  'test_b.py': 'def test_sum():\n assert 1+1==2'
 })
 const recipes = await detectVerification(root)
 assert.deepEqual(
  recipes.map(r => r.id),
  ['python-unittest', 'python-pytest', 'go-test', 'cargo-test']
 )
 assert.equal(recipes[0].check, 'python -B -m unittest discover -s tests')
 assert.equal(recipes[1].check, 'python -B -m pytest -p no:cacheprovider')
 assert.match(recipes[2].check, /GOPROXY=off.*go test/)
 assert.equal(recipes[3].check, 'cargo test --offline')
 assert.ok(recipes.every(r => !r.setup))
})

test('committed files are read by name from HEAD, never from the checkout or through a link', async t => {
 const {root, commit} = fixture(t)
 const manifestOnly = (name: string) => name === 'package.json'
 assert.deepEqual(await committedFiles(root, manifestOnly), [])
 commit({'package.json': manifest({lint: 'a'}), 'src/package.json': '{}', 'README.md': 'x'})
 writeFileSync(path.join(root, 'package.json'), manifest({lint: 'b'}))
 assert.deepEqual(await committedFiles(root, manifestOnly), [{name: 'package.json', text: '{"scripts":{"lint":"a"}}'}])
 commit({'package.json': '../outside.json'}, ['package.json'])
 assert.deepEqual(await committedFiles(root, manifestOnly), [])
 assert.deepEqual(await committedFiles(path.join(root, 'missing'), manifestOnly), [])
})

const packageFile = (fields: object) => ({name: 'package.json', text: JSON.stringify(fields)})
const config = {name: 'playwright.config.ts', text: 'export default {}'}
test('a Playwright project is found', () => {
 const found = {id: 'playwright-test', label: 'Playwright tests', command: 'npx.cmd playwright test --reporter=line'}
 const uses = packageFile({scripts: {'test:e2e': 'playwright test'}, devDependencies: {'@playwright/test': '^1.66.1'}})
 for (const name of ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cts'])
  assert.deepEqual(browserSuite([uses, {...config, name}]), found, name)
 // Without its configuration, or with one of another folder or tool, the script is what the project itself runs.
 for (const files of [[uses], [uses, {...config, name: 'e2e/playwright.config.ts'}], [uses, {...config, name: 'playwright.config.json'}]])
  assert.equal(browserSuite(files)?.id, 'npm-script')
})

test('script fallback follows the listed order', () => {
 const names = ['test:e2e', 'test:browser', 'test:ui', 'e2e', 'smoke']
 for (const [index, name] of names.entries()) {
  const scripts = Object.fromEntries(
   names
    .slice(index)
    .map(script => [script, 'node ' + script.replace(':', '-') + '.mjs'])
    .toReversed()
  )
  assert.deepEqual(browserSuite([packageFile({scripts})]), {id: 'npm-script', label: 'Script ' + name, command: 'npm.cmd run ' + name})
 }
 // A configuration file alone does not install the runner.
 assert.equal(browserSuite([packageFile({scripts: {smoke: 'node smoke.mjs'}}), config])?.command, 'npm.cmd run smoke')
})

test('no suite gives null', () => {
 for (const files of [
  [],
  [config],
  [packageFile({})],
  [packageFile({scripts: {test: 'node --test', 'test:e2e': ' ', smoke: 4, dev: 'vite'}})],
  [packageFile({scripts: 'test:e2e', devDependencies: ['@playwright/test']}), config],
  [{name: 'package.json', text: '{'}],
  [{name: 'package.json', text: 'null'}],
  [{name: 'app/package.json', text: JSON.stringify({scripts: {e2e: 'node e2e.mjs'}})}]
 ])
  assert.equal(browserSuite(files), null, JSON.stringify(files))
})

test('the main recipe still offers no check for an interactive suite', async t => {
 const {root, commit, ids} = fixture(t)
 const scripts = {test: 'playwright test', 'test:e2e': 'playwright test'}
 commit({
  'package.json': JSON.stringify({scripts, devDependencies: {'@playwright/test': '^1.66.1'}}),
  'playwright.config.ts': 'export default {}',
  'tests/page.spec.ts': "import {test} from '@playwright/test'\ntest('opens', async () => {})\n"
 })
 assert.deepEqual(await ids(), [])
 assert.equal(browserSuite(await committedFiles(root, browserSource))?.id, 'playwright-test')
})
