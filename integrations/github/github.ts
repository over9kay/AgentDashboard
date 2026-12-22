import {installRoot} from '../../engine/root.ts'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {github} from '../../engine/git/git2.ts'

const execute = promisify(execFile)
const fields = 'number,title,isDraft,reviewDecision,latestReviews,statusCheckRollup'
// gh output is untrusted. Each requested field stays unknown until it is checked.
type PullRequest = {number?: unknown; title?: unknown; isDraft?: unknown; reviewDecision?: unknown; latestReviews?: unknown; statusCheckRollup?: unknown}
type Check = {conclusion?: unknown; state?: unknown; status?: unknown}
type Review = {state?: unknown}
// A Map has no inherited keys, so a name such as constructor is not a decision.
const decisions = new Map([
 ['APPROVED', 'Approved'],
 ['CHANGES_REQUESTED', 'Changes requested'],
 ['REVIEW_REQUIRED', 'Review required']
])
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const text = (value: unknown) => (typeof value === 'string' ? value : '')

async function cli(args: string[]) {
 const {stdout} = await execute(process.platform === 'win32' ? 'gh.exe' : 'gh', args, {
  cwd: installRoot,
  windowsHide: true,
  encoding: 'utf8',
  timeout: 30000,
  maxBuffer: 4 * 1024 * 1024,
  env: {...process.env, GH_HOST: 'github.com', GH_NO_UPDATE_NOTIFIER: '1', GH_PROMPT_DISABLED: '1'}
 })
 return stdout
}

function checks(items: unknown) {
 // As before, a falsy length means no checks and any other non-array is malformed.
 if (!Array.isArray(items) && (typeof items === 'string' || record(items)) && items.length) throw Error('Invalid pull request')
 if (!Array.isArray(items) || !items.length) return 'No checks'
 const states = items.map((c: Check) => text(c.conclusion || c.state || c.status))
 if (states.some(s => ['ERROR', 'FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(s))) return 'Failed'
 if (states.some(s => !['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(s))) return 'Pending'
 return states.includes('SUCCESS') ? 'Passed' : 'Skipped'
}

function reviews(pr: PullRequest) {
 const decision = decisions.get(String(pr.reviewDecision))
 if (decision) return decision
 const latest = pr.latestReviews || []
 if (!Array.isArray(latest)) throw Error('Invalid pull request')
 if (latest.some((r: Review) => r.state === 'CHANGES_REQUESTED')) return 'Changes requested'
 const count = latest.filter((r: Review) => r.state === 'APPROVED').length
 if (count) return count === 1 ? '1 approval' : count + ' approvals'
 return latest.length ? 'Reviewed' : 'No reviews'
}

// Invoked only by an explicit sync. Never trust a browser-supplied repository
// name, forward raw CLI diagnostics, or follow URLs in the response.
export async function githubStatus(root: string, expectedOrigin?: string, deps = {origin: github, cli}) {
 const url = await deps.origin(root)
 if (!url) throw Error('No GitHub origin configured for this project.')
 if (expectedOrigin !== undefined && expectedOrigin !== url) throw Error('Detect the current GitHub origin before syncing.')
 const repo = url.slice('https://'.length)
 try {
  const raw = await deps.cli(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', '20', '--json', fields])
  const list: unknown = JSON.parse(raw)
  if (!Array.isArray(list)) throw Error('Invalid pull request list')
  const pulls = list.slice(0, 20).map((pr: unknown) => {
   if (!record(pr) || typeof pr.number !== 'number' || !Number.isSafeInteger(pr.number) || pr.number < 1 || typeof pr.title !== 'string')
    throw Error('Invalid pull request')
   return {number: pr.number, title: pr.title.slice(0, 300), draft: !!pr.isDraft, ci: checks(pr.statusCheckRollup), review: reviews(pr)}
  })
  return {url, pulls, syncedAt: Date.now()}
 } catch (e) {
  if (record(e) && e.code === 'ENOENT') throw Error('Install GitHub CLI (gh), sign in with gh auth login and restart Nexus.')
  if (record(e) && e.killed) throw Error('GitHub sync timed out. Check your connection and try again.')
  throw Error('Could not read pull requests. Check GitHub CLI authentication, repository access and connectivity.')
 }
}
