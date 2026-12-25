// A project's own browser tests. Once the owner has switched them on, they run after the project check in the same checkout and
// the same sandbox. They use the Edge that is installed on the PC. Nexus never downloads a browser.
import {mkdtemp, rm} from 'node:fs/promises'
import {dirty, type runCheck} from '../git/git2.ts'
import {startGate} from '../git/start-gate.ts'
import {providesPackages} from './dependencies.ts'
import {browserSource, browserSuite, browserSuites, projectFacts, type BrowserSuite} from './verification-detect.ts'

/** The owner's answer about the browser tests of a project. */
export type BrowserTests = BrowserSuite & {state: 'suggested' | 'on' | 'off'}
export type BrowserStatus = 'passed' | 'failed' | 'skipped'
type Options = {prefix: string; signal?: AbortSignal; run: typeof runCheck; started: () => void}

const MINUTES = 10
// Most suites serve their pages on a fixed port, so only one of them runs at a time on this PC.
const nextSuite = startGate((MINUTES + 1) * 60000)
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The saved browser tests, or null. A command counts only when it is one of the fixed ones, so an edited workspace runs nothing else. */
export function readBrowser(value: unknown): BrowserTests | null {
 if (!isRecord(value)) return null
 const {command, state} = value
 const suite = browserSuites.find(item => item.command === command)
 return suite && (state === 'suggested' || state === 'on' || state === 'off') ? {...suite, state} : null
}

/** The committed browser tests that Nexus can run after the check of a project. Null when nothing comes before them or a candidate
 * would lack their packages, because then every change would fail. */
export async function findBrowserTests(b: any): Promise<BrowserSuite | null> {
 if (b.mode === 'direct' || !b.check?.trim()) return null
 try {
  const facts = await projectFacts(b.root, browserSource)
  return providesPackages(b, facts) ? browserSuite(Array.from(facts.sources, ([name, text]) => ({name, text}))) : null
 } catch {
  return null
 }
}

function reasonOf(error: unknown) {
 const text = (error instanceof Error ? error.message : String(error)).replace(/^(?:Configured check|Check) /, 'Browser tests ')
 const missing = /Executable doesn't exist|playwright install/.test(text)
 return missing ? text + "\nNexus never downloads a browser. Let the tests use the Edge on this PC with channel: 'msedge'." : text
}

/** Resolves with what the tests printed. Rejects like a failed check, with that output on the error. */
export async function runBrowserTests(cwd: string, suite: BrowserSuite, {prefix, signal, run, started}: Options): Promise<string> {
 const done = await nextSuite(signal)
 let output = ''
 let temp = ''
 try {
  started()
  // Browsers keep their profile in TEMP, which a check otherwise cannot write to. This folder is new for every run and lies beside
  // the checkout, so that tests which make repositories there do not find themselves inside another one.
  temp = await mkdtemp(cwd + '-temp-')
  // CI tells the usual test tools to start their own server instead of using one that already runs on this PC.
  output = await run(cwd, prefix + suite.command, signal, MINUTES, {temp, env: {CI: '1'}, offline: true})
  const files = (await dirty(cwd)).split('\n').filter(Boolean)
  if (files.length) {
   const names = files.slice(0, 5).map(line => line.trim().replace(/^\S+\s+/, ''))
   throw Error('The browser tests left files that Git does not ignore: ' + names.join(', ') + '. Add them to .gitignore.')
  }
  return output
 } catch (error) {
  const printed = isRecord(error) && typeof error.output === 'string' ? error.output : output
  throw Object.assign(Error(reasonOf(error)), {output: printed})
 } finally {
  done()
  // A file that is still in use may stay behind.
  if (temp) await rm(temp, {recursive: true, force: true, maxRetries: 5}).catch(() => {})
 }
}
