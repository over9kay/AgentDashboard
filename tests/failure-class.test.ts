import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
 AUTOMATIC_CEILING,
 classifyFailure,
 nextRecovery,
 OWNER_STOPS,
 redactSecrets,
 redactSummary,
 resumePlan,
 SUMMARY_LIMIT,
 type Failure,
 type FailureInput,
 type ReconcileState,
 type ResumeInput
} from '../engine/coordinator/failure-class.ts'

const now = 1_000_000,
 stallMs = 60_000
const base = {now, stallMs}
const ids = (f: Failure | null) => f?.recovery.map(r => r.id)

test('classifies each failure kind from observed signals only', () => {
 const cases: {name: string; input: FailureInput; kind: string; recovery: string[]; summary?: RegExp}[] = [
  {
   name: 'interrupted flag',
   input: {...base, interrupted: true, status: 'Failed'},
   kind: 'interrupted',
   recovery: ['resume', 'retry', 'inspect'],
   summary: /interrupted/
  },
  {name: 'interrupted status', input: {...base, status: 'Interrupted'}, kind: 'interrupted', recovery: ['resume', 'retry', 'inspect']},
  {
   name: 'approval denied',
   input: {...base, approvalDenied: true, status: 'Failed'},
   kind: 'permission',
   recovery: ['request-approval', 'inspect'],
   summary: /permission or approval was denied/
  },
  {
   name: 'claude permission denial',
   input: {...base, status: 'Failed', error: 'Claude Code was denied a required permission. Review the assignment locally.'},
   kind: 'permission',
   recovery: ['request-approval', 'inspect']
  },
  {
   name: 'expired approval',
   input: {...base, status: 'Failed', error: 'Approval expired and was declined'},
   kind: 'permission',
   recovery: ['request-approval', 'inspect']
  },
  {
   name: 'failed verification',
   input: {
    ...base,
    status: 'Needs review',
    verification: {passed: false, reason: 'Checks failed. Review the suite, installed tools and dependencies, or assign a repair task.'}
   },
   kind: 'verification',
   recovery: ['rerun-checks', 'inspect'],
   summary: /^Verification failed: Checks failed\.$/
  },
  {
   name: 'verification without reason',
   input: {...base, verification: {passed: false}},
   kind: 'verification',
   recovery: ['rerun-checks', 'inspect'],
   summary: /without a reported reason/
  },
  {
   name: 'rate limit',
   input: {...base, status: 'Failed', error: '429 Too Many Requests: rate limit exceeded'},
   kind: 'provider',
   recovery: ['retry', 'inspect'],
   summary: /rate limit/
  },
  {
   name: 'overload',
   input: {...base, status: 'Failed', error: 'overloaded_error: Overloaded'},
   kind: 'provider',
   recovery: ['retry', 'inspect'],
   summary: /overloaded/
  },
  {
   name: 'authentication',
   input: {...base, status: 'Failed', error: 'authentication_error: invalid x-api-key'},
   kind: 'provider',
   recovery: ['inspect', 'retry'],
   summary: /authentication/
  },
  {
   name: 'model unavailable',
   input: {...base, status: 'Failed', error: 'not_found_error: model: claude-unknown'},
   kind: 'provider',
   recovery: ['inspect', 'retry'],
   summary: /model is unavailable/
  },
  {
   name: 'stall by elapsed time',
   input: {...base, status: 'Running', lastEventAt: now - stallMs - 1},
   kind: 'stall',
   recovery: ['resume', 'retry', 'inspect'],
   summary: /No agent activity/
  },
  {
   name: 'stall by stop reason',
   input: {...base, status: 'Stopped', error: 'No agent activity within stall limit'},
   kind: 'stall',
   recovery: ['resume', 'retry', 'inspect'],
   summary: /stall limit/
  },
  {
   name: 'unrecognised error',
   input: {...base, status: 'Failed', error: 'Something odd happened'},
   kind: 'unknown',
   recovery: ['inspect', 'retry'],
   summary: /could not be classified/
  },
  {
   name: 'network errors are not guessed as provider',
   input: {...base, status: 'Failed', error: 'connection reset'},
   kind: 'unknown',
   recovery: ['inspect', 'retry']
  },
  {name: 'runtime limit', input: {...base, status: 'Stopped', error: 'Runtime limit reached'}, kind: 'unknown', recovery: ['inspect', 'retry']},
  {name: 'non-zero exit only', input: {...base, exitCode: 2}, kind: 'unknown', recovery: ['inspect', 'retry'], summary: /exit code 2/},
  {name: 'failed status only', input: {...base, status: 'Blocked'}, kind: 'unknown', recovery: ['inspect', 'retry']}
 ]
 for (const c of cases) {
  const f = classifyFailure(c.input)
  assert.ok(f, c.name)
  assert.equal(f.kind, c.kind, c.name)
  assert.deepEqual(ids(f), c.recovery, c.name)
  assert.equal(f.at, now, c.name)
  if (c.summary) assert.match(f.summary, c.summary, c.name)
  assert.match(f.summary, /^[^\n\r]+[.…]$/, c.name)
  assert.ok(f.summary.length <= SUMMARY_LIMIT, c.name)
  assert.deepEqual(classifyFailure(c.input), f, c.name + ' is deterministic')
 }
 const kinds = new Set(cases.map(c => c.kind))
 assert.deepEqual([...kinds].sort(), ['interrupted', 'permission', 'provider', 'stall', 'unknown', 'verification'])
})

test('provider failures use distinct wording and never echo raw diagnostics', () => {
 const errors = ['rate_limit_error from kay@example.com', 'overloaded_error 529', '401 Unauthorized', 'model claude-x does not exist']
 const summaries = errors.map(error => classifyFailure({...base, status: 'Failed', error}))
 assert.ok(summaries.every((f): f is Failure => f?.kind === 'provider'))
 assert.equal(new Set(summaries.map(f => f.summary)).size, 4)
 assert.ok(summaries.every(f => !/kay|example|claude-x|529|401/.test(f.summary)))
})

test('status codes count only in an HTTP or provider context', () => {
 const cases: {error: string; kind: string; summary?: RegExp}[] = [
  {error: 'Request failed with status code 429', kind: 'provider', summary: /rate limit/},
  {error: 'HTTP 503 from upstream', kind: 'provider', summary: /overloaded/},
  {error: 'HTTP/1.1 529', kind: 'provider', summary: /overloaded/},
  {error: 'API Error: 401', kind: 'provider', summary: /authentication/},
  {error: 'response {"status":403}', kind: 'provider', summary: /authentication/},
  {error: 'Build failed: 429 tests passed', kind: 'unknown'},
  {error: 'Processed 503 files, 401 skipped and 529 cached', kind: 'unknown'},
  {error: 'Exited after 403 seconds', kind: 'unknown'}
 ]
 for (const c of cases) {
  const f = classifyFailure({...base, status: 'Failed', error: c.error, attempts: 1})!
  assert.equal(f.kind, c.kind, c.error)
  if (c.summary) assert.match(f.summary, c.summary, c.error)
  if (c.kind === 'unknown') assert.equal(nextRecovery(f, {maxAutomatic: 5})?.automatic, false, c.error)
 }
})

test('fixed precedence resolves combined signals deterministically', () => {
 assert.equal(classifyFailure({...base, interrupted: true, approvalDenied: true, verification: {passed: false}})?.kind, 'interrupted')
 assert.equal(classifyFailure({...base, approvalDenied: true, verification: {passed: false}})?.kind, 'permission')
 assert.equal(classifyFailure({...base, status: 'Failed', error: 'rate limit', verification: {passed: false}})?.kind, 'verification')
 assert.equal(classifyFailure({...base, status: 'Failed', error: 'rate limit', verification: {passed: true}})?.kind, 'provider')
})

test('denial evidence takes precedence over transient and provider wording and is never automatic', () => {
 const cases: {name: string; input: FailureInput; summary: RegExp}[] = [
  {
   name: 'network timeout and Windows denial',
   input: {...base, status: 'Failed', error: 'Request timed out after a network error. Access is denied.'},
   summary: /sandbox or permission check/
  },
  {
   name: 'rate limit and sandbox denial',
   input: {...base, status: 'Failed', error: '429 Too Many Requests: rate limit exceeded. Sandbox denied the write.'},
   summary: /sandbox or permission check/
  },
  {
   name: 'overload and EACCES',
   input: {...base, status: 'Failed', error: 'overloaded_error: Overloaded. EACCES: open failed'},
   summary: /sandbox or permission check/
  },
  {
   name: 'service unavailable and EPERM',
   input: {...base, status: 'Failed', error: 'HTTP 503 service unavailable; EPERM: operation not permitted'},
   summary: /sandbox or permission check/
  },
  {
   name: 'denied by the sandbox after a connection reset',
   input: {...base, status: 'Failed', error: 'connection reset, then blocked by the sandbox'},
   summary: /sandbox or permission check/
  },
  {
   name: 'approval denied with transient text',
   input: {...base, status: 'Failed', approvalDenied: true, error: 'rate limit exceeded after connection reset'},
   summary: /permission or approval was denied/
  }
 ]
 for (const c of cases)
  for (const attempts of [0, 1, 2]) {
   const f = classifyFailure({...c.input, attempts})!
   assert.equal(f.kind, 'permission', c.name)
   assert.deepEqual(ids(f), ['request-approval', 'inspect'], c.name)
   assert.match(f.summary, c.summary, c.name)
   assert.ok(
    f.recovery.every(r => !r.automatic),
    c.name
   )
   for (const maxAutomatic of [1, 5, 100]) {
    const r = nextRecovery(f, {maxAutomatic})
    assert.equal(r?.id, 'request-approval', c.name)
    assert.equal(r?.automatic, false, c.name)
   }
   assert.deepEqual(classifyFailure({...c.input, attempts}), f, c.name + ' is deterministic')
  }
 // Provider account and model access wording stays provider, including the rewritten Claude Code diagnostics.
 const provider: [string, RegExp][] = [
  ['authentication_error: invalid x-api-key', /^The provider rejected authentication or account access for this run\.$/],
  ['API Error: 401', /^The provider rejected authentication/],
  ['response {"status":403}', /^The provider rejected authentication/],
  ['403 forbidden', /^The provider rejected authentication/],
  ['Access denied for this API key', /^The provider rejected authentication/],
  [
   'Claude Code was denied access to Claude Opus. Confirm your Claude plan or organization allows Claude Opus, sign in again with the native Claude Code CLI, then retry. Nexus never falls back to another model.',
   /^The provider rejected authentication/
  ],
  ['not_found_error: model: claude-unknown', /^The selected model is unavailable to this provider account or installation\.$/],
  [
   'Claude Opus is unavailable to this Claude Code installation or account. Update the native Claude Code CLI, confirm model access or choose another model in Nexus. Nexus never falls back to another model.',
   /^The selected model is unavailable/
  ]
 ]
 for (const [error, summary] of provider) {
  const f = classifyFailure({...base, status: 'Failed', error, attempts: 1})!
  assert.equal(f.kind, 'provider', error)
  assert.match(f.summary, summary, error)
  assert.deepEqual(ids(f), ['inspect', 'retry'], error)
  assert.deepEqual(nextRecovery(f, {maxAutomatic: 5}), {id: 'inspect', label: 'Inspect the run output', automatic: false}, error)
 }
 // Pure transient text is unchanged.
 const transient = classifyFailure({...base, status: 'Failed', error: '429 Too Many Requests: rate limit exceeded', attempts: 1})!
 assert.equal(transient.kind, 'provider')
 assert.deepEqual(ids(transient), ['retry', 'inspect'])
 assert.equal(nextRecovery(transient, {maxAutomatic: 3})?.automatic, true)
 assert.equal(classifyFailure({...base, status: 'Failed', error: 'Request timed out after a network error'})?.kind, 'unknown')
})

test('returns null when nothing failed', () => {
 const cases: FailureInput[] = [
  {...base},
  {...base, status: 'Succeeded', exitCode: 0},
  {...base, status: 'Succeeded', lastEventAt: 0},
  {...base, status: 'Running', lastEventAt: now - 1000},
  {...base, status: 'Awaiting approval', exitCode: null, verification: {passed: true}},
  {...base, status: 'Retrying'}
 ]
 for (const c of cases) assert.equal(classifyFailure(c), null, JSON.stringify(c))
})

test('stall threshold is strictly exceeded and only applies to live runs', () => {
 const cases: {input: FailureInput; kind: string | null}[] = [
  {input: {...base, status: 'Running', lastEventAt: now - stallMs + 1}, kind: null},
  {input: {...base, status: 'Running', lastEventAt: now - stallMs}, kind: null},
  {input: {...base, status: 'Running', lastEventAt: now - stallMs - 1}, kind: 'stall'},
  {input: {...base, lastEventAt: now - stallMs - 1}, kind: 'stall'},
  {input: {...base, status: 'Running', lastEventAt: now + 5000}, kind: null},
  {input: {now, stallMs: 0, status: 'Running', lastEventAt: 0}, kind: null},
  {input: {now, stallMs: Number.NaN, status: 'Running', lastEventAt: 0}, kind: null},
  {input: {...base, status: 'Failed', lastEventAt: 0}, kind: 'unknown'},
  {input: {...base, status: 'Succeeded', lastEventAt: 0}, kind: null}
 ]
 for (const c of cases) assert.equal(classifyFailure(c.input)?.kind ?? null, c.kind, JSON.stringify(c.input))
 assert.match(classifyFailure({...base, status: 'Running', lastEventAt: now - 10 * 60_000})!.summary, /10 minutes/)
})

test('automatic recovery stays within the attempt limit and hard ceiling', () => {
 const interrupted = (attempts: number) => classifyFailure({...base, interrupted: true, attempts})!
 const cases: {failure: Failure; max: number; id: string; automatic: boolean}[] = [
  {failure: interrupted(0), max: 1, id: 'resume', automatic: true},
  {failure: interrupted(1), max: 1, id: 'resume', automatic: true},
  {failure: interrupted(2), max: 1, id: 'resume', automatic: false},
  {failure: interrupted(1), max: 0, id: 'resume', automatic: false},
  {failure: interrupted(1), max: -3, id: 'resume', automatic: false},
  {failure: interrupted(1), max: Number.NaN, id: 'resume', automatic: false},
  {failure: interrupted(5), max: 99, id: 'resume', automatic: true},
  {failure: interrupted(6), max: 99, id: 'resume', automatic: false},
  {failure: classifyFailure({...base, status: 'Failed', error: 'rate limit', attempts: 1})!, max: 2, id: 'retry', automatic: true},
  {failure: classifyFailure({...base, status: 'Failed', error: 'rate limit', attempts: 3})!, max: 2, id: 'retry', automatic: false},
  {failure: classifyFailure({...base, status: 'Running', lastEventAt: 0, attempts: 1})!, max: 1, id: 'resume', automatic: true},
  {failure: classifyFailure({...base, status: 'Failed', error: 'invalid api key', attempts: 1})!, max: 3, id: 'inspect', automatic: false},
  {failure: classifyFailure({...base, status: 'Failed', error: 'boom', attempts: 1})!, max: 3, id: 'inspect', automatic: false}
 ]
 for (const c of cases) {
  const r = nextRecovery(c.failure, {maxAutomatic: c.max})
  const label = c.failure.kind + ' attempts ' + c.failure.attempts + ' max ' + c.max
  assert.equal(r?.id, c.id, label)
  assert.equal(r?.automatic, c.automatic, label)
 }
 assert.equal(nextRecovery({kind: 'unknown', summary: '', at: 0, attempts: 0, recovery: []}, {maxAutomatic: 3}), null)
})

test('verification and permission failures are never automatic', () => {
 const failures = [
  classifyFailure({...base, verification: {passed: false, reason: 'Checks failed.'}})!,
  classifyFailure({...base, approvalDenied: true})!,
  classifyFailure({...base, status: 'Failed', error: 'Permission denied'})!
 ]
 for (const f of failures) {
  assert.ok(
   f.recovery.every(r => !r.automatic),
   f.kind
  )
  for (const attempts of [0, 1, 2])
   for (const maxAutomatic of [0, 1, 5, 100]) {
    const r = nextRecovery({...f, attempts}, {maxAutomatic})
    assert.equal(r?.automatic, false, f.kind)
    assert.equal(r?.id, f.kind === 'verification' ? 'rerun-checks' : 'request-approval')
   }
 }
 assert.deepEqual(ids(failures[0]), ['rerun-checks', 'inspect'])
 // A tampered list cannot make these kinds automatic.
 const forged: Failure = {kind: 'verification', summary: 'x', at: 0, attempts: 0, recovery: [{id: 'retry', label: 'x', automatic: true}]}
 assert.equal(nextRecovery(forged, {maxAutomatic: 5})?.automatic, false)
 assert.equal(nextRecovery({...forged, kind: 'permission'}, {maxAutomatic: 5})?.automatic, false)
 // Only retry and resume can ever be automatic.
 const unsafe: Failure = {kind: 'unknown', summary: 'x', at: 0, attempts: 0, recovery: [{id: 'inspect', label: 'x', automatic: true}]}
 assert.equal(nextRecovery(unsafe, {maxAutomatic: 5})?.automatic, false)
})

test('recovery lists are bounded, preserve work and never imply unsafe actions', () => {
 const inputs: FailureInput[] = [
  {...base, interrupted: true},
  {...base, approvalDenied: true},
  {...base, verification: {passed: false}},
  {...base, status: 'Failed', error: 'rate limit'},
  {...base, status: 'Failed', error: 'overloaded'},
  {...base, status: 'Failed', error: '403 forbidden'},
  {...base, status: 'Failed', error: 'unknown model'},
  {...base, status: 'Running', lastEventAt: 0},
  {...base, status: 'Failed'}
 ]
 const allowed = new Set(['retry', 'resume', 'request-approval', 'rerun-checks', 'inspect'])
 for (const input of inputs) {
  const f = classifyFailure(input)!
  assert.ok(f.recovery.length >= 1 && f.recovery.length <= 3, f.kind)
  assert.equal(f.recovery.filter(r => r.automatic).length <= 1, true, f.kind)
  for (const r of f.recovery) {
   assert.ok(allowed.has(r.id), r.id)
   assert.doesNotMatch(r.label, /model|effort|merge|delet|plan|worktree/i)
   if (r.automatic) assert.ok(r.id === 'retry' || r.id === 'resume')
  }
  const list = ids(f)!
  if (list.includes('resume') && list.includes('retry')) assert.ok(list.indexOf('resume') < list.indexOf('retry'), f.kind)
 }
 const interrupted = ids(classifyFailure({...base, interrupted: true}))!
 assert.equal(interrupted[0], 'resume')
})

test('redacts paths, home directories, tokens, keys and e-mail addresses', () => {
 const cases: {text: string; hidden: string[]}[] = [
  {text: 'Failed in C:\\Users\\Kay\\repo\\file.ts today', hidden: ['Users', 'Kay', 'repo']},
  {text: 'Failed in C:/Users/kay/repo now', hidden: ['kay', 'repo']},
  {text: 'Share \\\\fileserver\\home\\kay\\x is offline', hidden: ['fileserver', 'kay']},
  {text: 'Read /home/kay/project/a.ts failed', hidden: ['kay', 'project']},
  {text: 'Read (/Users/kay/x) failed', hidden: ['Users', 'kay']},
  {text: 'Cache ~/secret-dir/x missing', hidden: ['secret-dir']},
  {text: 'Cache %USERPROFILE%\\private\\x missing', hidden: ['USERPROFILE', 'private']},
  {text: 'Cache $HOME/private/x missing', hidden: ['HOME', 'private']},
  {text: 'Authorization: Bearer abc.DEF-123_xyz rejected', hidden: ['abc.DEF-123_xyz']},
  {text: 'header bearer eyJhbGciOiJI.eyJzdWIiOiIx.sig', hidden: ['eyJhbGciOiJI']},
  {text: 'key sk-ant-api03-AbCdEfGh12345678 rejected', hidden: ['AbCdEfGh', 'sk-ant']},
  {text: 'token ghp_' + 'a1'.repeat(18) + ' rejected', hidden: ['ghp_']},
  {text: 'config api_key=SuperSecret123 and password: hunter2', hidden: ['SuperSecret123', 'hunter2']},
  {text: 'aws AKIAABCDEFGHIJKLMNOP leaked', hidden: ['AKIAABCDEFGHIJKLMNOP']},
  {text: 'opaque 0123456789abcdef0123456789abcdef01 value', hidden: ['0123456789abcdef']},
  {text: 'mail kay.h@example.com now', hidden: ['kay.h', 'example.com', '@']}
 ]
 for (const c of cases) {
  const out = redactSummary(c.text)
  for (const h of c.hidden) assert.ok(!out.includes(h), c.text + ' -> ' + out)
  assert.match(out, /\[(?:path|token|key|redacted|email)\]/, c.text)
 }
 // Exact outputs: paths cannot hide behind backticks, angle brackets, file:// URLs, spaces or JSON quoting.
 const exact: [string, string][] = [
  ['Cannot read `/home/kay/repo/x` now', 'Cannot read `[path]` now'],
  ['Open file:///home/kay/repo/a.ts now', 'Open [path] now'],
  ['See <file:///C:/Users/Kay%20Smith/x> for details', 'See <[path]> for details'],
  ['Link </Users/kay/x> broken', 'Link <[path]> broken'],
  ['Open C:\\Users\\Kay Smith\\repo\\x.ts failed', 'Open [path] failed'],
  ['Open `C:\\Users\\Kay Smith\\My Documents\\x.ts` failed', 'Open `[path]` failed'],
  ['Share \\\\fs\\home\\Kay Smith\\x is offline', 'Share [path] is offline'],
  ['{"cwd":"/home/kay/repo","file":"C:\\\\Users\\\\Kay Smith\\\\x.ts"}', '{"cwd":"[path]","file":"[path]"}'],
  ['{"cwd":"\\/home\\/kay\\/repo"}', '{"cwd":"[path]"}'],
  ['cwd=/home/kay/x and path:/Users/kay/y', 'cwd=[path] and path:[path]'],
  ['Cache `~/secret-dir/x` missing', 'Cache `[path]` missing']
 ]
 for (const [text, expected] of exact) {
  const out = redactSummary(text)
  assert.equal(out, expected, text)
  assert.doesNotMatch(out, /kay|Kay|Smith|Users|home|repo|secret-dir/, text)
 }
 for (const plain of [
  'Checks failed and/or timed out after 5/10 runs.',
  'See https://example.com/docs for help.',
  'Docs at http://localhost:3000/api/v1 are fine.',
  'Edit src/app/main.ts and ./lib/x.ts then ../y.ts.'
 ])
  assert.equal(redactSummary(plain), plain)
 const leaked = classifyFailure({...base, verification: {passed: false, reason: 'Cannot read `/home/kay/repo/x` or file:///Users/kay/y'}})!
 assert.doesNotMatch(leaked.summary, /kay|home|Users|repo/, leaked.summary)
 const f = classifyFailure({...base, verification: {passed: false, reason: 'Check failed in C:\\Users\\Kay\\repo for kay@example.com'}})!
 assert.ok(!/Kay|kay@|Users/.test(f.summary), f.summary)
})

test('redactSecrets hides the same secrets but keeps paths, line breaks and length', () => {
 const secrets = [
  ['Authorization: Bearer abc.DEF-123_xyz rejected', 'abc.DEF-123_xyz'],
  ['header bearer eyJhbGciOiJI.eyJzdWIiOiIx.sig', 'eyJhbGciOiJI'],
  ['key sk-ant-api03-AbCdEfGh12345678 rejected', 'AbCdEfGh'],
  ['token ghp_' + 'a1'.repeat(18) + ' rejected', 'ghp_'],
  ['config api_key=SuperSecret123 and more', 'SuperSecret123'],
  ['login password: hunter2', 'hunter2'],
  ['aws AKIAABCDEFGHIJKLMNOP leaked', 'AKIAABCDEFGHIJKLMNOP'],
  ['opaque 0123456789abcdef0123456789abcdef01 value', '0123456789abcdef'],
  ['mail kay.h@example.com now', 'kay.h']
 ]
 for (const [text, secret] of secrets) {
  const out = redactSecrets(text)
  assert.ok(!out.includes(secret), out)
  assert.match(out, /\[(?:token|key|redacted|email)\]/, text)
 }
 // The folder of a run ends in its id, which looks like a key but is none.
 const plain = 'npm test\n  in C:\\Orbit\\worktrees\\0b0f3c52-8c1d-4f0e-9a51-2f6c1d7e9b10\n  and /home/kay/repo ' + 'word '.repeat(500)
 assert.equal(redactSecrets(plain), plain)
 assert.match(redactSummary('0b0f3c52-8c1d-4f0e-9a51-2f6c1d7e9b10'), /^\[key\]$/)
})

test('summaries are single lines capped at the limit', () => {
 const long = redactSummary('word '.repeat(500))
 assert.ok(long.length <= SUMMARY_LIMIT)
 assert.ok(long.endsWith('…'))
 assert.equal(redactSummary('a\n\nb\r\n\tc'), 'a b c')
 const f = classifyFailure({...base, verification: {passed: false, reason: 'x'.repeat(1000) + '\nsecond line'}})!
 assert.ok(f.summary.length <= SUMMARY_LIMIT)
 assert.doesNotMatch(f.summary, /[\r\n]/)
 const exact = 'y'.repeat(SUMMARY_LIMIT)
 assert.equal(redactSummary(exact), exact)
 assert.equal(redactSummary(exact + 'y').length, SUMMARY_LIMIT)
})

test('module imports nothing and has no top-level side effects', () => {
 const source = fs.readFileSync(new URL('../engine/coordinator/failure-class.ts', import.meta.url), 'utf8')
 assert.doesNotMatch(source, /^\s*import\b|\brequire\(|\bimport\(/m)
 assert.doesNotMatch(source, /Date\.now|Math\.random|process\.|console\./)
})

const interruptedFailure = classifyFailure({...base, interrupted: true, attempts: 1})!
const stallFailure = classifyFailure({...base, status: 'Running', lastEventAt: 0, attempts: 1})!
const plan: ResumeInput = {
 enabled: true,
 state: 'work-pending',
 failure: interruptedFailure,
 attempts: 1,
 retries: 3,
 limit: 3,
 conflicts: false
}

test('owner stops are a frozen fixed list', () => {
 assert.deepEqual([...OWNER_STOPS], ['Stopped by operator', 'Verification cancelled'])
 assert.ok(Object.isFrozen(OWNER_STOPS))
})

test('resumePlan resumes pending work automatically only for interrupted or stalled runs', () => {
 assert.deepEqual(resumePlan(plan), {automatic: true, action: 'resume', reason: 'The interrupted work can resume automatically.'})
 assert.deepEqual(resumePlan({...plan, state: 'integration-pending'}), {
  automatic: true,
  action: 'retry-merge',
  reason: 'The pending integration can be retried automatically.'
 })
 assert.equal(resumePlan({...plan, failure: stallFailure}).automatic, true)
 assert.equal(resumePlan({...plan, failure: stallFailure, state: 'integration-pending'}).action, 'retry-merge')
 assert.equal(resumePlan({...plan, stop: 'Runtime limit reached'}).automatic, true)
 assert.equal(resumePlan({...plan, stop: 'stopped by operator'}).automatic, true)
})

test('resumePlan stays inside min(retries, limit, AUTOMATIC_CEILING)', () => {
 for (const retries of [0, 1, 2, 4, 9])
  for (const limit of [0, 1, 3, 5, 99])
   for (const attempts of [0, 1, 2, 3, 4, 5, 6, 7, 10])
    for (const state of ['work-pending', 'integration-pending'] as const) {
     const max = Math.min(retries, limit, AUTOMATIC_CEILING)
     const expected = Math.max(0, attempts - 1) < max
     const r = resumePlan({...plan, state, retries, limit, attempts})
     assert.equal(r.automatic, expected, JSON.stringify({state, retries, limit, attempts}))
     assert.equal(r.action, state === 'work-pending' ? 'resume' : 'retry-merge')
     if (!expected) assert.equal(r.reason, 'The automatic resume limit has been reached.')
    }
 // The ceiling holds whatever the caller allows.
 assert.equal(resumePlan({...plan, retries: 99, limit: 99, attempts: AUTOMATIC_CEILING}).automatic, true)
 assert.equal(resumePlan({...plan, retries: 99, limit: 99, attempts: AUTOMATIC_CEILING + 1}).automatic, false)
 assert.equal(resumePlan({...plan, retries: 2, limit: 99, attempts: 3}).automatic, false)
 assert.equal(resumePlan({...plan, retries: 99, limit: 2, attempts: 3}).automatic, false)
 for (const bad of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
  assert.equal(resumePlan({...plan, retries: bad}).automatic, false, String(bad))
  assert.equal(resumePlan({...plan, limit: bad}).automatic, false, String(bad))
 }
 // A bad usage counter counts as exhausted, never as zero attempts used.
 for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined, null, '9', '0', {}]) {
  for (const state of ['work-pending', 'integration-pending'] as const) {
   const input: ResumeInput = {...plan, state, retries: 99, limit: 99}
   Object.assign(input, {attempts: bad})
   const r = resumePlan(input)
   assert.equal(r.automatic, false, String(bad))
   assert.equal(r.reason, 'The automatic resume limit has been reached.', String(bad))
  }
 }
 // Finite counters still follow the formula, including values below one.
 assert.equal(resumePlan({...plan, attempts: -1}).automatic, true)
 assert.equal(resumePlan({...plan, attempts: 0}).automatic, true)
})

test('resumePlan is never automatic for stops, denials, failed checks, rejected reviews, conflicts or lost work', () => {
 const verification = classifyFailure({...base, verification: {passed: false, reason: 'Checks failed.'}})!
 const rejected = classifyFailure({...base, verification: {passed: false, reason: 'Review rejected the change.'}})!
 const cases: {name: string; input: ResumeInput; reason: RegExp}[] = [
  ...OWNER_STOPS.map(stop => ({name: stop, input: {...plan, stop}, reason: /stopped on purpose/})),
  {name: 'approval denied', input: {...plan, failure: classifyFailure({...base, approvalDenied: true})}, reason: /permission or approval/},
  {
   name: 'sandbox denial',
   input: {...plan, failure: classifyFailure({...base, status: 'Failed', error: 'Permission denied'})},
   reason: /permission or approval/
  },
  {name: 'failed check', input: {...plan, failure: verification}, reason: /Checks or review/},
  {name: 'rejected review', input: {...plan, state: 'integration-pending', failure: rejected}, reason: /Checks or review/},
  {name: 'conflict', input: {...plan, state: 'integration-pending', conflicts: true}, reason: /conflicts/},
  {name: 'lost work', input: {...plan, state: 'lost'}, reason: /could not be found/},
  {name: 'merged', input: {...plan, state: 'merged'}, reason: /already merged/},
  {name: 'merged unrecorded', input: {...plan, state: 'merged-unrecorded'}, reason: /already merged/},
  {name: 'not applicable', input: {...plan, state: 'not-applicable'}, reason: /cannot be resumed/},
  {name: 'provider', input: {...plan, failure: classifyFailure({...base, status: 'Failed', error: 'rate limit'})}, reason: /not safe/},
  {name: 'unclassified', input: {...plan, failure: classifyFailure({...base, status: 'Failed', error: 'boom'})}, reason: /not safe/},
  {name: 'no failure', input: {...plan, failure: null}, reason: /not safe/}
 ]
 for (const c of cases)
  for (const attempts of [0, 1, 2])
   for (const enabled of [true, false]) {
    const r = resumePlan({...c.input, attempts, enabled})
    assert.equal(r.automatic, false, c.name)
    assert.match(r.reason, enabled ? c.reason : /turned off/, c.name)
   }
 const states: ReconcileState[] = ['merged', 'merged-unrecorded', 'lost', 'not-applicable']
 for (const state of states) assert.equal(resumePlan({...plan, state}).action, 'none', state)
})

test('resumePlan with resume disabled is never automatic, matching 3.7', () => {
 for (const state of ['work-pending', 'integration-pending'] as const)
  for (const failure of [interruptedFailure, stallFailure])
   for (const attempts of [0, 1, 2]) {
    const r = resumePlan({...plan, enabled: false, state, failure, attempts, retries: 5, limit: 5})
    assert.equal(r.automatic, false)
    assert.equal(r.reason, 'Automatic resume is turned off for this project.')
   }
})

test('resumePlan reasons come from a fixed table and never repeat input text', () => {
 const reasons = new Set<string>()
 const failures = [
  interruptedFailure,
  stallFailure,
  classifyFailure({...base, approvalDenied: true}),
  classifyFailure({...base, verification: {passed: false, reason: 'secret C:\\Users\\Kay\\x failed.'}}),
  null
 ]
 const states: ReconcileState[] = ['merged', 'merged-unrecorded', 'integration-pending', 'work-pending', 'lost', 'not-applicable']
 for (const state of states)
  for (const failure of failures)
   for (const stop of [undefined, 'Stopped by operator', 'secret-stop /home/kay'])
    for (const conflicts of [false, true])
     for (const attempts of [1, 9]) {
      const r = resumePlan({...plan, state, failure, stop, conflicts, attempts})
      assert.doesNotMatch(r.reason, /secret|kay|Kay|Users|home/)
      assert.match(r.reason, /^[A-Z][^\n\r]+\.$/)
      assert.deepEqual(resumePlan({...plan, state, failure, stop, conflicts, attempts}), r)
      reasons.add(r.reason)
     }
 assert.ok(reasons.size <= 12)
})

test('a long text without spaces is cleaned in a moment, and every address in it is found', () => {
 const started = performance.now()
 // A pattern that reads the rest of the word again at each letter needs over ten minutes for this.
 assert.equal(redactSecrets('x'.repeat(500_000)).length, 500_000)
 redactSecrets('a.b-c_d'.repeat(70_000))
 assert(performance.now() - started < 10_000)
 for (const text of ['kay.smith+test@example.com', 'x.y@example.com.a@b.example.org', 'from:a_b%c@sub.example.co.uk', 'l'.repeat(64) + '@example.com'])
  assert.doesNotMatch(redactSecrets(text), /@/, text)
})
