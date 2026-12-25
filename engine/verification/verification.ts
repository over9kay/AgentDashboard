import {editTask, requireThat as check} from '../coordinator/core.ts'
import {prepareDependencies} from './dependencies.ts'
import {detectVerification, projectFacts, assistedRecipe, assistedFile, assistedCases, bootstrapRecipe, type Recipe} from './verification-detect.ts'
import {runCheck, testSnapshot} from '../git/git2.ts'
import {readBrowser, runBrowserTests, type BrowserStatus} from './browser-tests.ts'

const scanning = 'Checking the committed project for supported tests…'
const none = 'No supported tests found. Ask the coordinator to plan tests or choose a starter suite. If the project is empty, commit the files first.'
const stale = 'The selected suite no longer matches the committed project. Detect tests again and choose a current suite.'
const noTests = 'No passing tests were reported. Add runnable tests before merging.'
const blocked = 'Wait for queued work, agent runs and verification to finish.'
// ANSI color sequences in test output: ESC (U+001B), '[', digits or semicolons, then 'm'.
const ESC = '\u001b'
const ansiColor = new RegExp(ESC + '\\[[\\d;]*m', 'g')
const managed = (b: any) => b.verification?.selected || ''
const configured = (b: any) => b.mode === 'verified' && !!b.check?.trim()
const item = ({id, label, reason}: Recipe) => ({id, label, reason})
const blank = (b: any) => b.mode === 'manual' && !b.setup && !b.check
const optionsFor = (recipes: Recipe[], selected: string) => {
 const options = recipes.map(item)
 const starter = bootstrapRecipe(selected) || assistedRecipe(selected)
 if (starter) options.push(item(starter))
 return options
}
// Thrown values are untrusted. Read a message as property access would, without assuming an Error.
const messageOf = (error: unknown): unknown => (typeof error === 'object' && error !== null && 'message' in error ? error.message : undefined)

export function validAction(data: any) {
 if (!data || !['scan', 'select', 'test', 'assist'].includes(data.action)) return false
 const keys = ['board', 'op', 'action']
 if (data.action === 'select') {
  if (typeof data.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(data.id)) return false
  keys.push('id')
 }
 return Object.keys(data).every(key => keys.includes(key))
}

// Re-check the *candidate* before any managed setup or tests. A passing run on
// another revision, or a proposed change that drops the suite, cannot substitute.
export async function assertSuite(b: any, cwd: string) {
 const id = managed(b)
 if (!id) return
 const assisted = assistedRecipe(id)
 if (assisted) {
  if (assisted.check !== b.check || b.setup) throw Error(stale)
  if (!(await assistedCases(cwd, id))) throw Error(noTests)
  return
 }
 const recipes = await detectVerification(cwd)
 const starter = bootstrapRecipe(id)
 const recipe = starter || recipes.find(r => r.id === id)
 if (!recipe || recipe.check !== b.check || recipe.setup !== b.setup) throw Error(stale)
 if (starter && !recipes.some(r => r.id === (id === 'bootstrap-node' ? 'node-test' : 'python-unittest'))) throw Error(noTests)
}

export function assertTestResults(b: any, output: string) {
 const id = managed(b)
 if (!id) return
 const text = output.replace(ansiColor, '')
 if (/(?:^|\n)(?:# |ℹ )?pass\s+0\b|(?:^|\n)\s*Ran 0 tests?\b|no tests (?:found|ran|collected)|Tests:\s+0 passed/im.test(text)) throw Error(noTests)
 if (['bootstrap-node', 'coordinator-node', 'node-test'].includes(id) && !/(?:^|\n)(?:# |ℹ )?pass\s+[1-9]\d*\b/m.test(text)) throw Error(noTests)
 if (['bootstrap-python', 'coordinator-python', 'python-unittest'].includes(id)) {
  const ran = Number(/Ran (\d+) tests?\b/.exec(text)?.[1] || 0)
  const skipped = Number(/skipped=(\d+)/.exec(text)?.[1] || 0)
  if (ran <= skipped || !/^\s*OK\b/m.test(text)) throw Error(noTests)
 }
 if (id === 'python-pytest' && !/\b[1-9]\d* passed\b/.test(text)) throw Error(noTests)
 if (id.startsWith('npm-') && !/(?:^|\n)(?:# |ℹ )?pass\s+[1-9]\d*\b|\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing)\b/im.test(text)) throw Error(noTests)
 if (id === 'go-test' && !/^ok\s+(?!.*\[no tests to run\])/m.test(text)) throw Error(noTests)
 if (id === 'cargo-test' && !/\b[1-9]\d* passed\b/.test(text)) throw Error(noTests)
}

type GateOptions = {prefix: string; signal?: AbortSignal; run: typeof runCheck; browser: (status: 'running' | BrowserStatus) => void}
/** What a candidate has to pass before its review: the project check and then, once the owner switched them on, the browser tests. Neither has internet access. */
export async function runGate(b: any, cwd: string, {prefix, signal, run, browser}: GateOptions): Promise<string> {
 const output = await run(cwd, prefix + b.check, signal, undefined, {offline: true})
 assertTestResults(b, output)
 const suite = readBrowser(b.browser)
 if (suite?.state !== 'on') {
  browser('skipped')
  return output
 }
 // Each part keeps its end, so together they stay as short as the output of one command.
 const together = (printed: string) => output.slice(-8000) + '\n[browser tests]\n' + printed.slice(-8000)
 try {
  const printed = await runBrowserTests(cwd, suite, {prefix, signal, run, started: () => browser('running')})
  browser('passed')
  return together(printed)
 } catch (error) {
  browser('failed')
  if (error instanceof Error && 'output' in error) error.output = together(String(error.output))
  throw error
 }
}

type BoardRun = {live?: boolean}
type BoardTask = {status: string; verificationSetup?: string}
type SuiteOption = ReturnType<typeof item>
type Advisor = (b: any, signals: Record<string, number | boolean>, signal: AbortSignal) => Promise<{id: string; focus: string}>
type Ports = {run?: typeof runCheck; settled?: (b: any) => void}
export function verificationManager(store: any, advise?: Advisor, {run = runCheck, settled}: Ports = {}) {
 const {db, flush, log} = store
 const active = new Map<any, AbortController>()
 const busy = (b: any) => active.has(b) || b.auto.length || b.runs.some((r: BoardRun) => r.live)
 const publish = (b: any, status: string, message: string) => {
  Object.assign(b.verification, {status, message})
  log(b, 'Verification', message, undefined, 'state')
  flush()
 }
 const setRecipe = (b: any, recipe: Recipe, recipes: Recipe[], message = '', taskId = '') => {
  Object.assign(b, {mode: 'verified', check: recipe.check, setup: recipe.setup})
  b.verification = {selected: recipe.id, options: optionsFor(recipes, recipe.id), taskId}
  if (message) return publish(b, 'configured', message)
  publish(
   b,
   'configured',
   bootstrapRecipe(recipe.id)
    ? 'Starter suite selected. Your first change must include runnable tests.'
    : 'Verified automatic merging is on. Every merge requires passing tests and independent review.'
  )
 }
 async function assist(b: any, signal: AbortSignal, automatic: boolean) {
  if (!advise || signal.aborted) return publish(b, 'none', none)
  try {
   const {signals, files} = await projectFacts(b.root)
   if (!files.size || (automatic && !Object.values(signals).some(Boolean))) return publish(b, 'none', none)
   publish(b, 'scanning', 'The coordinator is choosing a test strategy from committed project types…')
   const {id, focus} = await advise(b, signals, signal)
   signal.throwIfAborted()
   const suite = assistedRecipe(id)
   const file = assistedFile(id)
   if (!suite) throw Error('Unavailable test file')
   check(blank(b) && !files.has(file) && !b.tasks.some((t: BoardTask) => t.verificationSetup === file && t.status !== 'Succeeded'), 'Unavailable test file')
   const runner = id === 'coordinator-node' ? 'node:test and node:assert/strict using require' : 'unittest.TestCase and self.assert methods'
   const task = editTask(db, b, {
    title: 'Add focused verification tests',
    profile: 'Developer',
    priority: 100,
    scope: file,
    detail:
     'Create only ' +
     file +
     ' using ' +
     runner +
     '. ' +
     focus +
     ' Inspect the committed implementation and exercise its real behavior or data contracts with specific expected values and edge cases. Keep tests offline and noninteractive. Do not start a game, browser, subprocess or server. Do not modify the implementation, configuration or other tests. If no meaningful check is possible, report BLOCKED.',
    criteria:
     'At least one meaningful passing test, including an assertion which would catch an actual regression. No always-true checks, skips, file existence alone or mock-only tests. ORBIT runs the selected suite and requires independent review.'
   })
   task.verificationSetup = file
   const message =
    'The coordinator chose ' +
    (id === 'coordinator-node' ? 'Node' : 'Python') +
    '. ' +
    focus +
    ' Choose Create & verify tests to run the planned Developer task.'
   b.chat.push({who: 'Coordinator', text: message})
   setRecipe(b, suite, [], message, task.id)
  } catch {
   if (!signal.aborted)
    publish(
     b,
     'none',
     'No strategy was applied. Check the coordinator, available slots, committed files and budget. Retry with Ask coordinator or choose a starter suite.'
    )
  }
 }
 async function scan(b: any, signal: AbortSignal, id?: string, assistance?: 'auto' | 'requested') {
  const selected = managed(b)
  const recipes = await detectVerification(b.root)
  if (signal.aborted) return
  b.verification.options = optionsFor(recipes, selected)
  if (id) {
   const starter = blank(b) && !recipes.length && bootstrapRecipe(id)
   const choice = starter || recipes.find(r => r.id === id)
   if (!choice) return publish(b, 'stale', stale)
   return setRecipe(b, choice, recipes)
  }
  if (blank(b) && recipes.length) return setRecipe(b, recipes[0], recipes)
  if (
   selected &&
   !bootstrapRecipe(selected) &&
   !assistedRecipe(selected) &&
   !recipes.some(r => r.id === selected && r.check === b.check && r.setup === b.setup)
  ) {
   return publish(b, 'stale', stale)
  }
  if (blank(b) && assistance) return assist(b, signal, assistance === 'auto')
  if (blank(b)) return publish(b, 'none', none)
  publish(
   b,
   configured(b) ? 'configured' : 'none',
   'Current settings preserved. ' + (recipes.length ? 'Choose a suite to replace them.' : 'No other supported tests found.')
  )
 }
 async function test(b: any, signal: AbortSignal) {
  b.verification ??= {selected: '', options: []}
  publish(b, 'checking', 'Testing the current commit in an isolated worktree…')
  let stage = 'checkout'
  try {
   const head = await testSnapshot(b.root, signal, async cwd => {
    stage = 'suite'
    await assertSuite(b, cwd)
    stage = 'setup'
    const deps = await prepareDependencies(b, cwd, signal, label => publish(b, 'checking', label + '…'), run)
    try {
     stage = 'tests'
     publish(b, 'checking', 'Running checks in an isolated worktree…')
     const browser = (status: 'running' | BrowserStatus) => {
      if (status === 'running' && !signal.aborted) publish(b, 'checking', 'Running the browser tests in an isolated worktree…')
      if (status === 'failed') stage = 'browser'
     }
     await runGate(b, cwd, {prefix: deps.prefix, signal, run, browser})
    } finally {
     await deps.cleanup()
    }
    stage = 'cleanup'
   })
   if (!signal.aborted) publish(b, 'passed', 'Checks passed on ' + head.slice(0, 10) + '. Each proposed merge is tested again.')
  } catch (e) {
   if (signal.aborted) return
   const detail = messageOf(e)
   const message =
    detail === noTests
     ? noTests
     : detail === stale
       ? stale
       : stage === 'checkout'
         ? 'A clean Git branch with a commit is required to test the current project.'
         : stage === 'setup'
           ? 'Dependency setup failed. Check the manifest, registry connection and installed runtime. Private packages and source builds may need manual setup.'
           : stage === 'cleanup'
             ? 'The checkout changed during tests. Inspect the worktree on the PC.'
             : stage === 'browser'
               ? 'The browser tests failed on the current version. No change can merge until they pass. Assign a repair task or switch them off.'
               : 'Checks failed. Review the suite, installed tools and dependencies, or assign a repair task.'
   // Raw output can include credentials, full host paths and source excerpts.
   log(b, 'Verification', String(detail).slice(-2000), undefined, 'info')
   publish(b, message === stale ? 'stale' : 'failed', message)
  }
 }
 function begin(b: any, request: any, registration = false) {
  check(validAction(request), 'Invalid verification request')
  check(!busy(b), blocked)
  const {action, id} = request
  const testing = action === 'test'
  if (action === 'assist') check(blank(b), 'Current verification settings must be preserved')
  if (testing) check(configured(b), 'Select a test suite first')
  if (action === 'select') {
   const shown = b.verification?.options?.some((o: SuiteOption) => o.id === id)
   const starter = bootstrapRecipe(id)
   check(starter ? blank(b) && !b.verification?.options?.length : shown, 'Choose a detected suite')
  }
  const task = new AbortController()
  active.set(b, task)
  b.verification ??= {selected: '', options: []}
  Object.assign(b.verification, {
   status: testing ? 'checking' : 'scanning',
   message: testing ? 'Testing the current commit in an isolated worktree…' : scanning
  })
  flush()
  const {signal} = task
  void (testing ? test(b, signal) : scan(b, signal, id, registration ? 'auto' : action === 'assist' ? 'requested' : undefined))
   .catch(() => {
    if (!signal.aborted) publish(b, 'failed', 'Verification could not finish. Check the project and try again.')
   })
   .finally(() => {
    active.delete(b)
    if (signal.aborted) return
    flush()
    settled?.(b)
   })
  return {}
 }
 const register = (b: any) => begin(b, {action: 'scan'}, true)
 for (const b of db.boards) {
  if (b.verification?.status === 'scanning' && !busy(b)) register(b)
  else if (['scanning', 'checking'].includes(b.verification?.status)) {
   publish(b, 'failed', 'Verification was interrupted. Retry from Settings.')
  }
 }
 return {
  active,
  begin,
  register,
  test,
  stop() {
   for (const task of active.values()) task.abort()
  }
 }
}
