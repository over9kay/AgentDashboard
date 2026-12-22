import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

type Runner = (cwd: string, command: string, signal: AbortSignal) => Promise<string>
type Python = (exe: string, cwd: string, args: string[], env: NodeJS.ProcessEnv, signal: AbortSignal, input?: string) => Promise<string>
const exec = promisify(execFile)
const windows = process.platform === 'win32'
const files = ['requirements.txt', 'requirements-dev.txt', 'requirements-test.txt', 'pyproject.toml']

// Read blobs, never checkout paths. A missing object must not contact a Git remote.
async function manifests(cwd: string, signal: AbortSignal) {
 const git = (...args: string[]) =>
  exec(windows ? 'C:/Program Files/Git/cmd/git.exe' : '/usr/bin/git', ['--no-pager', '-c', 'core.fsmonitor=false', ...args], {
   cwd,
   signal,
   windowsHide: true,
   timeout: 10000,
   maxBuffer: 128 * 1024,
   env: {
    SystemRoot: process.env.SystemRoot,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: windows ? 'NUL' : '/dev/null',
    GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(cwd)),
    GIT_ALLOW_PROTOCOL: 'none',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0'
   }
  })
 const data = new Map<string, string>()
 const {stdout} = await git('ls-tree', '-z', 'HEAD', '--', ...files)
 for (const entry of stdout.split('\0').filter(Boolean)) {
  const match = /^100(?:644|755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t([^\t]+)$/.exec(entry)
  if (!match || !files.includes(match[2])) throw Error('Unsupported manifest')
  data.set(match[2], (await git('cat-file', 'blob', match[1])).stdout)
 }
 return data
}

const invalid = 'Use public package names with optional extras and versions. Remove package URLs, paths, markers and pip options.'
const name = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/
const version = /^(?:==|!=|~=|>=|<=|>|<)\s*[0-9][A-Za-z0-9_.+!-]*(?:\.\*)?$/
function requirement(raw: string) {
 const line = raw.trim()
 const match = /^([A-Za-z0-9_.-]+)(?:\[([^\]]+)\])?\s*(.*)$/.exec(line)
 if (line.length > 512 || !match || !name.test(match[1]) || /\.(?:whl|zip|tar\.gz)$/i.test(match[1])) throw Error(invalid)
 const extras = match[2]?.split(',').map(s => s.trim()) || []
 const versions = match[3] ? match[3].split(',').map(s => s.trim()) : []
 if (!extras.every(s => name.test(s)) || !versions.every(s => version.test(s))) throw Error(invalid)
 return match[1] + (extras.length ? '[' + extras.join(',') + ']' : '') + versions.join(',')
}

const python: Python = (exe, cwd, args, env, signal, input) =>
 new Promise((resolve, reject) => {
  const child = execFile(exe, args, {cwd, env, signal, windowsHide: true, timeout: 180000, maxBuffer: 512 * 1024}, (error, out) =>
   error ? reject(error) : resolve(out)
  )
  child.stdin?.on('error', () => {})
  child.stdin?.end(input)
 })
const pip = ['-I', '-B', '-m', 'pip', '--isolated', '--disable-pip-version-check', '--no-cache-dir', '--no-input', '--keyring-provider', 'disabled']
// The Windows sandbox cannot open executables under the user's Programs
// directory. Stage just the interpreter, standard library and pip. Do not copy
// global packages, site customizations, bytecode, or linked directories.
const stageRuntime = String.raw`
import os, shutil, sys
from pathlib import Path
src=Path(sys.executable).parent
dest=Path("runtime")
def include(p):
    if p.is_symlink() or getattr(p, "is_junction", lambda:False)():
        raise ValueError("Unexpected link")
    return p
def omit(folder,names):
    excluded={"__pycache__","site-packages","test","ensurepip","idlelib","tkinter","turtledemo","sitecustomize.py","usercustomize.py"}
    for name in names:
        if name not in excluded:
            include(Path(folder)/name)
    return excluded
dest.mkdir()
for name in ["python.exe","python3.dll","python%d%d.dll"%sys.version_info[:2],"vcruntime140.dll","vcruntime140_1.dll"]:
    if (src/name).exists():
        shutil.copyfile(include(src/name),dest/name)
for name in ["Lib","DLLs","Lib/site-packages/pip"]:
    shutil.copytree(include(src/name),dest/name,ignore=omit,copy_function=shutil.copyfile)
`

// Disable redirects, reject direct references in wheel metadata and limit all
// HTTP transport (including retries) to the public index and its wheel host.
const downloadWheels = String.raw`
import sys
from urllib.parse import urlsplit
from pip._internal.cli.main import main
from pip._internal.network.session import PipSession
from pip._vendor.packaging.requirements import Requirement
original_send=PipSession.send
def send(self,request,**kwargs):
    url=urlsplit(request.url)
    if not (url.scheme=="https" and not url.query and not url.fragment and
            ((url.netloc=="pypi.org" and url.path.startswith("/simple/")) or
             (url.netloc=="files.pythonhosted.org" and url.path.startswith("/packages/")))):
        raise ValueError("Non-public package source")
    kwargs["allow_redirects"]=False
    response=original_send(self,request,**kwargs)
    if 300<=response.status_code<400:
        raise ValueError("Unexpected redirect")
    return response
PipSession.send=send
original_init=Requirement.__init__
def init(self,*args,**kwargs):
    original_init(self,*args,**kwargs)
    if self.url:
        raise ValueError("Direct references are not allowed")
Requirement.__init__=init
sys.exit(main(sys.argv[1:]))
`
const outside = (root: string, other: string) => {
 const part = path.relative(root, other)
 return path.isAbsolute(part) || part === '..' || part.startsWith('..' + path.sep)
}
async function installed() {
 if (!windows) throw Error('Automatic Python setup requires Windows.')
 for (const version of ['312', '313', '314', '311']) {
  const exe = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python' + version, 'python.exe')
  if (!path.isAbsolute(exe)) continue
  try {
   await fs.access(path.join(path.dirname(exe), 'Lib', 'site-packages', 'pip', '__main__.py'))
   return await fs.realpath(exe)
  } catch {}
 }
 throw Error('Install Python 3.11 or newer with pip for this Windows user, then retry.')
}

// Only the trusted interpreter runs outside the sandbox, in an empty private
// directory with no project imports, inherited credentials or pip configuration.
export function pythonPreparation(locate: () => Promise<string>, invoke: Python) {
 return async (cwd: string, runner: Runner, signal: AbortSignal, pytest: boolean) => {
  signal.throwIfAborted()
  const sources = await manifests(cwd, signal).catch(() => {
   signal.throwIfAborted()
   throw Error('Use small, regular Python dependency files committed at the project root.')
  })
  const requirements = new Set<string>()
  for (const [file, text] of sources) {
   if (file === 'pyproject.toml') continue
   for (const row of text.split(/\r?\n/)) {
    const line = row.replace(/(?:^|\s)#.*$/, '').trim()
    if (line) requirements.add(requirement(line))
   }
  }

  const exe = await locate()
  const root = await fs.realpath(cwd),
   parent = await fs.realpath(os.tmpdir())
  if (!path.isAbsolute(exe) || !outside(root, exe) || !outside(root, parent) || !/^[a-zA-Z0-9._:\\/-]+$/.test(exe + parent))
   throw Error('Use an installed Python and a temporary directory outside the project with simple Windows paths.')
  const temp = await fs.mkdtemp(path.join(parent, 'orbit-python-'))
  const cleanup = async () => {
   if ((await fs.realpath(temp)) !== temp || path.dirname(temp) !== parent) throw Error('Unexpected Python temporary directory.')
   try {
    await fs.rm(temp, {recursive: true, force: true})
   } catch (e) {
    // Some pip versions create metadata with sandbox-only ACLs. The same
    // sandbox can discard that fixed child, even if the host cannot read it.
    const packages = path.join(temp, 'packages')
    if ((await fs.realpath(packages)) !== packages) throw e
    await runner(temp, 'rmdir /s /q packages', AbortSignal.timeout(15000))
    await fs.rm(temp, {recursive: true, force: true})
   }
  }
  const env = {
   SystemRoot: process.env.SystemRoot,
   TEMP: temp,
   TMP: temp,
   HOME: temp,
   USERPROFILE: temp,
   APPDATA: temp,
   LOCALAPPDATA: temp,
   PIP_CONFIG_FILE: windows ? 'nul' : os.devNull,
   PATH: path.dirname(exe)
  }
  try {
   if (sources.has('pyproject.toml')) {
    let deps: unknown
    try {
     deps = JSON.parse(
      await invoke(
       exe,
       temp,
       ['-I', '-B', '-S', '-c', 'import json,sys,tomllib; print(json.dumps(tomllib.load(sys.stdin.buffer).get("project",{}).get("dependencies",[])))'],
       env,
       signal,
       sources.get('pyproject.toml')
      )
     )
    } catch {
     throw Error('Check pyproject.toml syntax and the installed Python version.')
    }
    if (!Array.isArray(deps) || deps.some(s => typeof s !== 'string')) throw Error(invalid)
    for (const entry of deps) requirements.add(requirement(entry))
   }
   if (pytest && !Array.from(requirements).some(s => /^pytest(?:$|[\[=!<>~])/i.test(s))) requirements.add('pytest')
   if (requirements.size > 256) throw Error('Reduce the Python dependency list to 256 packages or fewer.')
   try {
    await invoke(exe, temp, ['-I', '-B', '-S', '-c', stageRuntime], env, signal)
   } catch {
    throw Error('Cannot stage Python. Check the Windows Python installation and temporary disk space.')
   }
   const runtime = path.join(temp, 'runtime')
   const prefix =
    'set PYTHONNOUSERSITE=1&& set NoDefaultCurrentDirectoryInExePath=1&& set PATH=' +
    runtime +
    ';%PATH%&& set PYTHONPATH=' +
    path.join(temp, 'packages', 'Lib', 'site-packages') +
    '&& '
   if (!requirements.size) return {prefix, cleanup}

   await fs.writeFile(path.join(temp, 'packages.txt'), Array.from(requirements).join('\n'), {flag: 'wx'})
   signal.throwIfAborted()
   try {
    await invoke(
     exe,
     temp,
     [
      '-I',
      '-B',
      '-c',
      downloadWheels,
      ...pip.slice(4),
      'download',
      '--quiet',
      '--only-binary=:all:',
      '--index-url',
      'https://pypi.org/simple',
      '--dest',
      'wheels',
      '-r',
      'packages.txt'
     ],
     env,
     signal
    )
   } catch {
    throw Error('Cannot fetch Python wheels. Check PyPI connectivity, versions and Windows wheel availability.')
   }
   signal.throwIfAborted()
   const command = [
    'set TEMP=' + temp,
    'set TMP=' + temp,
    'set PIP_CONFIG_FILE=nul',
    path.join(runtime, 'python.exe') +
     ' ' +
     pip.join(' ') +
     ' install --no-index --only-binary=:all: --ignore-installed --no-compile --prefix packages --find-links wheels -r packages.txt'
   ]
   try {
    await runner(temp, command.join('&& '), signal)
   } catch {
    throw Error('Offline Python setup failed. Check wheel compatibility and sandbox access to the temporary directory.')
   }
   signal.throwIfAborted()
   return {prefix, cleanup}
  } catch (error) {
   await cleanup()
   signal.throwIfAborted()
   throw error
  }
 }
}

export const preparePython = pythonPreparation(installed, python)
