import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

test('scheduled backups mark launch and run failures, suppress retry alerts and clear on recovery', {skip: process.platform !== 'win32'}, t => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus launcher test-'))
 /** @param {string} name */
 const file = name => path.join(dir, name)
 t.after(() => {
  assert.equal(path.dirname(dir), os.tmpdir())
  assert.match(path.basename(dir), /^nexus launcher test-[a-zA-Z0-9]{6}$/)
  fs.rmSync(dir, {recursive: true, maxRetries: 3})
 })
 // Exercise the real launcher against a fake worker. Capture the notification
 // script instead of displaying it or launching a second hidden process.
 const original = fs.readFileSync(new URL('./run-hidden.vbs', import.meta.url), 'utf8')
 const script = original
  .replace('C:\\Program Files\\nodejs\\node.exe', () => process.execPath)
  .replace(/^  host\.Run Quote\(powershell\).*$/m, '  WriteMarker files.BuildPath(home,"notification.txt"), message')
 assert.equal(script.match(/host\.Run\b/gi)?.length, 1)
 assert.match(script, /WriteMarker files\.BuildPath\(home,"notification\.txt"\)/)
 fs.writeFileSync(file('test.vbs'), script)
 const systemRoot = process.env.SystemRoot
 if (systemRoot === undefined) throw Error('SystemRoot is not set')
 const system = path.join(systemRoot, 'System32')
 /** @param {number} expected Exit status of the launcher. */
 const invoke = expected => {
  const notice = file('notification.txt')
  if (fs.existsSync(notice)) fs.unlinkSync(notice)
  const {status, stderr} = spawnSync(path.join(system, 'cscript.exe'), ['//B', '//NoLogo', file('test.vbs')], {
   cwd: dir,
   windowsHide: true,
   encoding: 'utf8',
   timeout: 15000
  })
  assert.equal(stderr.trim(), '')
  assert.equal(status, expected)
  return fs.existsSync(notice) ? fs.readFileSync(notice, 'utf8') : ''
 }
 const failure = file('automatic-failure.json'),
  success = file('automatic-success.json')
 const worker = file('nexus-backup.mjs')
 /** @param {string} p */
 const marker = p => JSON.parse(fs.readFileSync(p, 'utf8'))
 fs.writeFileSync(file('status.json'), '{"ok":true}')
 const warning = invoke(1)
 assert.match(warning, /ShowBalloonTip.*Nexus automatic backup failed/)
 assert.deepEqual(marker(failure), {kind: 'launch', code: 1})
 assert.equal(fs.existsSync(success), false)
 // Parse the PowerShell code as plain text, never execute a notification.
 execFileSync(
  path.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  [
   '-NoProfile',
   '-NonInteractive',
   '-Command',
   '$tokens=$null; $err=$null; [void][Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$tokens,[ref]$err); if($err){exit 1}'
  ],
  {windowsHide: true, input: warning, timeout: 15000}
 )
 fs.writeFileSync(worker, "process.exit(process.argv[2]==='run'?7:9)")
 assert.equal(invoke(7), '')
 assert.deepEqual(marker(failure), {kind: 'run', code: 7})
 fs.utimesSync(failure, 1000000000, 1000000000)
 assert.equal(invoke(7), warning)
 fs.writeFileSync(worker, 'process.exit(0)')
 assert.equal(invoke(0), '')
 assert.equal(fs.existsSync(failure), false)
 assert.deepEqual(marker(success), {})
 fs.utimesSync(success, 1000000000, 1000000000)
 assert.equal(invoke(0), '')
 const lastGood = fs.statSync(success).mtimeMs
 assert.ok(lastGood > 1000000000000)
 fs.writeFileSync(worker, 'process.exit(8)')
 assert.equal(invoke(8), warning)
 assert.deepEqual(marker(failure), {kind: 'run', code: 8})
 assert.equal(fs.statSync(success).mtimeMs, lastGood)
 assert.deepEqual(marker(file('status.json')), {ok: true})
})
