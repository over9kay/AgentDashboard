import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, {type TestContext} from 'node:test'
import {readBrowser, runBrowserTests} from '../engine/verification/browser-tests.ts'
import type {BrowserSuite} from '../engine/verification/verification-detect.ts'
import type {Runner} from './wiring.ts'

const suite: BrowserSuite = {id: 'npm-script', label: 'Script smoke', command: 'npm.cmd run smoke'}
const options = {prefix: '', started() {}}

function checkout(t: TestContext) {
 const cwd = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'orbit-browser-'))
 t.after(() => fs.rmSync(cwd, {recursive: true, maxRetries: 5}))
 execFileSync('git', ['init', '-q'], {cwd, windowsHide: true})
 return cwd
}

test('saved browser tests count only with a fixed command and a known answer', () => {
 assert.deepEqual(readBrowser({...suite, state: 'on'}), {...suite, state: 'on'})
 // The label and the id come from the fixed list too, whatever the workspace says.
 assert.deepEqual(readBrowser({id: 'x', label: 'x', command: suite.command, state: 'off', more: 1}), {...suite, state: 'off'})
 for (const value of [undefined, null, 'on', [], {...suite}, {...suite, state: 'yes'}, {...suite, command: 'npm.cmd run smoke && del x', state: 'on'}])
  assert.equal(readBrowser(value), null)
})

test('one suite runs at a time, and a cancelled one leaves the line', async t => {
 const cwd = checkout(t)
 const order: string[] = []
 const first = Promise.withResolvers<string>()
 const start = (name: string, run: Runner, signal?: AbortSignal) => runBrowserTests(cwd, suite, {...options, run, signal, started: () => order.push(name)})
 const one = start('one', () => first.promise)
 const stop = new AbortController()
 const two = start('two', async () => 'two', stop.signal)
 const three = start('three', async () => 'three')
 stop.abort(Error('Stopped by operator'))
 await assert.rejects(two, /Stopped by operator/)
 assert.deepEqual(order, ['one'])
 first.resolve('one')
 assert.deepEqual(await Promise.all([one, three]), ['one', 'three'])
 assert.deepEqual(order, ['one', 'three'])
})

test('files that the tests leave behind are named', async t => {
 const cwd = checkout(t)
 const run: Runner = async () => {
  fs.mkdirSync(path.join(cwd, 'report'))
  fs.writeFileSync(path.join(cwd, 'report', 'index.html'), 'x')
  return '3 passed'
 }
 await assert.rejects(runBrowserTests(cwd, suite, {...options, run}), {
  message: 'The browser tests left files that Git does not ignore: report/. Add them to .gitignore.',
  output: '3 passed'
 })
 fs.writeFileSync(path.join(cwd, '.gitignore'), 'report/\n.gitignore\n')
 assert.equal(await runBrowserTests(cwd, suite, {...options, run: async () => '3 passed'}), '3 passed')
})

test('a failure names the browser tests, and a missing browser says what to do', async t => {
 const cwd = checkout(t)
 const reject =
  (message: string): Runner =>
  () =>
   Promise.reject(Object.assign(Error(message), {output: 'log'}))
 const run = (message: string) => runBrowserTests(cwd, suite, {...options, run: reject(message)})
 await assert.rejects(run('Configured check failed (1)\nlog'), {message: 'Browser tests failed (1)\nlog', output: 'log'})
 await assert.rejects(run('Check timed out after 10 minutes\nlog'), {message: 'Browser tests timed out after 10 minutes\nlog'})
 await assert.rejects(run("Configured check failed (1)\nbrowserType.launch: Executable doesn't exist at C:\\x"), /with channel: 'msedge'\.$/)
})
