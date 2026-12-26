import {execFile} from 'node:child_process'
import path from 'node:path'

export type Recipe = {id: string; label: string; check: string; setup: string; reason: string}
export const ci = 'npm.cmd ci --offline --ignore-scripts --no-audit --no-fund --logs-max=0'
const recipe = (id: string, label: string, check: string, reason: string, setup = ''): Recipe => ({id, label, check, reason, setup})
export function bootstrapRecipe(id: string): Recipe | undefined {
 if (id === 'bootstrap-node') return recipe(id, 'Create Node tests', 'node --test', 'Add Node tests before verification.')
 if (id === 'bootstrap-python')
  return recipe(id, 'Create Python tests', 'python -B -m unittest discover', 'Add discoverable unittest tests before verification.')
}

// Use plumbing only. Never resolve a tracked path through the filesystem, apply
// checkout filters or contact a promisor remote to fetch missing objects.
function git(root: string, args: string[], input = '') {
 const windows = process.platform === 'win32'
 const exe = windows ? 'C:\\Program Files\\Git\\cmd\\git.exe' : '/usr/bin/git'
 const env: NodeJS.ProcessEnv = {
  GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(root)),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'none',
  GIT_NO_LAZY_FETCH: '1',
  GIT_NO_REPLACE_OBJECTS: '1'
 }
 if (windows) env.SystemRoot = process.env.SystemRoot
 return new Promise<Buffer>((resolve, reject) => {
  const child = execFile(
   exe,
   ['--no-pager', '-c', 'core.fsmonitor=false', ...args],
   {
    cwd: root,
    env,
    encoding: 'buffer',
    windowsHide: true,
    timeout: 10000,
    maxBuffer: 8 * 1024 * 1024
   },
   (error, stdout) => (error ? reject(error) : resolve(stdout))
  )
  // Git may exit before it reads its input. Its exit code decides the result.
  child.stdin?.on('error', () => {})
  child.stdin?.end(input)
 })
}

const jsTest = /(?:^|\/)(?:__tests__\/.+|tests?\/.+|test(?:[-_.].*)?|[^/]+[._-](?:test|spec))\.[cm]?[jt]sx?$/
const pythonTest = /^(?:tests?\/)?(?:test[^/]*|[^/]+_test)\.py$/
const rustTest = /^(?:src|tests)\/.+\.rs$/
const testSource = (name: string) => name === 'package.json' || jsTest.test(name) || pythonTest.test(name) || rustTest.test(name) || name.endsWith('_test.go')
async function snapshot(root: string, revision: string, wanted = testSource) {
 const commit = (await git(root, ['rev-parse', '--verify', '--end-of-options', revision + '^{commit}'])).toString().trim()
 if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit) || (revision !== 'HEAD' && !commit.startsWith(revision.toLowerCase()))) throw Error()
 const tree = await git(root, ['ls-tree', '-rlz', commit])
 const files = new Set<string>(),
  objects = new Map<string, string>()
 let budget = 6 * 1024 * 1024
 for (const entry of tree.toString().split('\0')) {
  const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t(.+)$/.exec(entry)
  if (!match) continue
  const [, oid, size, name] = match
  if (/(?:^|\/)(?:node_modules|\.venv|vendor|target|dist|build|coverage|__pycache__)\//.test(name)) continue
  files.add(name)
  if (!wanted(name)) continue
  if (objects.size >= 512) throw Error()
  budget -= Number(size)
  if (budget < 0) throw Error()
  objects.set(name, oid)
 }
 const sources = new Map<string, string>()
 if (objects.size) {
  const data = await git(root, ['cat-file', '--batch'], [...objects.values()].join('\n') + '\n')
  let offset = 0
  for (const [name, oid] of objects) {
   const end = data.indexOf(10, offset)
   const header = data.toString('ascii', offset, end).split(' ')
   const size = Number(header[2])
   if (end < 0 || header[0] !== oid || header[1] !== 'blob' || !Number.isSafeInteger(size) || end + size + 1 >= data.length) throw Error()
   sources.set(name, data.toString('utf8', end + 1, end + size + 1))
   offset = end + size + 2
  }
 }
 return {files, sources}
}

// The committed text files a caller asks for by name. Only This PC reads them, to suggest settings. Without a commit or with
// more than the budget there is nothing to suggest.
export async function committedFiles(root: string, wanted: (name: string) => boolean): Promise<{name: string; text: string}[]> {
 try {
  const {sources} = await snapshot(root, 'HEAD', wanted)
  return Array.from(sources, ([name, text]) => ({name, text}))
 } catch {
  return []
 }
}

// Only structural facts leave the detector. No paths, source, manifest text or
// project instructions enter the coordinator's selection prompt.
export async function projectFacts(root: string, wanted = testSource) {
 const {files, sources} = await snapshot(root, 'HEAD', wanted)
 const names = [...files]
 const count = (pattern: RegExp) => names.filter(file => pattern.test(file)).length
 const pkg = JSON.parse(sources.get('package.json') || '{}')
 const signals = {
  javascript: count(/\.[cm]?jsx?$/i),
  typescript: count(/\.[cm]?tsx?$/i),
  python: count(/\.py$/i),
  web: count(/\.(?:html?|css|svg)$/i),
  go: count(/\.go$/i),
  rust: count(/\.rs$/i),
  data: count(/\.(?:csv|tsv|jsonl|ndjson|geojson|parquet)$/i),
  otherCode: count(/\.(?:sql|java|kt|cs|cpp|hpp|c|h|sh|ps1|swift|rb|php|lua|dart|gd|rs|vue|svelte|ipynb|toml|json|ya?ml|xml|r)$/i),
  npm: files.has('package.json'),
  pythonManifest: files.has('requirements.txt') || files.has('pyproject.toml')
 }
 const locked = files.has('package-lock.json') || files.has('npm-shrinkwrap.json')
 const dependencies = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some(k => Object.keys(pkg?.[k] || {}).length > 0)
 return {signals, locked, dependencies, files, sources}
}

export function assistedRecipe(id: string): Recipe | undefined {
 if (id === 'coordinator-node')
  return recipe(id, 'Coordinator · Node tests', 'node --test orbit.verify.test.cjs', 'Run focused checks in orbit.verify.test.cjs.')
 if (id === 'coordinator-python')
  return recipe(id, 'Coordinator · Python tests', 'python -B -m unittest test_orbit_verify', 'Run focused checks in test_orbit_verify.py.')
}
export const assistedFile = (id: string) => (id === 'coordinator-node' ? 'orbit.verify.test.cjs' : 'test_orbit_verify.py')

// A test header can describe exclusions such as "no subprocess". Consume only
// leading JS comments, where a delimiter cannot be part of a string or regex.
function nodeTestBody(source: string) {
 let code = source.trimStart()
 while (code.startsWith('//') || code.startsWith('/*')) {
  if (code.startsWith('//')) code = code.replace(/^\/\/[^\r\n\u2028\u2029]*/, '').trimStart()
  else {
   const end = code.indexOf('*/', 2)
   if (end < 0) return ''
   code = code.slice(end + 2).trimStart()
  }
 }
 return code
}

export async function assistedCases(root: string, id: string) {
 const {sources} = await snapshot(root, 'HEAD')
 const source = sources.get(assistedFile(id)) || ''
 const code = id === 'coordinator-node' ? nodeTestBody(source) : source
 if (!code || launch.test(code) || /\b(?:playwright|puppeteer|selenium|webbrowser|pygame|child_process|subprocess)\b/.test(code)) return false
 return id === 'coordinator-node'
  ? jsCases.test(code) && code.includes('node:test') && code.includes('node:assert') && /\bassert(?:\.\w+)?\s*\(/.test(code)
  : /\bTestCase\b/.test(code) && /^\s+def test\w*\s*\(/m.test(code) && /\bself\.assert\w+\s*\(/.test(code)
}

const interactive =
 /\b(?:playwright|puppeteer|cypress|selenium|webdriver|electron|storybook|browser|headful|headed|interactive|watch|watchAll|ui|e2e|serve|preview|start|dev|open)\b|--passWithNoTests|--pass-with-no-tests/i
const launch =
 /(?:from\s*|require\s*\(\s*|import\s*\(?\s*)['"](?:@playwright\/|playwright|puppeteer|cypress|electron|selenium)|\b(?:chromium|firefox|webkit)\.launch\s*\(|\b(?:requestPointerLock|pygame\.display|webdriver\.)/
const jsCases = /^\s*(?:(?:await|export)\s+)?(?:test|it|suite|describe|Deno\.test)(?:\.(?:each|concurrent|only))?\s*\(/m
const nodeDiscovery = /(?:^|\/)(?:test\/.+|test(?:[-_.].*)?|[^/]+[._-]test)\.[cm]?[jt]s$/

function javascript(files: Set<string>, sources: Map<string, string>): Recipe[] {
 const tests = [...sources].filter(([name]) => jsTest.test(name))
 const cases = tests.filter(([, text]) => jsCases.test(text))
 if (!cases.length) return []
 const setup = files.has('package-lock.json') || files.has('npm-shrinkwrap.json') ? ci : ''
 const pkg = JSON.parse(sources.get('package.json') || '{}')
 const script = (name: string) => (typeof pkg?.scripts?.[name] === 'string' ? pkg.scripts[name].trim() : '')
 const result: Recipe[] = []
 const npm = (id: string, label: string, check: string, reason: string) => result.push(recipe(id, label, check, reason, setup))
 // Never concatenate manifest text into a proposed command. Require a test
 // runner in the script or a direct reference to a confirmed test script.
 const check = /^tsc --noEmit(?: [\w./=-]+)*$/.test(script('check')) && !script('precheck') && !script('postcheck') && !interactive.test(script('check'))
 function suite(name: string, delegate = false) {
  const command = script(name)
  if (!command || script('pre' + name) || script('post' + name) || interactive.test(command)) return false
  let confirmed = false
  for (const piece of command.split('&&')) {
   const step = piece.trim()
   if (check && /^npm(?:\.cmd)? run check$/.test(step)) continue
   if (delegate && /^npm(?:\.cmd)? (?:run )?test$/.test(step)) {
    confirmed = true
    continue
   }
   if (/^(?:tsc --noEmit|vite build)(?: [\w./=-]+)*$/.test(step)) continue
   if (!/^(?:node --test|jest|mocha|ava|tsx --test|vitest (?:run|--run))(?: [\w./*=:@-]+)*$/.test(step)) return false
   if (step.startsWith('node --test')) {
    const patterns = step
     .split(' ')
     .slice(2)
     .filter(word => !word.startsWith('-'))
    if (
     !cases.some(
      ([file, text]) =>
       text.includes('node:test') &&
       (patterns.length ? patterns.some(pattern => path.posix.matchesGlob(file, pattern.replace(/^\.\//, ''))) : nodeDiscovery.test(file))
     )
    )
     return false
   }
   confirmed = true
  }
  return confirmed
 }
 const test = suite('test')
 if (suite('verify:orbit', test)) npm('npm-verify-orbit', 'ORBIT verification', 'npm.cmd run verify:orbit', 'Dedicated ORBIT verification includes tests.')
 if (tests.some(([name, text]) => interactive.test(name) || launch.test(text))) return result
 if (suite('verify', test)) npm('npm-verify', 'Project verification', 'npm.cmd run verify', 'The verification script includes a test runner.')
 if (test && check) npm('npm-check-test', 'Type check and tests', 'npm.cmd run check && npm.cmd test', 'The project provides TypeScript checks and tests.')
 if (test) npm('npm-test', 'Project tests', 'npm.cmd test', 'The test script uses a noninteractive runner.')
 if (
  cases.some(([name, text]) => nodeDiscovery.test(name) && text.includes('node:test')) &&
  tests.every(([name, text]) => !nodeDiscovery.test(name) || !jsCases.test(text) || text.includes('node:test'))
 )
  npm('node-test', 'Node tests', 'node --test', 'Tracked tests use the built-in Node test runner.')
 return result
}

export async function detectVerification(root: string, revision = 'HEAD'): Promise<Recipe[]> {
 if (typeof revision !== 'string' || (revision !== 'HEAD' && !/^[a-f0-9]{7,64}$/i.test(revision))) return []
 try {
  const {files, sources} = await snapshot(root, revision)
  const recipes = javascript(files, sources)
  const entries = [...sources]
  const py = entries.filter(([name]) => pythonTest.test(name))
  if (!py.some(([name, text]) => interactive.test(name) || launch.test(text) || /\b(?:playwright|selenium|webbrowser|pygame)\b/.test(text))) {
   const unit = py.filter(
    ([name, code]) =>
     /(?:^|\/)test[^/]*\.py$/.test(name) && /\bTestCase\b/.test(code) && /^\s+def test\w*\s*\(/m.test(code) && /\b(?:self\.assert\w+|assert\s)/.test(code)
   )
   if (unit.length) {
    const folder = unit.every(([name]) => name.startsWith('tests/')) ? 'tests' : unit.every(([name]) => name.startsWith('test/')) ? 'test' : ''
    recipes.push(
     recipe(
      'python-unittest',
      'Python unittest',
      'python -B -m unittest discover' + (folder ? ' -s ' + folder : ''),
      'Tracked unittest cases contain assertions.'
     )
    )
   }
   if (
    py.some(
     ([name, code]) =>
      /(?:^|\/)(?:test_.*|.*_test)\.py$/.test(name) && /^(?:async )?def test\w*\s*\(/m.test(code) && /\b(?:assert\s|pytest\.(?:raises|fail))/.test(code)
    )
   )
    recipes.push(recipe('python-pytest', 'Python pytest', 'python -B -m pytest -p no:cacheprovider', 'Tracked pytest functions contain assertions.'))
  }
  if (files.has('go.mod') && entries.some(([name, text]) => name.endsWith('_test.go') && /^func Test[A-Z0-9_]\w*\s*\(\s*\w+\s+\*testing\.T\s*\)/m.test(text)))
   recipes.push(recipe('go-test', 'Go module tests', 'set "GOPROXY=off" && set "GOTOOLCHAIN=local" && go test ./...', 'A Go module contains testing.T cases.'))
  if (files.has('Cargo.toml') && entries.some(([name, text]) => rustTest.test(name) && /^\s*#\[(?:tokio::)?test\]\s*(?:async\s+)?fn\s+\w+/m.test(text)))
   recipes.push(recipe('cargo-test', 'Rust tests', 'cargo test --offline', 'The Cargo project contains Rust test functions.'))
  return recipes
 } catch {
  return []
 }
}

// Browser tests are found apart from the recipes above, which never offer an interactive suite as the main check.
// The owner decides once whether they run. The commands are fixed here, so no text of the project becomes part of one.
export type BrowserSuite = {id: 'playwright-test' | 'npm-script'; label: string; command: string}
const playwright: BrowserSuite = {id: 'playwright-test', label: 'Playwright tests', command: 'npx.cmd playwright test --reporter=line'}
const browserScripts = ['test:e2e', 'test:browser', 'test:ui', 'e2e', 'smoke']
const scriptSuite = (name: string): BrowserSuite => ({id: 'npm-script', label: 'Script ' + name, command: 'npm.cmd run ' + name})
/** Every suite Nexus can run. */
export const browserSuites: readonly BrowserSuite[] = [playwright, ...browserScripts.map(scriptSuite)]
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const playwrightConfig = /^playwright\.config\.[cm]?[jt]s$/

/** The committed files that browserSuite reads. */
export const browserSource = (name: string) => name === 'package.json' || playwrightConfig.test(name)

/** The browser tests of a project, from its package.json and the name of a Playwright configuration beside it. */
export function browserSuite(files: {name: string; text: string}[]): BrowserSuite | null {
 let pkg: unknown
 try {
  pkg = JSON.parse(files.find(file => file.name === 'package.json')?.text ?? '')
 } catch {
  return null
 }
 const entries = (key: string) => {
  const value = isRecord(pkg) ? pkg[key] : undefined
  return isRecord(value) ? value : {}
 }
 if (entries('devDependencies')['@playwright/test'] && files.some(file => playwrightConfig.test(file.name))) return playwright
 const scripts = entries('scripts')
 const script = browserScripts.find(name => {
  const command = scripts[name]
  return typeof command === 'string' && command.trim()
 })
 return script ? scriptSuite(script) : null
}
