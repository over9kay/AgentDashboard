import childProcess from 'node:child_process'
import {lstat, mkdir, mkdtemp, realpath, rename, rm} from 'node:fs/promises'
import path from 'node:path'

const invalid = 'Enter a GitHub repository URL such as https://github.com/owner/repo.'
const storage = 'Choose a writable local import folder without links or junctions.'
const missing = 'Install Git for Windows with Git Credential Manager, then try again.'
const failed =
 'GitHub import failed. Check the URL and network. For private repositories, sign in with Git Credential Manager on this PC and verify repository access.'
const cancelled = 'GitHub import cancelled.'
const timeout = 'GitHub import timed out. Check the connection and try again.'
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
export class GitHubImportError extends Error {}

export function parseGitHub(input: unknown): {owner: string; repo: string; url: string} {
 // Match the original string before any URL normalization can hide dot segments,
 // credentials, escaped separators, backslashes, ports or embedded whitespace.
 const match = typeof input === 'string' && input.length <= 170 && /^https:\/\/github\.com\/([a-zA-Z0-9-]{1,39})\/([a-zA-Z0-9_.-]{1,104})\/?$/.exec(input)
 if (!match || /(?:github_pat_|gh[pousr]_)/i.test(input)) throw new GitHubImportError(invalid)
 const owner = match[1],
  repo = match[2].replace(/\.git$/, '')
 if (/^-|-$|--/.test(owner) || reserved.test(owner) || reserved.test(repo) || !repo || repo.length > 100 || /^-|[.]$|^\.{1,2}$|\.git$/i.test(repo))
  throw new GitHubImportError(invalid)
 return {owner, repo, url: 'https://github.com/' + owner + '/' + repo}
}

// Use only the host's Git installation, not programs resolved in a checkout.
const gitHome = 'C:\\Program Files\\Git'
const system = 'C:\\Windows\\System32'
const config = [
 'credential.helper=',
 'credential.helper=manager',
 'credential.interactive=false',
 'http.sslBackend=schannel',
 'http.sslVerify=true',
 'http.followRedirects=false',
 'protocol.allow=never',
 'protocol.https.allow=always',
 'core.hooksPath=/dev/null',
 'core.symlinks=false',
 'core.protectNTFS=true',
 'submodule.recurse=false'
]

async function download(url: string, stage: string, signal: AbortSignal) {
 const bin = path.join(gitHome, 'ucrt64', 'bin')
 const env: NodeJS.ProcessEnv = {
  PATH: [bin, path.join(gitHome, 'usr', 'bin'), system].join(';'),
  GIT_EXEC_PATH: path.join(gitHome, 'ucrt64', 'libexec', 'git-core'),
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GCM_GUI_PROMPT: '0',
  GIT_ALLOW_PROTOCOL: 'https',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: 'NUL',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: path.dirname(stage),
  NoDefaultCurrentDirectoryInExePath: '1'
 }
 for (const key of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP']) {
  if (process.env[key]) env[key] = process.env[key]
 }
 const args = [...config.flatMap(option => ['-c', option]), 'clone', '--quiet', '--template=', '--no-recurse-submodules', '--no-local', '--', url + '.git', '.']
 if (signal.aborted) throw new GitHubImportError(cancelled)
 return new Promise<void>((resolve, reject) => {
  const child = childProcess.spawn(path.join(gitHome, 'cmd', 'git.exe'), args, {cwd: stage, env, windowsHide: true, shell: false, stdio: 'ignore'})
  let reason = ''
  function stop(message: string) {
   if (reason) return
   reason = message
   if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
   // Git delegates transport to git-remote-https. Stop the tree before cleanup.
   const killer = childProcess.spawn(path.join(system, 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], {
    windowsHide: true,
    stdio: 'ignore',
    shell: false,
    cwd: system
   })
   killer.on('error', () => child.kill())
   killer.on('exit', code => {
    if (code) child.kill()
   })
  }
  const abort = () => stop(cancelled)
  const timer = setTimeout(() => stop(timeout), 180000)
  signal.addEventListener('abort', abort, {once: true})
  child.on('error', () => {
   reason ||= missing
  })
  child.once('close', code => {
   clearTimeout(timer)
   signal.removeEventListener('abort', abort)
   if (reason || code !== 0) reject(new GitHubImportError(reason || failed))
   else resolve()
  })
 })
}

async function localFolder(folder: string) {
 await mkdir(folder, {recursive: true})
 const info = await lstat(folder)
 if (!info.isDirectory() || info.isSymbolicLink() || path.relative(folder, await realpath(folder)) !== '') throw Error(storage)
}

async function exists(folder: string) {
 try {
  await lstat(folder)
  return true
 } catch (error) {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
  throw error
 }
}

export async function cloneGitHub(input: string, base: string, signal: AbortSignal): Promise<{root: string; url: string}> {
 const {owner, repo, url} = parseGitHub(input)
 if (signal.aborted) throw new GitHubImportError(cancelled)
 if (process.platform !== 'win32') throw new GitHubImportError(missing)
 if (typeof base !== 'string' || !/^[a-z]:[\\/]/i.test(base)) throw new GitHubImportError(storage)
 const parent = path.resolve(base, owner)
 let stage = ''
 try {
  await localFolder(path.resolve(base))
  await localFolder(parent)
  stage = await mkdtemp(path.join(parent, '.orbit-import-'))
  const info = await lstat(stage, {bigint: true})
  const owned = async () => {
   if (!stage || path.dirname(stage) !== parent || !/^\.orbit-import-[a-z0-9]{6}$/i.test(path.basename(stage))) return false
   const stat = await lstat(stage, {bigint: true})
   return stat.isDirectory() && !stat.isSymbolicLink() && stat.ino === info.ino && stat.dev === info.dev && path.relative(stage, await realpath(stage)) === ''
  }
  try {
   if (!(await owned())) throw Error(storage)
   await download(url, stage, signal)
   if (!(await owned())) throw Error(storage)
   // On Windows a directory rename cannot replace an existing directory.
   // A concurrent import may win the name after our existence check.
   for (let i = 1; i <= 1000; i++) {
    const root = path.join(parent, i === 1 ? repo : repo + '-' + i)
    if (await exists(root)) continue
    if (signal.aborted) throw new GitHubImportError(cancelled)
    try {
     await rename(stage, root)
    } catch (error) {
     if (await exists(root)) continue
     throw error
    }
    stage = ''
    return {root, url}
   }
   throw Error(storage)
  } finally {
   if (stage && (await owned())) await rm(stage, {recursive: true, force: false, maxRetries: 3})
  }
 } catch (error) {
  if (error instanceof GitHubImportError) throw error
  throw new GitHubImportError(storage)
 }
}
