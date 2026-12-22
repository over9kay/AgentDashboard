import {installRoot} from '../../engine/root.ts'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {github} from '../../engine/git/git2.ts'

const execute = promisify(execFile)
const fields = 'number,title,isDraft,reviewDecision,latestReviews,statusCheckRollup'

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

function checks(items: any[]) {
 if (!items?.length) return 'No checks'
 const states = items.map(c => c.conclusion || c.state || c.status)
 if (states.some(s => ['ERROR', 'FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(s))) return 'Failed'
 if (states.some(s => !['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(s))) return 'Pending'
 return states.includes('SUCCESS') ? 'Passed' : 'Skipped'
}

function reviews(pr: any) {
 const decision = {APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required'}[pr.reviewDecision]
 if (decision) return decision
 const latest = pr.latestReviews || []
 if (latest.some(r => r.state === 'CHANGES_REQUESTED')) return 'Changes requested'
 const count = latest.filter(r => r.state === 'APPROVED').length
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
  const pulls = JSON.parse(raw)
   .slice(0, 20)
   .map((pr: any) => {
    if (!Number.isSafeInteger(pr.number) || pr.number < 1 || typeof pr.title !== 'string') throw Error('Invalid pull request')
    return {number: pr.number, title: pr.title.slice(0, 300), draft: !!pr.isDraft, ci: checks(pr.statusCheckRollup), review: reviews(pr)}
   })
  return {url, pulls, syncedAt: Date.now()}
 } catch (e: any) {
  if (e.code === 'ENOENT') throw Error('Install GitHub CLI (gh), sign in with gh auth login and restart Nexus.')
  if (e.killed) throw Error('GitHub sync timed out. Check your connection and try again.')
  throw Error('Could not read pull requests. Check GitHub CLI authentication, repository access and connectivity.')
 }
}
