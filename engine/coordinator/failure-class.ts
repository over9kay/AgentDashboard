// Pure failure classification and bounded recovery for stopped runs.
// Imports nothing and has no side effects. Classification depends only on its input,
// never repeats raw provider diagnostics and answers 'unknown' instead of guessing.

export type FailureKind = 'stall' | 'provider' | 'permission' | 'verification' | 'interrupted' | 'unknown'
export type Recovery = {id: 'retry' | 'resume' | 'request-approval' | 'rerun-checks' | 'inspect'; label: string; automatic: boolean}
export type Failure = {kind: FailureKind; summary: string; at: number; attempts: number; recovery: Recovery[]}
export type FailureInput = {
 status?: string
 exitCode?: number | null
 error?: string
 lastEventAt?: number
 now: number
 stallMs: number
 verification?: {passed: boolean; reason?: string} | null
 approvalDenied?: boolean
 interrupted?: boolean
 attempts?: number
}

export const SUMMARY_LIMIT = 240
// Matches the scheduler's own retry ceiling, so a caller cannot widen automatic recovery further.
export const AUTOMATIC_CEILING = 5

const LABELS: Record<Recovery['id'], string> = {
 retry: 'Retry the attempt',
 resume: 'Resume the preserved attempt',
 'request-approval': 'Request operator approval',
 'rerun-checks': 'Rerun the configured checks',
 inspect: 'Inspect the run output'
}
const option = (id: Recovery['id'], automatic = false): Recovery => ({id, label: LABELS[id], automatic})
// Only these are idempotent and preserve existing work, so only these may ever run without an operator.
const AUTOMATIC_SAFE = new Set<Recovery['id']>(['retry', 'resume'])
const NEVER_AUTOMATIC = new Set<FailureKind>(['verification', 'permission'])

// Provider wording mirrors the diagnostics the runtimes surface. Order is fixed so results are deterministic.
// Bare numbers are never trusted: a status code only counts in an HTTP or provider context.
const STATUS_CODE = /(?:\bstatus(?:[ _-]?code)?|\bhttp(?:\/[\d.]+)?|\bapi error)["']?\s*[:=]?\s*(\d{3})\b/i
const PROVIDER: {pattern: RegExp; codes: number[]; summary: string; transient: boolean}[] = [
 {
  pattern:
   /authentication_(?:error|failed)|permission_error|billing_error|unauthori[sz]ed|invalid api key|forbidden|access denied|denied access|\/login\b|sign in again|not signed in|(?:do|does|did) not have access|don'?t have access/i,
  codes: [401, 403],
  summary: 'The provider rejected authentication or account access for this run.',
  transient: false
 },
 {
  pattern: /rate[ _-]?limit|too many requests|usage limit|quota exceeded/i,
  codes: [429],
  summary: 'The provider rate limit was reached before the run could finish.',
  transient: true
 },
 {
  pattern: /overload|service unavailable|temporarily unavailable|over capacity|internal server error/i,
  codes: [503, 529],
  summary: 'The provider was overloaded or temporarily unavailable during the run.',
  transient: true
 },
 {
  pattern:
   /not_found_error|model_not_found|issue with the selected model|(?:invalid|unknown|unsupported) model|model\b[^.\n]{0,80}\b(?:not found|does not exist|unavailable|not available|not supported)|is unavailable to this/i,
  codes: [],
  summary: 'The selected model is unavailable to this provider account or installation.',
  transient: false
 }
]
// Local sandbox, operating-system and approval denials. Provider account wording ('access denied', 'denied access to',
// 'forbidden', 401/403) stays in PROVIDER; 'Access is denied.' is the Windows operating-system denial.
const PERMISSION =
 /denied a required permission|permission denied|permission_denials|access is denied|approval (?:expired|was declined|was denied|denied)|declined the (?:request|approval)|sandbox (?:exception|denied|denial|blocked|violation)|(?:blocked|denied) by (?:the )?sandbox|operation not permitted|\bEACCES\b|\bEPERM\b/i
const STALL = /no agent activity|stall limit/i
const LIVE = new Set(['', 'Running'])
const FAILED = new Set(['Failed', 'Blocked', 'Stopped', 'Interrupted', 'Needs review'])

const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0)

function duration(ms: number) {
 const s = Math.floor(ms / 1000)
 return s < 120 ? s + ' seconds' : Math.floor(s / 60) + ' minutes'
}
function firstSentence(text: string) {
 const flat = redactSummary(text)
 const m = /^(.*?[.!?])(?:\s|$)/.exec(flat)
 return (m ? m[1] : flat).replace(/[\s.!?:;,]+$/, '')
}
function sentence(text: string) {
 const flat = text.replace(/\s+/g, ' ').trim()
 return redactSummary(/[.!?…]$/.test(flat) ? flat : flat + '.')
}

// E-mail addresses, tokens and keys that a known prefix or name gives away.
function hideSecrets(text: string): string {
 let s = text
 // The part before the @ has at most 64 characters. Without that limit a long word is read again from each of its letters.
 s = s.replace(/[A-Z0-9._%+-]{1,64}@[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.[A-Z]{2,}/gi, '[email]')
 s = s.replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+\/=-]{6,}/g, '$1 [token]')
 s = s.replace(/\bbearer\s+[A-Za-z0-9._~+\/=-]{6,}/gi, 'Bearer [token]')
 s = s.replace(
  /\b((?:x-)?(?:api[_-]?key|access[_-]?key(?:[_-]?id)?|secret[_-]?(?:access[_-]?)?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\b["']?\s*[:=]\s*)["']?[^\s"',;]+["']?/gi,
  '$1[redacted]'
 )
 s = s.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, '[key]')
 s = s.replace(
  /\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}/g,
  '[key]'
 )
 s = s.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]+)?/g, '[token]')
 return s
}
function hidePaths(text: string): string {
 let s = text
 // file:// URLs, Windows drive and UNC paths, home-directory variables, tilde paths, then POSIX absolute paths.
 // Windows directory segments may contain spaces (C:\Users\Kay Smith\...) when another separator follows;
 // they never contain the characters Windows forbids in names, which keeps a match from running into prose.
 s = s.replace(/\bfile:\/\/[^\s"'<>|`]*/gi, '[path]')
 s = s.replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\\/](?:[^\\\/"'<>|\r\n`:*?]{0,64}?[\\\/])*[^\s"'<>|`]*/g, '[path]')
 s = s.replace(/\\\\(?:[^\\\/"'<>|\r\n`:*?]{1,64}?[\\\/])+[^\s"'<>|`]*|\\\\[^\s"'<>|`]+/g, '[path]')
 s = s.replace(/(?:\$HOME\b|\$\{HOME\}|\$env:USERPROFILE\b|%USERPROFILE%|%HOMEPATH%|%HOMEDRIVE%)[^\s"'<>|`]*/gi, '[path]')
 // A path starts at any '/' or '~' not preceded by a word, dot, tilde, slash or dash, so backticks, brackets and
 // JSON quotes cannot shield it, while relative paths, ratios such as 5/10 and http(s) URLs stay intact.
 s = s.replace(/(?<![\w.~\/-])~[\w.-]*[\\\/][^\s"'<>|`]*/g, '[path]')
 s = s.replace(/(?<![\w.~\/-])\\?\/(?:(?:Users|home)\/[^\/"'<>|\r\n`]{1,64}?(?=\/)|[^\s"'<>|`\/]+)(?:\/[^\s"'<>|`]*)?/g, '[path]')
 return s
}
// Long opaque strings that mix letters and digits are treated as keys. keep names those that are none.
function hideOpaque(text: string, keep?: RegExp): string {
 return text.replace(/(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g, match =>
  keep?.test(match) ? match : '[key]'
 )
}
// Run ids name the folder of a run, so they stay readable where the folder does.
const RUN_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

// Hides e-mail addresses, tokens and keys only. Paths, line breaks and the length of the text stay as they are.
export function redactSecrets(text: string): string {
 return hideOpaque(hideSecrets(String(text ?? '')), RUN_ID)
}
// Removes absolute paths, home directories, tokens, keys and e-mail addresses. The lines and their number stay.
export function redactText(text: string): string {
 return hideOpaque(hidePaths(hideSecrets(String(text ?? ''))))
}
// The same for one line of at most SUMMARY_LIMIT characters.
export function redactSummary(text: string): string {
 const s = redactText(text).replace(/\s+/g, ' ').trim()
 return s.length > SUMMARY_LIMIT ? s.slice(0, SUMMARY_LIMIT - 1).trimEnd() + '…' : s
}

// Precedence is fixed: interrupted, approval denied, failed verification, permission error, provider error,
// stall, then 'unknown' when any failure signal was observed. Returns null when nothing failed.
// Denial evidence wins over any transient or provider wording in the same text, so a denial is never retried.
export function classifyFailure(input: FailureInput): Failure | null {
 const status = typeof input?.status === 'string' ? input.status : ''
 const error = typeof input?.error === 'string' ? input.error : ''
 const now = typeof input?.now === 'number' && Number.isFinite(input.now) ? input.now : 0
 const attempts = count(input?.attempts)
 const exitCode = typeof input?.exitCode === 'number' && Number.isInteger(input.exitCode) ? input.exitCode : null
 const make = (kind: FailureKind, summary: string, recovery: Recovery[]): Failure => ({kind, summary: sentence(summary), at: now, attempts, recovery})

 if (input?.interrupted === true || status === 'Interrupted')
  return make('interrupted', 'The run was interrupted before it finished, so resume it to keep the existing work', [
   option('resume', true),
   option('retry'),
   option('inspect')
  ])
 if (input?.approvalDenied === true)
  return make('permission', 'A required permission or approval was denied, so the run could not continue', [option('request-approval'), option('inspect')])
 const v = input?.verification
 if (v && v.passed === false) {
  const reason = typeof v.reason === 'string' && v.reason.trim() ? firstSentence(v.reason) : ''
  return make('verification', reason ? 'Verification failed: ' + reason : 'Verification failed without a reported reason', [
   option('rerun-checks'),
   option('inspect')
  ])
 }
 if (error) {
  if (PERMISSION.test(error))
   return make('permission', 'A sandbox or permission check blocked a required action', [option('request-approval'), option('inspect')])
  const code = Number(STATUS_CODE.exec(error)?.[1])
  for (const p of PROVIDER)
   if (p.pattern.test(error) || p.codes.includes(code))
    return make('provider', p.summary, p.transient ? [option('retry', true), option('inspect')] : [option('inspect'), option('retry')])
 }
 const stallMs = typeof input?.stallMs === 'number' && Number.isFinite(input.stallMs) && input.stallMs > 0 ? input.stallMs : 0
 const last = typeof input?.lastEventAt === 'number' && Number.isFinite(input.lastEventAt) ? input.lastEventAt : null
 // Elapsed time only proves a stall while the run is still live; a finished run's last event is naturally old.
 const idle = last !== null && stallMs > 0 && LIVE.has(status) ? now - last : -1
 // Strictly greater than the threshold, matching the scheduler's `now-r.last>stall` check.
 const stalled = stallMs > 0 && idle > stallMs
 if (stalled || STALL.test(error))
  return make(
   'stall',
   stalled
    ? 'No agent activity was observed for ' + duration(idle) + ', which exceeds the stall limit'
    : 'The run stopped after exceeding the stall limit without agent activity',
   [option('resume', true), option('retry'), option('inspect')]
  )
 if (error.trim() || (exitCode !== null && exitCode !== 0) || FAILED.has(status))
  return make(
   'unknown',
   exitCode !== null && exitCode !== 0
    ? 'The run ended with exit code ' + exitCode + ' and no recognised cause'
    : 'The run failed for a reason that could not be classified',
   [option('inspect'), option('retry')]
  )
 return null
}

// Attempts count every run already made, including the failed one, matching the scheduler's
// `attempts<=retries` rule. Returns the first eligible automatic recovery while within the limit,
// otherwise the first listed recovery as a manual action, or null when nothing is offered.
export function nextRecovery(failure: Failure, limits: {maxAutomatic: number}): Recovery | null {
 const list = Array.isArray(failure?.recovery) ? failure.recovery.filter(r => r && Object.hasOwn(LABELS, r.id)) : []
 if (!list.length) return null
 const max = Math.min(AUTOMATIC_CEILING, count(limits?.maxAutomatic))
 const used = Math.max(0, count(failure.attempts) - 1)
 if (used < max && !NEVER_AUTOMATIC.has(failure.kind)) {
  const auto = list.find(r => r.automatic === true && AUTOMATIC_SAFE.has(r.id))
  if (auto) return option(auto.id, true)
 }
 return option(list[0].id, false)
}

// Stops requested by the owner or a cancelled caller. control.ts keeps its own set until a wiring step uses this one.
export const OWNER_STOPS: readonly string[] = Object.freeze(['Stopped by operator', 'Verification cancelled'])

export type ReconcileState = 'merged' | 'merged-unrecorded' | 'integration-pending' | 'work-pending' | 'lost' | 'not-applicable'
export type ResumeInput = {
 enabled: boolean
 state: ReconcileState
 failure: Failure | null
 stop?: string
 attempts: number
 retries: number
 limit: number
 conflicts: boolean
}
export type ResumePlan = {automatic: boolean; action: 'resume' | 'retry-merge' | 'none'; reason: string}

const RESUME_REASONS = {
 disabled: 'Automatic resume is turned off for this project.',
 merged: 'The work is already merged, so there is nothing to resume.',
 lost: 'The work could not be found, so an operator must inspect it.',
 inapplicable: 'This run cannot be resumed automatically.',
 stopped: 'The run was stopped on purpose, so it stays stopped.',
 permission: 'A permission or approval was denied, so an operator must decide.',
 verification: 'Checks or review did not pass, so an operator must decide.',
 unsafe: 'The failure cause is not safe to resume automatically.',
 conflicts: 'The work conflicts with the target branch, so an operator must resolve it.',
 exhausted: 'The automatic resume limit has been reached.',
 resume: 'The interrupted work can resume automatically.',
 'retry-merge': 'The pending integration can be retried automatically.'
} as const
const RESUMABLE = new Set<FailureKind>(['interrupted', 'stall'])

// Decides whether an interrupted run may continue without an operator. Every condition must hold, the attempts
// already used stay below min(retries, limit, AUTOMATIC_CEILING), and the reason never repeats input text.
export function resumePlan(input: ResumeInput): ResumePlan {
 const state = input?.state
 const action = state === 'work-pending' ? 'resume' : state === 'integration-pending' ? 'retry-merge' : 'none'
 const manual = (reason: keyof typeof RESUME_REASONS): ResumePlan => ({automatic: false, action, reason: RESUME_REASONS[reason]})
 if (input?.enabled !== true) return manual('disabled')
 if (action === 'none') return manual(state === 'merged' || state === 'merged-unrecorded' ? 'merged' : state === 'lost' ? 'lost' : 'inapplicable')
 if (typeof input.stop === 'string' && OWNER_STOPS.includes(input.stop)) return manual('stopped')
 const kind = typeof input.failure?.kind === 'string' ? input.failure.kind : null
 if (kind === 'permission' || kind === 'verification') return manual(kind)
 if (!kind || !RESUMABLE.has(kind)) return manual('unsafe')
 if (input.conflicts !== false) return manual('conflicts')
 // A missing or non-finite usage counter cannot prove the limit holds, so it counts as exhausted rather than as zero.
 const attempts: unknown = input.attempts
 if (typeof attempts !== 'number' || !Number.isFinite(attempts)) return manual('exhausted')
 const used = Math.max(0, count(attempts) - 1)
 if (used >= Math.min(count(input.retries), count(input.limit), AUTOMATIC_CEILING)) return manual('exhausted')
 return {automatic: true, action, reason: RESUME_REASONS[action]}
}
