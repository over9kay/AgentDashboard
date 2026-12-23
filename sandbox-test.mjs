import assert from 'node:assert/strict'
import {once} from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import {launchCodex} from './engine/providers/codex.mjs'

// Use a disposable sibling outside the system temp directory, since some
// workspace profiles explicitly allow writes under TEMP.
const localAppData = process.env.LOCALAPPDATA
if (localAppData === undefined) throw Error('LOCALAPPDATA is not set')
const parent = path.join(localAppData, 'Orbit')
fs.mkdirSync(parent, {recursive: true})
const base = fs.mkdtempSync(path.join(parent, 'probe-'))
const cwd = path.join(base, 'workspace')
fs.mkdirSync(cwd)

/**
 * @param {'workspace-write' | 'read-only'} mode
 * @param {string} command
 */
async function probe(mode, command) {
 const p = launchCodex(cwd, ['sandbox', '-c', 'sandbox_mode="' + mode + '"', '--', 'cmd.exe', '/d', '/c', command])
 p.stdin.end()
 p.stdout.resume()
 let errors = ''
 p.stderr.on('data', data => {
  errors += data
 })
 const [code] = await once(p, 'close')
 assert.equal(code, 1, 'Expected the write restriction to return 1. ' + errors)
 return errors
}
const result = await probe('workspace-write', 'echo allowed>inside.txt & echo denied>..\\outside.txt')
assert.equal(fs.readFileSync(path.join(cwd, 'inside.txt'), 'utf8').trim(), 'allowed', result)
assert(!fs.existsSync(path.join(base, 'outside.txt')))
await probe('read-only', 'echo denied>readonly.txt')
assert(!fs.existsSync(path.join(cwd, 'readonly.txt')))
console.log('PASS: workspace write allowed, sibling write denied, read-only write denied.')
