// A project's own browser tests. Once the owner has switched them on, they run after the project check in the same checkout and
// the same sandbox. They use the Edge that is installed on the PC. Nexus never downloads a browser.
import {mkdtemp, writeFile} from 'node:fs/promises'
import path from 'node:path'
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

// Browsers keep their profile in the temporary folder, and a sandboxed command can write only inside the checkout. The folder is
// new every time, so nothing a project has committed decides where it leads.
async function temporaryFolder(cwd: string) {
 const folder = await mkdtemp(path.join(cwd, '.nexus-'))
 await writeFile(path.join(folder, '.gitignore'), '*\n')
 return {TEMP: folder, TMP: folder}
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
 try {
  started()
  // CI tells the usual test tools to start their own server instead of using one that already runs on this PC.
  output = await run(cwd, prefix + suite.command, signal, MINUTES, {...(await temporaryFolder(cwd)), CI: '1'})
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
 }
}
