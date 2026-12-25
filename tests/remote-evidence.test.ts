import test from 'node:test'
import assert from 'node:assert/strict'
import {PATCH_LIMIT, remotePatch, remoteRun} from '../integrations/remote/remote-evidence.ts'

// One changed file as Git prints it.
const section = (name: string, body = '+two\n') =>
 'diff --git a/' + name + ' b/' + name + '\nindex 5626abf..814f4a4 100644\n--- a/' + name + '\n+++ b/' + name + '\n@@ -1 +1,2 @@\n one\n' + body
const candidate = 'c'.repeat(40)

test('a complete patch goes out unchanged, with nothing cut and nothing hidden', () => {
 const patch = section('src/app.ts') + section('README.md')
 assert.deepEqual(remotePatch(patch), {patch, truncated: false, hidden: [], unreadable: []})
 assert.deepEqual(remotePatch(''), {patch: '', truncated: false, hidden: [], unreadable: []})
})

test('remotePatch hides a .env section and lists its path', () => {
 const shown = section('src/app.ts')
 const secret = section('config/.env.local', '+PASSWORD=hunter2\n')
 const result = remotePatch(shown + secret + section('README.md'))
 assert.deepEqual(result, {patch: shown + section('README.md'), truncated: false, hidden: ['config/.env.local'], unreadable: []})
 assert.doesNotMatch(JSON.stringify(result), /hunter2/)
})

test('a private file stays hidden in every form Git writes its name', () => {
 const body = '--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+PASSWORD=hunter2\n'
 const forms: [string, string][] = [
  [
   'diff --git a/secrets/list.txt b/secrets/list.txt\nnew file mode 100644\n--- /dev/null\n+++ b/secrets/list.txt\n@@ -0,0 +1 @@\n+hunter2\n',
   'secrets/list.txt'
  ],
  // Moved away from a private name, or to one.
  ['diff --git a/.env b/notes.txt\nsimilarity index 90%\nrename from .env\nrename to notes.txt\n@@ -1 +1 @@\n+hunter2\n', 'notes.txt'],
  ['diff --git a/notes.txt b/server.key\nsimilarity index 90%\nrename from notes.txt\nrename to server.key\n@@ -1 +1 @@\n+hunter2\n', 'server.key'],
  ['diff --git a/.env b/copy.txt\nsimilarity index 90%\ncopy from .env\ncopy to copy.txt\n@@ -1 +1 @@\n+hunter2\n', 'copy.txt'],
  ['diff --git a/.env b/.env\ndeleted file mode 100644\n--- a/.env\n+++ /dev/null\n@@ -1 +0,0 @@\n-hunter2\n', '.env'],
  // Quoted, with a space, in capitals, and with the prefixes a Git setting can change or remove.
  [
   'diff --git "a/gr\\303\\266\\303\\237e/.env" "b/gr\\303\\266\\303\\237e/.env"\n--- "a/gr\\303\\266\\303\\237e/.env"\n+++ "b/gr\\303\\266\\303\\237e/.env"\n@@ -1 +1 @@\n+hunter2\n',
   'größe/.env'
  ],
  ['diff --git a/my .env b/my .env\n--- a/my .env\t\n+++ b/my .env\t\n@@ -1 +1 @@\n+hunter2\n', 'my .env'],
  ['diff --git a/.ENV b/.ENV\n--- a/.ENV\n+++ b/.ENV\n@@ -1 +1 @@\n+hunter2\n', '.ENV'],
  ['diff --git i/.env w/.env\n--- i/.env\n+++ w/.env\n@@ -1 +1 @@\n+hunter2\n', '.env'],
  ['diff --git .env .env\n--- .env\n+++ .env\n@@ -1 +1 @@\n+hunter2\n', '.env'],
  // Only the mode changed, or the content is no text: Git then names the file in fewer lines.
  ['diff --git a/id_rsa b/id_rsa\nold mode 100644\nnew mode 100755\n', 'id_rsa'],
  ['diff --git a/app.keystore b/app.keystore\nnew file mode 100644\nindex 0000000..8352675\nBinary files /dev/null and b/app.keystore differ\n', 'app.keystore']
 ]
 for (const [text, name] of forms) {
  const result = remotePatch(section('a.ts') + text + section('z.ts', body))
  assert.deepEqual(result.hidden, [name], text)
  assert.equal(result.patch, section('a.ts') + section('z.ts', body), text)
 }
})

test('a file whose content Git does not print as text is named, because nobody can read it there', () => {
 const shown = section('src/app.ts')
 const [one, two] = ['a'.repeat(40), 'b'.repeat(40)]
 const forms: [string, string][] = [
  // One zero byte in a script, or one line in .gitattributes, is enough for that.
  ['diff --git a/src/start.js b/src/start.js\nindex 5626abf..814f4a4 100644\nBinary files a/src/start.js and b/src/start.js differ\n', 'src/start.js'],
  ['diff --git a/logo.png b/logo.png\nnew file mode 100644\nindex 0000000..8352675\nBinary files /dev/null and b/logo.png differ\n', 'logo.png'],
  ['diff --git a/logo.png b/logo.png\ndeleted file mode 100644\nindex 8352675..0000000\nBinary files a/logo.png and /dev/null differ\n', 'logo.png'],
  [
   'diff --git a/a.bin b/b.bin\nsimilarity index 90%\nrename from a.bin\nrename to b.bin\nindex 5626abf..814f4a4 100644\nBinary files a/a.bin and b/b.bin differ\n',
   'b.bin'
  ],
  ['diff --git a/a.bin b/a.bin\nindex ' + one + '..' + two + ' 100644\nGIT binary patch\nliteral 3\nKcmZ\n\nliteral 0\nHcmV?d00001\n\n', 'a.bin'],
  // Whatever else Git may say about a file instead of its text.
  ['diff --git a/a.dat b/a.dat\nindex 5626abf..814f4a4 100644\n', 'a.dat'],
  ['diff --git a/a.dat b/a.dat\nindex 5626abf..814f4a4 100644\nFiles a/a.dat and b/a.dat are different\n', 'a.dat'],
  // Another repository inside this one. Only the name of its version is in the change.
  ['diff --git a/lib b/lib\nnew file mode 160000\nindex 0000000..aaaaaaa\n--- /dev/null\n+++ b/lib\n@@ -0,0 +1 @@\n+Subproject commit ' + one + '\n', 'lib'],
  [
   'diff --git a/lib b/lib\nindex aaaaaaa..bbbbbbb 160000\n--- a/lib\n+++ b/lib\n@@ -1 +1 @@\n-Subproject commit ' + one + '\n+Subproject commit ' + two + '\n',
   'lib'
  ],
  // A large file of Git LFS. The change holds only its number and its size.
  [
   section('model.glb').replace(
    ' one\n+two\n',
    ' version https://git-lfs.github.com/spec/v1\n-oid sha256:' + 'c'.repeat(64) + '\n-size 5\n+oid sha256:' + 'd'.repeat(64) + '\n+size 6\n'
   ),
   'model.glb'
  ]
 ]
 for (const [text, name] of forms) {
  assert.deepEqual(remotePatch(shown + text), {patch: shown + text, truncated: false, hidden: [], unreadable: [name]}, text)
 }
 const many = Array.from({length: 60}, (_, i) => forms[1][0].replaceAll('logo', 'logo' + i)).join('')
 assert.equal(remotePatch(many).unreadable.length, 50)
})

test('a change without any lines is still complete when there is nothing more to it', () => {
 for (const text of [
  'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n',
  'diff --git a/a.txt b/b.txt\nsimilarity index 100%\nrename from a.txt\nrename to b.txt\n',
  'diff --git a/a.txt b/b.txt\nold mode 100644\nnew mode 100755\nsimilarity index 100%\ncopy from a.txt\ncopy to b.txt\n',
  'diff --git a/empty b/empty\nnew file mode 100644\nindex 0000000..e69de29\n',
  'diff --git a/empty b/empty\ndeleted file mode 100644\nindex e69de29bb2d1d6434b8b29ae775ad8c2e48c5391..0000000000000000000000000000000000000000\n',
  // The same words inside a text are only text.
  section('notes.md', '+Binary files a/x and b/x differ\n+GIT binary patch\n+Subproject commit ' + 'a'.repeat(40) + '\n+index 5626abf..814f4a4 160000\n')
 ])
  assert.deepEqual(remotePatch(text), {patch: text, truncated: false, hidden: [], unreadable: []}, text)
})

test('text inside a file cannot start a new section', () => {
 // Only a line feed ends a line in Git. Other line breaks belong to the content.
 for (const end of ['\r', '\u2028', '\u2029']) {
  const trick = section('.env', '+x' + end + 'diff --git a/open.txt b/open.txt\n+PASSWORD=hunter2\n')
  assert.deepEqual(remotePatch(trick), {patch: '', truncated: false, hidden: ['.env'], unreadable: []})
 }
 // Content always starts with a sign or a space, so a header inside a file is no header.
 const quoted = section('notes.md', '+diff --git a/.env b/.env\n')
 assert.deepEqual(remotePatch(quoted), {patch: quoted, truncated: false, hidden: [], unreadable: []})
})

test('a patch above the limit ends at a file boundary, and private files after the cut are still listed', () => {
 const half = section('a.ts', '+' + 'x'.repeat(PATCH_LIMIT / 2) + '\n')
 const result = remotePatch(half + half.replaceAll('a.ts', 'b.ts') + section('c.ts') + section('.env'))
 assert.deepEqual(result, {patch: half, truncated: true, hidden: ['.env'], unreadable: []})
 // The largest patch that still fits is complete.
 const head = section('a.ts', '+\n')
 const fits = section('a.ts', '+' + 'x'.repeat(PATCH_LIMIT - head.length) + '\n')
 assert.equal(fits.length, PATCH_LIMIT)
 assert.deepEqual(remotePatch(fits), {patch: fits, truncated: false, hidden: [], unreadable: []})
})

test('a patch Git itself cut, or one with text no file claims, is never complete', () => {
 const patch = section('a.ts')
 const marker = '\n[Diff truncated. Inspect the remaining files in Git.]\n'
 assert.deepEqual(remotePatch(patch + marker), {patch, truncated: true, hidden: [], unreadable: []})
 assert.deepEqual(remotePatch('* Unmerged path .env\n' + patch), {patch, truncated: true, hidden: [], unreadable: []})
 assert.deepEqual(remotePatch('diff --cc .env\n++hunter2\n'), {patch: '', truncated: true, hidden: [], unreadable: []})
})

test('a run shows the facts of its result and nothing of where or how it ran', () => {
 const saved = {
  id: 'run-1',
  task: 'task-1',
  status: 'Awaiting approval',
  mode: 'manual',
  role: 'Builder',
  model: 'gpt-6.3-astra',
  checkStatus: 'passed',
  reviewStatus: '',
  candidate,
  files: 'src/app.ts\n"gr\\303\\266\\303\\237e.txt"',
  conflicts: ['src/old.ts'],
  warning: 'Candidate retained at C:\\Users\\someone\\worktrees\\1. Inspect it.',
  result: 'Done.\nSee C:\\Users\\someone\\notes.md\nTOKEN=abcdef123456',
  checkOutput: 'line one\n12 passed\n',
  dir: 'C:\\Users\\someone\\worktrees\\1',
  prompt: 'private prompt',
  report: 'private report',
  threadId: 'thread-9',
  diffText: 'private diff',
  setupLog: 'private setup'
 }
 assert.deepEqual(remoteRun(saved), {
  id: 'run-1',
  task: 'task-1',
  status: 'Awaiting approval',
  mode: 'manual',
  role: 'Builder',
  model: 'gpt-6.3-astra',
  checkStatus: 'passed',
  reviewStatus: '',
  browserStatus: '',
  candidate,
  files: ['src/app.ts', 'größe.txt'],
  conflicts: ['src/old.ts'],
  warning: 'Candidate retained at [path] Inspect it.',
  result: 'Done.\nSee [path]\nTOKEN=[redacted]',
  checkTail: 'line one\n12 passed',
  selfChecks: [],
  pictures: []
 })
})

test('long texts are cut where it matters: the start of a result, the end of a check', () => {
 const lines = Array.from({length: 2000}, (_, i) => 'line ' + i).join('\n')
 const {result, checkTail} = remoteRun({id: 'r', result: lines, checkOutput: lines})
 assert.ok(result.length <= 4000 && checkTail.length <= 4000)
 assert.ok(result.startsWith('line 0\nline 1\n') && result.endsWith('…'), result.slice(-30))
 assert.ok(checkTail.startsWith('…') && checkTail.endsWith('line 1998\nline 1999'), checkTail.slice(0, 30))
 // A key cut in half would no longer look like one.
 const key = 'sk-' + 'a1'.repeat(40)
 for (let pad = 3900; pad < 4010; pad += 7) {
  assert.doesNotMatch(remoteRun({id: 'r', result: 'x '.repeat(pad / 2) + key}).result, /a1a1/)
  assert.doesNotMatch(remoteRun({id: 'r', checkOutput: key + ' y'.repeat(pad / 2)}).checkTail, /a1a1/)
 }
})

test('self checks and pictures keep only what has the expected form', () => {
 const check = (i: number) => ({name: 'Unit tests ' + i, ok: i % 2 === 0, seconds: 3, at: 1000 + i})
 const pair = {page: '/start', width: 390, scheme: 'dark', before: 'before-1.jpg', after: 'after-1.jpg', changed: true}
 const run = remoteRun({
  id: 'r',
  browserStatus: 'failed',
  selfChecks: [...Array.from({length: 60}, (_, i) => ({...check(i), output: 'private output'})), {name: 5}, null],
  pictures: [
   {...pair, file: 'C:\\private'},
   {...pair, before: '../before-1.jpg', after: 'after-1.png'},
   {...pair, moving: true},
   {...pair, moving: 'C:\\private'},
   {page: '/broken', width: 1280, scheme: 'light', changed: false, error: 'Failed in C:\\Users\\someone'},
   {...pair, width: 'wide'},
   'x'
  ]
 })
 assert.equal(run.browserStatus, 'failed')
 assert.deepEqual(
  run.selfChecks,
  Array.from({length: 50}, (_, i) => check(i + 10))
 )
 assert.deepEqual(run.pictures, [
  pair,
  {page: '/start', width: 390, scheme: 'dark', changed: true},
  {...pair, moving: true},
  pair,
  {page: '/broken', width: 1280, scheme: 'light', changed: false, error: 'Failed in [path]'}
 ])
})

test('a run saved by an older or damaged Nexus still has every field', () => {
 const empty = {task: '', status: '', mode: '', role: '', model: '', checkStatus: '', reviewStatus: '', browserStatus: '', candidate: ''}
 const lists = {files: [], conflicts: [], warning: '', result: '', checkTail: '', selfChecks: [], pictures: []}
 assert.deepEqual(remoteRun({id: 'r'}), {id: 'r', ...empty, ...lists})
 const damaged = {
  id: 'r',
  candidate: 'HEAD',
  files: 7,
  conflicts: 'x',
  result: {},
  checkOutput: 3,
  selfChecks: 'x',
  pictures: {},
  model: ['x'],
  browserStatus: 'odd value!'
 }
 assert.deepEqual(remoteRun(damaged), {id: 'r', ...empty, ...lists})
})

test('the largest possible answer stays below the 2,000,000 characters the website accepts', () => {
 // Every control character takes six characters in the answer.
 const worst = '\u0001'.repeat(5000)
 const name = '\u0001'.repeat(400)
 const run = remoteRun({
  id: 'r',
  result: worst,
  warning: worst,
  checkOutput: worst,
  files: Array.from({length: 5000}, () => name).join('\n'),
  conflicts: Array.from({length: 5000}, () => name),
  selfChecks: Array.from({length: 500}, () => ({name, ok: true, seconds: 1, at: 1})),
  pictures: Array.from({length: 500}, () => ({page: name, width: 1, scheme: 'light', changed: true, error: worst}))
 })
 const many = Array.from({length: 2000}, (_, i) => section('f' + i + '.txt', '+' + '\u0001'.repeat(300) + '\n')).join('')
 const cut = remotePatch(many + Array.from({length: 5000}, () => section('.env' + name)).join(''))
 assert.equal(cut.truncated, true)
 assert.ok(JSON.stringify({ok: true, data: {run, ...cut}}).length < 2_000_000)
 // Ordinary text of the full size is not cut any earlier.
 const line = '+\t\tconst value = "text"\n'
 const plain = section('a.ts', line.repeat(Math.floor((PATCH_LIMIT - 200) / line.length)))
 assert.equal(remotePatch(plain).truncated, false)
})
