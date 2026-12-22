import {installRoot} from '../root.ts'
import {randomUUID} from 'node:crypto'
import path from 'node:path'
import {project, requireThat as check} from '../coordinator/core.ts'
import {cloneGitHub, parseGitHub, GitHubImportError} from '../../integrations/github/import-github.ts'

type ImportJob = {id: string; source: string; name: string; status: 'cloning' | 'failed' | 'ready'; error: string}
type Board = {name: string; root: string; github?: string}
const key = (value: string) => value.toLowerCase()
const interrupted = 'Nexus stopped during import. Check your GitHub folder on the PC before retrying.'
export function displayName(value: unknown): string {
 check(typeof value === 'string' && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value), 'Enter a project name without control characters')
 const label = (value as string).trim()
 check(
  label.length <= 80 && !/[\\/:*?"<>|@%=#]|\.$|\b(?:github_pat_|gh[pousr]_|bearer\s|www\.|github\.com\b)/i.test(label),
  'Choose a short project name without paths, URLs or credentials'
 )
 return label
}

// Only registration on the PC may bind a board to a folder. A remote request
// can supply a GitHub URL and a label, never a path or integration policy.
export function registeredProject(name: string, root: string) {
 return {...project(name, root), ownerProject: {name, root}}
}

export function projectImports(store: any, clone = cloneGitHub, onProject?: (board: any) => void) {
 const {db, flush, log} = store
 const active = new Map<string, AbortController>()
 const base = store.importBase ?? path.resolve(installRoot, '..', 'GitHub')
 db.imports = (db.imports || []).slice(0, 8).map((job: ImportJob) => (job.status === 'cloning' ? {...job, status: 'failed', error: interrupted} : job))
 const busy = (name: string) => db.imports.some((j: ImportJob) => j.status === 'cloning' && key(j.name) === key(name))
 const used = (name: string) => busy(name) || db.boards.some((b: Board) => key(b.name) === key(name))
 function begin(input: unknown, label: unknown = '') {
  const {url, repo, owner} = parseGitHub(input)
  const name = displayName(label)
  const source = key(url)
  // Repeated clicks and lost acknowledgements must not start another clone.
  const pending = db.imports.find((j: ImportJob) => j.status === 'cloning' && j.source === source)
  if (pending) return {id: pending.id}
  check(!db.boards.some((b: Board) => b.github && key(b.github) === source), 'This GitHub repository is already in Nexus')
  check(active.size < 2, 'Two imports are in progress. Wait for one to finish.')
  let title = name || repo.slice(0, 80)
  if (!name && used(title)) title = (owner + ' · ' + repo).slice(0, 80)
  check(!used(title), 'Project name already in use. Choose another display name.')
  const job: ImportJob = {id: randomUUID(), source, name: title, status: 'cloning', error: ''}
  const signal = new AbortController()
  db.imports.unshift(job)
  if (db.imports.length > 8)
   db.imports.splice(
    db.imports.findLastIndex((j: ImportJob) => j.status !== 'cloning'),
    1
   )
  active.set(job.id, signal)
  flush()
  void (async () => {
   try {
    const result = await clone(input as string, base, signal.signal)
    if (signal.signal.aborted) return
    if (db.boards.some((b: Board) => key(b.name) === key(title) || !path.relative(b.root, result.root) || (b.github && key(b.github) === source))) {
     job.status = 'failed'
     job.error = 'This project was added while cloning. The checkout is available in the GitHub folder on the PC.'
     return
    }
    const b = {...registeredProject(title, result.root), github: url}
    db.boards.push(b)
    job.status = 'ready'
    onProject?.(b)
    log(b, 'Operator', 'Imported from GitHub. Checking the project for verification tests.', undefined, 'state')
   } catch (error) {
    if (signal.signal.aborted) return
    job.status = 'failed'
    job.error = error instanceof GitHubImportError ? error.message : 'GitHub import failed. Check access and disk space on the PC.'
   } finally {
    active.delete(job.id)
    if (!signal.signal.aborted) flush()
   }
  })()
  return {id: job.id}
 }
 return {
  begin,
  active,
  busy,
  stop() {
   for (const [id, signal] of active) {
    const job = db.imports.find((j: ImportJob) => j.id === id)
    if (job) Object.assign(job, {status: 'failed', error: interrupted})
    signal.abort()
   }
  }
 }
}
