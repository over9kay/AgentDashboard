import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import path from 'node:path'
import {requireThat as check} from '../coordinator/core.ts'
import {foldAttempts} from '../coordinator/contest.ts'
import {cleanHistoryText as clean} from './archive.ts'
import {validWorkspaceAction} from '../../src/shared/orbit-actions.js'

const exec = promisify(execFile)
const windows = process.platform === 'win32'
const git = async (root: string, ...args: string[]) => {
 const {stdout} = await exec(
  windows ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git',
  ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '--no-replace-objects', ...args],
  {
   cwd: root,
   windowsHide: true,
   encoding: 'utf8',
   timeout: 6500,
   maxBuffer: 12 * 1024 * 1024,
   env: {
    SystemRoot: process.env.SystemRoot,
    GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(root)),
    GIT_ALLOW_PROTOCOL: 'none',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0'
   }
  }
 )
 return stdout
}
const sha = (v: unknown): v is string => typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v)
const excerpt = (s: string) => clean(s, 220).replace(/\b(?:github_pat_|gh[pousr]_|sk-)[\w-]{8,}/gi, '[redacted]')
// C0 control characters U+0000 to U+001F, checked per UTF-16 code unit.
const hasControl = (s: string) => s.split('').some(c => c.charCodeAt(0) < 0x20)
const safePath = (s: string) =>
 !/(?:^|\/)(?:\.git|\.env[^/]*|\.state[^/]*|credentials?[^/]*|secrets?[^/]*|id_rsa[^/]*)($|\/)|\.pem$|\.key$|[:\\]/i.test(s) && !hasControl(s)
// Stored task fields the roadmap reads, as makeTask creates them.
type Task = {
 id: string
 title: string
 kind?: string
 profile: string
 created: number
 due?: string
 status: string
 parent: string
 depends: string[]
 archivedAt?: number
 completedAt?: number
}
export async function roadmap(b: any, d: any) {
 check(validWorkspaceAction(d), 'Invalid roadmap request')
 const offset = d.offset || 0
 if (d.action === 'tasks') {
  const {tasks: steps, runs: work} = foldAttempts(b)
  const byTask = new Map<string, any[]>()
  for (const r of work) {
   if (!r.task) continue
   const list = byTask.get(r.task) || []
   if (list.length < 12)
    list.push({
     id: r.id,
     at: r.finished || r.time || r.created,
     profile: clean(r.profile),
     status: clean(r.status),
     merge: sha(r.merge) ? r.merge : '',
     check: r.checkStatus,
     review: r.reviewStatus
    })
   byTask.set(r.task, list)
  }
  const tasks = steps.filter((t: Task) => !['group', 'note'].includes(t.kind ?? '')).reverse()
  return {
   total: tasks.length,
   items: tasks.slice(offset, offset + 80).map((t: Task) => {
    const runs = byTask.get(t.id) || []
    return {
     id: t.id,
     title: excerpt(t.title),
     kind: t.kind || 'task',
     profile: clean(t.profile),
     created: t.created,
     due: t.due || '',
     status: t.status,
     parent: t.parent,
     depends: t.depends.slice(0, 100),
     archived: !!t.archivedAt,
     at: t.completedAt || runs[0]?.at || t.created,
     runs
    }
   })
  }
 }
 if (d.action === 'commit') {
  // Do not expose unrelated or dangling objects via a caller-supplied hash.
  const refs = await git(b.root, 'for-each-ref', '--count=1', '--contains=' + d.id, '--format=%(objectname)', 'refs/heads', 'refs/remotes', 'refs/tags')
  if (!refs.trim()) await git(b.root, 'merge-base', '--is-ancestor', d.id, 'HEAD')
  const rows = (
   await git(
    b.root,
    'diff-tree',
    '--root',
    '-r',
    '--no-commit-id',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--first-parent',
    '--diff-merges=first-parent',
    '--numstat',
    '-z',
    d.id,
    '--'
   )
  )
   .split('\0')
   .filter(Boolean)
  const files = rows.slice(offset, offset + 100).map(row => {
   const [added, removed, ...name] = row.split('\t')
   const file = name.join('\t')
   return {file: safePath(file) ? file.slice(0, 500) : '[private file]', added, removed}
  })
  return {files, total: rows.length}
 }
 const head = await git(b.root, 'rev-parse', '--verify', 'HEAD').catch(() => '')
 if (!sha(head.trim())) return {items: [], more: false, head: ''}
 const log = await git(
  b.root,
  'log',
  '--branches',
  '--remotes',
  '--tags',
  'HEAD',
  '--topo-order',
  '--no-show-signature',
  '--no-color',
  '--no-patch',
  '--format=%H%x00%P%x00%ct%x00%D%x00%s',
  '--max-count=81',
  '--skip=' + offset,
  '--'
 )
 const byCommit = new Map(b.runs.filter((r: {merge?: unknown}) => sha(r.merge)).map((r: {merge: string}) => [r.merge, r]))
 const rows = log.trimEnd().split('\n').filter(Boolean)
 return {
  head: head.trim(),
  more: rows.length > 80,
  items: rows.slice(0, 80).flatMap(row => {
   const [id, parents, seconds, refs, subject] = row.split('\0')
   if (!sha(id)) return []
   const run: any = byCommit.get(id)
   return [
    {
     id,
     parents: parents.split(' ').filter(sha).slice(0, 24),
     at: Number(seconds) * 1000,
     subject: excerpt(subject),
     refs: refs
      .split(', ')
      .filter(Boolean)
      .map(s =>
       s
        .replace(/^HEAD -> /, '')
        .replace(/[^a-z0-9_./ :@-]/gi, '')
        .slice(0, 80)
      )
      .slice(0, 10),
     task: run?.task,
     run: run?.id,
     profile: clean(run?.profile),
     check: run?.checkStatus,
     review: run?.reviewStatus
    }
   ]
  })
 }
}
