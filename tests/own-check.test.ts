import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {runCheck} from '../engine/git/git2.ts'
import {windows} from './wiring.ts'

// Nexus runs these three files in the project check of its own changes. There they run in the sandbox, as another Windows account:
// Git refuses this repository to the bare calls of the engine, and the usual temporary folder is closed. A normal test run shows
// neither, so a test that needs one of them fails only when a change is about to merge.
test('the tests of the own project check pass inside the sandbox', windows, async t => {
 const root = path.resolve(import.meta.dirname, '..')
 const parent = fs.realpathSync(process.env.LOCALAPPDATA || os.tmpdir())
 const cwd = fs.mkdtempSync(path.join(parent, 'orbit-own-check-'))
 t.after(() => fs.rmSync(cwd, {recursive: true, maxRetries: 5}))
 const git = (folder: string, ...args: string[]) => execFileSync('git.exe', args, {cwd: folder, windowsHide: true, stdio: 'pipe', encoding: 'utf8'})
 // The files as they are now, committed or not.
 const files = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0')
 for (const name of new Set(files)) if (name && fs.existsSync(path.join(root, name))) fs.cpSync(path.join(root, name), path.join(cwd, name))
 git(cwd, 'init', '-q')
 git(cwd, 'add', '-A')
 git(cwd, '-c', 'user.name=Nexus fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Copy')
 const output = await runCheck(cwd, 'node --test control.test.ts github.test.ts runtime.test.ts', undefined, 5, {offline: true})
 // A run that found no test would pass as well.
 assert.match(output, /^ℹ pass [1-9]\d*\r?\nℹ fail 0\r?$/m)
})
