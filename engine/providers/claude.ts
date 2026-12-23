import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import type {AgentRun, RuntimeOptions, RuntimeResult} from './runtime.ts'
import {claudeLabel, claudeVersionIds, isClaudeVersion, parseClaude, sameVersion} from '../../src/shared/claude-models.ts'

const efforts = ['low', 'medium', 'high', 'xhigh', 'max']
// Each family maps to one fixed CLI alias. A run never retries with or accepts another family.
const families = new Map([
 ['claude-sonnet', {alias: 'sonnet', label: 'Claude Sonnet'}],
 ['claude-opus', {alias: 'opus', label: 'Claude Opus'}],
 ['claude-fable', {alias: 'fable', label: 'Claude Fable'}]
])
export function claudeModels() {
 return [...families.keys()].map(name => ({name, levels: [...efforts]}))
}
// Exact versions: the built-in list followed by the valid local additions, each with its own copy of the efforts.
export function claudeVersions(local?: unknown) {
 return claudeVersionIds(local).map(name => ({name, levels: [...efforts]}))
}
// Accept only the exact family followed by numeric version segments, such as claude-fable-5-2
// or a dated snapshot. Bare aliases, other families and look-alike prefixes or suffixes fail.
const reportedModel = (family: string, id: unknown) =>
 families.has(family) && typeof id === 'string' && id.length <= 128 && new RegExp('^' + family + '-[0-9]+(?:-[0-9]+)*$').test(id)
const accessDenied =
 /permission_error|authentication_(?:error|failed)|billing_error|forbidden|access denied|\b40[13]\b|invalid api key|\/login\b|(?:do|does|did) not have access|don'?t have access|not (?:available|included) (?:on|in|with) your/i
const unavailableModel =
 /not_found_error|\b404\b|issue with the selected model|(?:invalid|unknown|unsupported) model|model[^.\n]{0,80}\b(?:not found|does not exist|not exist|unavailable|not available|not supported)/i
// Classify CLI diagnostics without ever repeating them, because they can echo private prompt or account details.
function explain(label: string, text: string) {
 if (accessDenied.test(text))
  return (
   'Claude Code was denied access to ' +
   label +
   '. Confirm your Claude plan or organization allows ' +
   label +
   ', sign in again with the native Claude Code CLI, then retry. Nexus never falls back to another model.'
  )
 if (unavailableModel.test(text))
  return (
   label +
   ' is unavailable to this Claude Code installation or account. Update the native ' +
   'Claude Code CLI, confirm model access or choose another model in Nexus. Nexus never falls back to another model.'
  )
 return ''
}

type Launch = (cwd: string, args: string[]) => ChildProcessWithoutNullStreams
const launchCli: Launch = (cwd, args) => {
 // Pin the native user installation. Never resolve a project-local executable or
 // inherit API keys, endpoint overrides, debug flags or project credentials.
 const exe = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude')
 const env: NodeJS.ProcessEnv = {}
 for (const key of ['SystemRoot', 'WINDIR', 'USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'PATH', 'LANG']) {
  if (process.env[key]) env[key] = process.env[key]
 }
 return spawn(exe, args, {cwd, env, windowsHide: true, shell: false, stdio: 'pipe'})
}
const required = [
 '--restricted',
 '--safe-mode',
 '--strict-mcp-config',
 '--disable-slash-commands',
 '--no-session-persistence',
 '--permission-prompts',
 '--permission-mode',
 '--tools',
 '--effort'
]
const builtins = new Set(['cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring', 'cc-plugin-verbs'])
// A reported plugin entry is untrusted. A null entry still throws on access and fails as an invalid stream event.
type PluginEntry = {name?: unknown; source?: unknown}
const empty = (value: unknown) => Array.isArray(value) && value.length === 0

export function runClaude(opts: RuntimeOptions, launch: Launch = launchCli): AgentRun {
 let current: ChildProcessWithoutNullStreams | undefined,
  stopped = false
 const cancelled = 'Claude Code run stopped'
 function execute(args: string[], input: string, line: (text: string) => void) {
  return new Promise<void>((resolve, reject) => {
   let child: ChildProcessWithoutNullStreams
   try {
    child = launch(opts.cwd, args)
   } catch {
    return reject(Error('Could not launch the native Claude Code installation'))
   }
   current = child
   let failure: string | undefined
   const fail = (reason: string) => {
    if (failure) return
    failure = reason
    child.kill()
   }
   const lines = createInterface({input: child.stdout})
   lines.on('line', text => {
    if (stopped || failure || !text.trim()) return
    try {
     line(text)
    } catch {
     fail('Invalid Claude Code stream event')
    }
   })
   lines.on('error', () => fail('Could not read the Claude Code stream'))
   child.stderr.resume()
   child.stderr.on('error', () => fail('Claude Code stream disconnected'))
   child.stdin.on('error', () => fail('Claude Code refused prompt input'))
   child.on('error', () => reject(Error('Could not start or control the native Claude Code installation')))
   child.once('close', code => {
    current = undefined
    lines.close()
    if (stopped) reject(Error(cancelled))
    else if (failure) reject(Error(failure))
    else if (code !== 0) reject(Error('Claude Code exited unsuccessfully. Check local sign-in and restricted mode support.'))
    else resolve()
   })
   child.stdin.end(input)
  })
 }
 async function run(): Promise<RuntimeResult> {
  const requested = opts.model,
   family = families.get(requested),
   // An exact version passes the strict id shape. control.ts checks the offered list before launch.
   exact = !family && isClaudeVersion(requested)
  if (!(family || exact) || !efforts.includes(opts.effort))
   throw Error('Unsupported Claude model or effort. The selected model or effort is not available to this runtime, and Nexus never substitutes another model.')
  const label = family ? family.label : claudeLabel(requested)
  // A family keeps its family check. An exact version accepts only itself or its dated snapshot.
  const accepts = (id: unknown) => (family ? reportedModel(requested, id) : sameVersion(requested, id))
  const tools = ['Read', 'Glob', 'Grep']
  if (opts.write === true && !opts.coordinator) tools.push('Edit', 'Write')
  const mode = tools.includes('Edit') ? 'acceptEdits' : 'dontAsk'
  // Probe without input before disclosing the task to an older installation.
  const supported = new Set<string>()
  await execute(['--help'], '', line => {
   for (const flag of line.match(/--[a-z-]+/g) || []) supported.add(flag)
  })
  if (stopped) throw Error(cancelled)
  if (required.some(flag => !supported.has(flag))) throw Error('Claude Code lacks required restricted mode options. Update the CLI.')
  const args = [
   '--print',
   '--verbose',
   '--output-format',
   'stream-json',
   '--input-format',
   'text',
   '--restricted',
   '--safe-mode',
   '--strict-mcp-config',
   '--disable-slash-commands',
   '--no-session-persistence',
   '--permission-prompts',
   'none',
   '--permission-mode',
   mode,
   '--tools',
   tools.join(','),
   '--model',
   family ? family.alias : requested,
   '--effort',
   opts.effort
  ]
  let initialized = false,
   answer: RuntimeResult | undefined,
   problem = '',
   diagnostics = '',
   synthetic = false
  const rejectRun = (reason: string) => {
   if (!problem) {
    problem = reason
    current?.kill()
   }
  }
  const restricted = 'Claude Code did not confirm the requested tool and permission restrictions'
  const mismatch = family
   ? 'Claude Code reported a model outside the requested ' +
     family.label +
     ' family, so the requested model is unavailable. Nexus never falls back to another model.'
   : 'Claude Code reported a model other than the requested exact version ' +
     requested +
     ', so the requested model is unavailable. Nexus never falls back to another model.'
  // Optional identifiers are validated whenever the CLI reports them.
  const matches = (id: unknown) => id === undefined || accepts(id)
  const note = (value: unknown) => {
   if (typeof value === 'string' && diagnostics.length < 8192) diagnostics += '\n' + value.slice(0, 4096)
  }
  opts.onEvent({type: 'backend', text: 'claude'})
  if (stopped) throw Error(cancelled)
  try {
   await execute(args, opts.prompt, line => {
    const packet = JSON.parse(line)
    if (problem) return
    if (packet.type === 'system' && packet.subtype === 'init') {
     if (initialized) return rejectRun(restricted)
     // The initialized model is mandatory and must belong to the requested family or be the requested version.
     if (!accepts(packet.model)) {
      // Record a well-formed reported id as evidence. A malformed value is never repeated.
      if (parseClaude(packet.model)) opts.onEvent({type: 'model', text: 'Claude Code model', data: {model: packet.model}})
      return rejectRun(mismatch)
     }
     if (
      packet.permissionMode !== mode ||
      !Array.isArray(packet.tools) ||
      packet.tools.some((name: string) => !tools.includes(name)) ||
      !empty(packet.mcp_servers) ||
      !empty(packet.skills) ||
      !empty(packet.slash_commands) ||
      !Array.isArray(packet.plugins) ||
      packet.plugins.some((p: PluginEntry) => typeof p.name !== 'string' || !builtins.has(p.name) || p.source !== p.name + '@builtin')
     ) {
      return rejectRun(restricted)
     }
     initialized = true
     // The CLI reports the versioned model it runs. It does not report effort, so the caller records the request.
     opts.onEvent({type: 'model', text: 'Claude Code model', data: {model: packet.model}})
    } else if (packet.type === 'assistant') {
     if (!initialized) return rejectRun('Claude Code did not confirm restricted initialization')
     // Claude Code marks locally generated error notices as <synthetic>. They may explain
     // access failures but can never carry tool calls or count as model output.
     const local = packet.message.model === '<synthetic>'
     if (!(local || matches(packet.message.model)) || !matches(packet.model)) return rejectRun(mismatch)
     if (local) {
      synthetic = true
      note(packet.error)
     }
     for (const part of packet.message.content) {
      if (local) {
       if (part.type === 'tool_use') return rejectRun(mismatch)
       if (part.type === 'text') note(part.text)
       continue
      }
      if (part.type !== 'tool_use') continue
      if (!tools.includes(part.name)) return rejectRun('Claude Code requested a disabled tool')
      opts.onEvent({type: 'info', text: 'Claude Code · ' + part.name})
     }
    } else if (packet.type === 'result') {
     const used = packet.modelUsage
     if (
      !matches(packet.model) ||
      (used !== undefined && (!used || typeof used !== 'object' || Array.isArray(used) || Object.keys(used).some(id => !accepts(id))))
     ) {
      return rejectRun(mismatch)
     }
     if (packet.permission_denials?.length) return rejectRun('Claude Code was denied a required permission. Review the assignment locally.')
     if (packet.is_error || packet.subtype !== 'success') {
      note(packet.result)
      if (Array.isArray(packet.errors)) packet.errors.forEach(note)
      return rejectRun(explain(label, diagnostics) || 'Claude Code reported a failed turn. Check sign-in, plan limits and permissions.')
     }
     // Never return a local access or availability notice as the model's answer.
     const notice = synthetic ? explain(label, diagnostics) : ''
     if (notice) return rejectRun(notice)
     if (!initialized || answer || typeof packet.result !== 'string' || !packet.result.trim()) return rejectRun('Invalid or unconfirmed Claude Code result')
     const usage = packet.usage || {}
     const tokens = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce(
      (sum, key) => sum + (Number.isSafeInteger(usage[key]) && usage[key] >= 0 ? usage[key] : 0),
      0
     )
     answer = {text: packet.result, backend: 'claude', tokens}
    }
   })
  } catch (error) {
   if (stopped) throw error
   if (problem) throw Error(problem)
   // A local notice followed by an unsuccessful exit still gets an actionable explanation.
   const notice = explain(label, diagnostics)
   throw notice ? Error(notice) : error
  }
  if (stopped) throw Error(cancelled)
  if (!answer) throw Error('Claude Code closed without a final result')
  opts.onEvent({type: 'usage', text: 'Claude Code usage', data: {tokens: answer.tokens}})
  return answer
 }
 return {
  result: run(),
  stop() {
   if (!stopped) {
    stopped = true
    current?.kill()
   }
  },
  async steer() {
   throw Error('Claude Code does not support live steering in restricted print mode')
  },
  async approve() {
   throw Error('Claude Code permission prompts are disabled')
  }
 }
}
