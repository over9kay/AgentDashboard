import fs from 'node:fs'
import path from 'node:path'
import {execFile, execFileSync} from 'node:child_process'
import {line, requireThat as check} from '../coordinator/core.ts'
import {displayName, registeredProject} from './projects.ts'
import {parseGitHub} from '../../integrations/github/import-github.ts'

const windows = process.platform === 'win32'
const git = windows ? 'C:/Program Files/Git/cmd/git.exe' : 'git'
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)))
const exists = 'This folder already exists. Open the existing folder or choose a new path.'
const invalid = 'Choose an absolute local project folder, for example C:\\AIProjects\\MyGame.'
const collision = 'This GitHub repository is already in Nexus.'
const conflict = 'This folder already has an origin. Nexus left it unchanged.'
const uncertain = 'Could not confirm private repository creation. Check GitHub before retrying.'
const login = 'Sign in to GitHub with Git Credential Manager on this PC and try again.'
// Stored records, limited to the fields this module reads.
type Board = {name: string; root: string; github?: string}
type Run = {live?: boolean; verificationAdvice?: boolean}
type ImportJob = {status: string; source: string}

function gitAt(cwd: string, ...args: string[]) {
 try {
  return execFileSync(git, ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'commit.gpgSign=false', ...args], {
   cwd,
   env,
   windowsHide: true,
   timeout: 10000,
   encoding: 'utf8',
   stdio: 'pipe'
  }).trim()
 } catch {
  throw Error('Check that Git is installed and this folder is a writable repository root.')
 }
}

function repository(root: string) {
 check(!path.relative(root, gitAt(root, 'rev-parse', '--show-toplevel')), 'Select the repository root.')
 // Any named origin, including a non-GitHub URL or a push-only configuration,
 // reserves the name. Never expose the raw remote (it may contain credentials).
 const hasOrigin = gitAt(root, 'remote')
  .split(/\r?\n/)
  .some(r => r.toLowerCase() === 'origin')
 let github = ''
 if (hasOrigin) {
  try {
   const url = gitAt(root, 'remote', 'get-url', 'origin').replace(/^(?:ssh:\/\/)?git@github\.com[:/]/i, 'https://github.com/')
   github = parseGitHub(url).url
  } catch {}
 }
 return {github, hasOrigin}
}

// C0 control characters U+0000 to U+001F, checked per UTF-16 code unit.
const hasControl = (s: string) => s.split('').some(c => c.charCodeAt(0) < 0x20)

function resolveFolder(input: unknown, create: boolean) {
 const value: string = line(input, 500)
 check(path.isAbsolute(value) && (!windows || /^[A-Za-z]:[\\/]/.test(value)), invalid)
 const parts = value.slice(path.parse(value).root.length).split(/[\\/]/)
 check(!parts.some(p => hasControl(p) || /[:*?"<>|]|[. ]$|^\.git$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p)), invalid)
 const folder = path.resolve(value)
 check(path.dirname(folder) !== folder, invalid)
 if (create) check(!fs.lstatSync(folder, {throwIfNoEntry: false}), exists)
 let resolved: string
 try {
  resolved = fs.realpathSync.native(create ? path.dirname(folder) : folder)
  if (!fs.statSync(resolved).isDirectory()) throw Error()
 } catch {
  throw Error(create ? 'Choose an existing parent folder for the new project.' : 'Choose an existing project folder on this PC.')
 }
 check(create || path.dirname(resolved) !== resolved, invalid)
 return create ? path.join(resolved, path.basename(folder)) : resolved
}

function initialize(root: string, create: boolean) {
 if (!create)
  check(!['HEAD', 'objects', 'refs'].every(part => fs.existsSync(path.join(root, part))), 'Bare Git repositories need a working checkout. Select its folder.')
 for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
  check(!fs.lstatSync(path.join(dir, '.git'), {throwIfNoEntry: false}), 'Folder is inside an existing repository. Select the repository root.')
  if (path.dirname(dir) === dir) break
 }
 if (create) {
  // Non-recursive creation is exclusive even if another program won the race.
  try {
   fs.mkdirSync(root)
  } catch (e: any) {
   throw Error(e.code === 'EEXIST' ? exists : 'Choose a writable parent folder.')
  }
 }
 gitAt(root, 'init', '--template=', '-b', 'main')
 gitAt(root, '-c', 'user.name=Nexus', '-c', 'user.email=orbit@localhost', 'commit', '--allow-empty', '-m', 'Initialize local Nexus workspace')
}

function target(d: any) {
 const url = line(d.githubUrl ?? '', 170, true)
 const name = line(d.privateRepo ?? '', 100, true)
 check(!url || !name, 'Choose one GitHub connection option.')
 if (name) {
  try {
   check(parseGitHub('https://github.com/account/' + name).repo === name)
  } catch {
   throw Error('Choose a repository name using letters, numbers, dots, hyphens or underscores, without a .git suffix.')
  }
 }
 return {url: url ? parseGitHub(url).url : '', name}
}

// The selected checkout never supplies a helper, host or request URL. Ask
// Windows Git Credential Manager for the same GitHub sign-in used for clones.
function gitHubLogin(signal: AbortSignal) {
 return new Promise<string>((resolve, reject) => {
  const child = execFile(
   git,
   ['-c', 'credential.helper=', '-c', 'credential.helper=manager', '-c', 'credential.interactive=false', 'credential', 'fill'],
   {
    cwd: windows ? 'C:/Windows/System32' : '/',
    windowsHide: true,
    timeout: 12000,
    signal,
    env: {
     ...env,
     GIT_TERMINAL_PROMPT: '0',
     GCM_INTERACTIVE: 'never',
     GCM_GUI_PROMPT: '0',
     GIT_CONFIG_NOSYSTEM: '1',
     GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null'
    }
   },
   (error, stdout) => {
    const value = /^password=(.+)$/m.exec(stdout)?.[1].trim()
    if (error || !value) reject(Error(login))
    else resolve(value)
   }
  )
  child.stdin?.on('error', () => {})
  child.stdin?.end('protocol=https\nhost=github.com\n\n')
 })
}

export async function createPrivate(name: string, signal: AbortSignal, credential = gitHubLogin) {
 const token = await credential(signal)
 const res = await fetch('https://api.github.com/user/repos', {
  method: 'POST',
  redirect: 'error',
  signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  headers: {Authorization: 'Bearer ' + token, 'User-Agent': 'ORBIT', 'Content-Type': 'application/json'},
  body: JSON.stringify({name, private: true, auto_init: false})
 }).catch(() => {
  throw Error(uncertain)
 })
 if (res.status === 401) throw Error(login)
 if (res.status === 403) throw Error('GitHub denied repository creation. Check your account permissions.')
 if (res.status === 422) throw Error('GitHub declined the name. Check whether the repository already exists.')
 check(res.status === 201, uncertain)
 try {
  const result = await res.json(),
   repo = parseGitHub(result.html_url)
  check(result.private === true && repo.repo.toLowerCase() === name.toLowerCase())
  return repo.url
 } catch {
  throw Error(uncertain)
 }
}

export function localProjects(store: any, busy: (name: string) => boolean, register: (b: any) => void, provision = createPrivate) {
 const {db, log, flush} = store
 const active = new Set<any>(),
  stop = new AbortController()
 // The automatic verification adviser sees only metadata and runs outside
 // the checkout. It can start while GitHub is still creating a repository.
 const idle = (b: any) => !b.runs.some((r: Run) => r.live && !r.verificationAdvice) && !b.publishing?.enabled
 function available(url: string, b?: any) {
  if (url)
   check(
    !db.boards.some((a: Board) => a !== b && a.github?.toLowerCase() === url.toLowerCase()) &&
     !db.imports?.some((j: ImportJob) => j.status === 'cloning' && j.source === url.toLowerCase()),
    collision
   )
 }
 async function connect(b: any, d: any) {
  const {name, url} = target(d)
  check(name || url, 'Enter a GitHub URL or a new private repository name.')
  check(!active.has(b), 'A GitHub connection is already in progress.')
  check(idle(b), 'Finish running work and turn off automatic publishing before connecting a new origin.')
  const current = repository(b.root)
  if (current.hasOrigin) {
   check(url && current.github.toLowerCase() === url.toLowerCase(), conflict)
   b.github = current.github
   flush()
   return {url: b.github}
  }
  const gitDir = path.join(b.root, '.git')
  const before = fs.lstatSync(gitDir, {bigint: true})
  check(before.isDirectory(), 'Connect GitHub from the original repository, outside a linked worktree.')
  active.add(b)
  try {
   const remote = url || (await provision(name, stop.signal))
   try {
    check(!stop.signal.aborted && idle(b), 'The project is busy. Retry when idle.')
    available(remote, b)
    if (name) {
     const now = fs.lstatSync(gitDir, {bigint: true})
     check(now.isDirectory() && before.dev === now.dev && before.ino === now.ino && !repository(b.root).hasOrigin, conflict)
    }
    gitAt(b.root, 'remote', 'add', 'origin', remote + '.git')
    b.github = remote
    flush()
    return {url: remote}
   } catch (e) {
    if (name) throw Error('Created ' + remote + ' privately. Check the local origin and connect this URL before retrying.')
    throw e
   }
  } finally {
   active.delete(b)
  }
 }
 async function add(d: any) {
  check(
   [d.create, d.init].every(x => x === undefined || typeof x === 'boolean'),
   'Choose a valid folder option.'
  )
  const create = d.create === true,
   root = resolveFolder(d.root, create)
  const name = displayName(d.name ?? '') || displayName(path.basename(root))
  check(!busy(name) && !db.boards.some((a: Board) => a.name.toLowerCase() === name.toLowerCase() || !path.relative(a.root, root)), 'Project already added')
  const choice = target(d)
  available(choice.url)
  if (create || !fs.lstatSync(path.join(root, '.git'), {throwIfNoEntry: false})) {
   check(create || d.init === true, 'Select initialize to create a Git repository')
   initialize(root, create)
  }
  const {github, hasOrigin} = repository(root)
  available(github)
  // Register before the first await. Concurrent requests cannot claim the
  // same folder or label while GitHub is responding.
  const b = {...registeredProject(name, root), github}
  db.boards.push(b)
  register(b)
  log(b, 'Operator', 'Project added. Commit project files before starting builders.', undefined, 'state')
  if (choice.name || choice.url) {
   if (hasOrigin && (!choice.url || github.toLowerCase() !== choice.url.toLowerCase())) return {name, github, warning: conflict}
   try {
    await connect(b, d)
   } catch (e) {
    return {name, github, warning: e instanceof Error ? e.message : String(e)}
   }
  }
  return {name, github: b.github}
 }
 return {add, connect, stop: () => stop.abort()}
}
