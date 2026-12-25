import test from 'node:test'
import assert from 'node:assert/strict'
import {
 APPROVAL_LIMIT,
 localRequest,
 MAX_DEVICES,
 parseRemoteControl,
 remoteApproval,
 remoteControlOf,
 remoteDefaults,
 type Device,
 type RemoteControl
} from '../integrations/remote/remote-control.ts'
import {migrate} from '../engine/coordinator/core.ts'

const device = (id = 'device-1', fields: Partial<Device> = {}): Device => ({
 id,
 label: 'Phone',
 publicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE',
 added: 1000,
 allowed: true,
 signCount: 0,
 code: '012345',
 ...fields
})
// The request as the Connections page sends it. The client adds op and board to every request.
const request = (fields: object = {}) => ({
 op: 'remoteControl',
 board: 'Sample',
 review: true,
 approvals: true,
 confirm: 'passkey',
 waitMinutes: 30,
 ...fields
})
const stored = (fields: object = {}) => ({review: true, approvals: true, confirm: 'signin', waitMinutes: 45, devices: [device()], ...fields})

test('everything is off until the owner switches it on, and a yes then needs a fingerprint', () => {
 assert.deepEqual(remoteDefaults, {review: false, approvals: false, confirm: 'passkey', waitMinutes: 30, devices: []})
 assert.deepEqual(remoteControlOf({}), remoteDefaults)
 // Each caller gets its own device list, so changing one never changes the defaults.
 remoteControlOf({}).devices.push(device())
 assert.deepEqual(remoteDefaults.devices, [])
})

test('a request sets the switches, the kind of confirmation and the waiting time', () => {
 const current: RemoteControl = {...remoteDefaults, devices: [device()]}
 assert.deepEqual(parseRemoteControl(request({review: true, approvals: false, confirm: 'signin', waitMinutes: 5}), current), {
  ok: true,
  value: {review: true, approvals: false, confirm: 'signin', waitMinutes: 5, devices: [device()]}
 })
 assert.equal(parseRemoteControl(request({waitMinutes: 120}), current).ok, true)
})

test('a request with any other value is refused with a reason', () => {
 const refused: [object, RegExp][] = [
  [{waitMinutes: 4}, /5 to 120 minutes/],
  [{waitMinutes: 121}, /5 to 120 minutes/],
  [{waitMinutes: 30.5}, /5 to 120 minutes/],
  [{waitMinutes: '30'}, /5 to 120 minutes/],
  [{confirm: 'none'}, /confirm/],
  [{confirm: undefined}, /confirm/],
  [{review: 1}, /on or off/],
  [{approvals: 'true'}, /on or off/]
 ]
 for (const [fields, reason] of refused) {
  const result = parseRemoteControl(request(fields), remoteDefaults)
  assert.equal(result.ok, false, JSON.stringify(fields))
  if (!result.ok) assert.match(result.reason, reason)
 }
 for (const input of [undefined, null, 'on', [], 7]) assert.equal(parseRemoteControl(input, remoteDefaults).ok, false)
})

test('paired devices are never taken from a request', () => {
 const result = parseRemoteControl(request({devices: [device('intruder')]}), {...remoteDefaults, devices: [device()]})
 assert.equal(result.ok, false)
 if (!result.ok) assert.match(result.reason, /devices/)
})

test('a stored value without confirm reads as passkey', () => {
 const {confirm: _, ...older} = stored()
 assert.deepEqual(remoteControlOf({remoteControl: older as RemoteControl}), {...older, confirm: 'passkey'})
 assert.deepEqual(remoteControlOf({remoteControl: stored() as RemoteControl}), stored())
})

test('a damaged stored value switches everything off', () => {
 const damaged: unknown[] = [
  null,
  'on',
  [],
  stored({review: 'yes'}),
  stored({approvals: 1}),
  stored({confirm: 'none'}),
  stored({waitMinutes: 0}),
  stored({waitMinutes: 1e9}),
  stored({devices: 'all'}),
  stored({devices: [device(), device()]}),
  stored({devices: Array.from({length: MAX_DEVICES + 1}, (_, i) => device('device-' + i))}),
  stored({devices: [device('bad id!')]}),
  stored({devices: [device('device-1', {publicKey: ''})]}),
  stored({devices: [device('device-1', {code: '12345'})]}),
  stored({devices: [device('device-1', {signCount: -1})]}),
  stored({devices: [{...device(), allowed: 'yes'}]}),
  stored({devices: [{...device(), label: 7}]}),
  stored({devices: [null]})
 ]
 for (const remoteControl of damaged)
  assert.deepEqual(remoteControlOf({remoteControl: remoteControl as RemoteControl}), remoteDefaults, JSON.stringify(remoteControl))
})

test('the settings and paired devices survive a restart, and an older workspace gains no new field', () => {
 const boards = [{name: 'Sample', root: 'C:\\Sample'}]
 const later = migrate(JSON.parse(JSON.stringify({boards, remoteControl: stored()})), import.meta.dirname)
 assert.deepEqual(remoteControlOf(later), stored())
 assert.equal('remoteControl' in migrate({boards}, import.meta.dirname), false)
 // A damaged record is repaired on load, so nothing later reads it as it was.
 assert.deepEqual(migrate({boards, remoteControl: stored({review: 'yes'})}, import.meta.dirname).remoteControl, remoteDefaults)
})

const ask = (action: string, fields: object = {}) => ({id: 'ticket', expiresAt: 5000, patch: false, reason: '', folder: '', action, ...fields})

test('a permission request keeps its command, its folder and the words of the worker apart', () => {
 const run = '0b0f3c52-8c1d-4f0e-9a51-2f6c1d7e9b10'
 const parts = {
  action: 'npx playwright install chromium\r\nnpm test',
  folder: 'C:\\Users\\Kay\\AppData\\Local\\Orbit\\worktrees\\' + run,
  reason: 'Install the browser'
 }
 assert.deepEqual(remoteApproval(ask('', parts)), {
  id: 'ticket',
  expiresAt: 5000,
  patch: false,
  ...parts,
  action: 'npx playwright install chromium\nnpm test',
  complete: true
 })
 assert.equal(remoteApproval(ask('[]', {patch: true})).patch, true)
})

test('what a worker says about its request cannot look like the request', () => {
 const reason = 'Run the tests.\nC:\\Games\\Northstar\r\nnpm test\n\n\u2028Command:\tnpm test  '
 const shown = remoteApproval(ask('npm publish', {folder: 'C:\\Games', reason}))
 assert.equal(shown.action, 'npm publish')
 assert.equal(shown.reason, 'Run the tests. C:\\Games\\Northstar npm test Command: npm test')
})

test('a permission request with something hidden or cut is marked as incomplete', () => {
 const secret = 'curl -H "Authorization: Bearer abc.DEF-123_xyz" https://example.com'
 for (const part of ['action', 'folder', 'reason'] as const) {
  const shown = remoteApproval(ask('npm test', {[part]: secret}))
  assert.doesNotMatch(shown[part], /abc\.DEF/)
  assert.equal(shown.complete, false, part)
 }
 // The pattern for a password also covers what follows it, so the owner would not see the second command.
 assert.equal(remoteApproval(ask('set pwd=x&calc.exe')).complete, false)
})

test('the command has the first claim on the room there is, then its folder', () => {
 const room = (action: number, folder: number, reason: number) => {
  const shown = remoteApproval(ask('a '.repeat(action / 2), {folder: 'f'.repeat(folder), reason: 'r'.repeat(reason)}))
  return [shown.action.length, shown.folder.length, shown.reason.length, shown.complete]
 }
 assert.deepEqual(room(APPROVAL_LIMIT, 0, 0), [APPROVAL_LIMIT, 0, 0, true])
 assert.deepEqual(room(APPROVAL_LIMIT - 200, 100, 100), [APPROVAL_LIMIT - 200, 100, 100, true])
 assert.deepEqual(room(APPROVAL_LIMIT - 200, 100, 101), [APPROVAL_LIMIT - 200, 100, 100, false])
 assert.deepEqual(room(APPROVAL_LIMIT - 50, 100, 100), [APPROVAL_LIMIT - 50, 50, 0, false])
 assert.deepEqual(room(APPROVAL_LIMIT + 2, 100, 100), [APPROVAL_LIMIT, 0, 0, false])
})

test('characters that change how a command looks are written out', () => {
 // A right-to-left override would show the end of this command in reverse.
 const {action, complete} = remoteApproval(ask('del \u202etxt.exe\u0007\u200b\rone\r\n\ttwo'))
 assert.equal(action, 'del \\u202etxt.exe\\u0007\\u200b\\u000done\n\ttwo')
 assert.equal(complete, true)
 // An invisible letter, a no-break space and a hidden tag character look like nothing or like a normal space.
 const odd = 'a\u3164b\u00a0c\u{e0041}d ü €'
 const written = 'a\\u3164b\\u00a0c\\u{e0041}d ü €'
 assert.deepEqual([remoteApproval(ask(odd)).action, remoteApproval(ask('', {folder: odd})).folder], [written, written])
 assert.equal(remoteApproval(ask('', {reason: 'a\u202eb'})).reason, 'a\\u202eb')
})

test('This PC shows a request completely, with the same characters written out', () => {
 const long = 'x '.repeat(APPROVAL_LIMIT)
 const secret = 'token=abcdefghijklmnop'
 assert.deepEqual(localRequest(ask(long + '\r\n' + secret, {folder: 'C:\\a\u202e', reason: 'One.\nTwo\u200b.'})), {
  action: long + '\n' + secret,
  folder: 'C:\\a\\u202e',
  reason: 'One. Two\\u200b.'
 })
})

test('a request to change a private file keeps its content on the PC and can only be denied', () => {
 const parts = {
  patch: true,
  reason: 'Sets blue horse',
  folder: 'C:\\Work\\app',
  action: '[{"path": "C:\\\\Work\\\\app\\\\.env", "diff": "+PASSWORD_HINT=blue horse"}]'
 }
 for (const files of [['C:\\Work\\app\\.env'], ['src/a.ts', 'config/service-account.json'], ['C:\\Work\\certs.pem\\a.txt']]) {
  const shown = remoteApproval(ask('', {...parts, files}))
  assert.equal(shown.complete, false)
  assert.doesNotMatch(JSON.stringify(shown), /blue horse/)
  assert.match(shown.action, /stay[^\n]* on the PC/)
  for (const file of files) assert(shown.action.includes(file), file)
 }
 // Any other file is shown with its content.
 const open = remoteApproval(ask('', {...parts, files: ['C:\\Work\\app\\src\\env.ts']}))
 assert.deepEqual([open.action, open.reason, open.complete], [parts.action, parts.reason, true])
})

test('a request too long to show is cut, whatever its text consists of', () => {
 // The website asks every two seconds, so even the text of a huge patch must not cost time.
 const started = performance.now()
 for (const unit of ['x', 'eyJ-', '\r\n', 'a.b-c_d', 'token="a" ']) {
  const text = unit.repeat(2_000_000 / unit.length)
  const shown = remoteApproval(ask(text, {reason: text}))
  assert.equal(shown.complete, false, unit)
  assert(shown.action.length + shown.reason.length <= APPROVAL_LIMIT, unit)
 }
 assert(performance.now() - started < 5000)
})

test('a key that lies across the end of the searched part leaves no letters behind', () => {
 const key = 'ghp_' + 'a1B2c3D4e5'.repeat(4)
 // Hidden keys make the text so much shorter that its end is shown too. The space moves where the last key is cut.
 for (let before = 0; before < 50; before++) {
  const {action, complete} = remoteApproval(ask('Allow?\n' + 'p'.repeat(before) + ' ' + (key + ' ').repeat(400)))
  assert.equal(complete, false)
  assert.doesNotMatch(action, /ghp_|a1B2/, String(before))
 }
})
