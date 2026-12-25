// The commands an owner has approved for the workers of a project. A worker only ever names one of them and Nexus runs it in the
// Windows sandbox, so a command never comes from the repository, a task or a model.
export type ApprovedCommand = {name: string; command: string; minutes: number}

export const COMMAND_NAME = /^[a-z][a-z0-9-]{0,23}$/
const MAX_COMMANDS = 12
const MAX_LENGTH = 2000
const MAX_MINUTES = 30
const DEFAULT_MINUTES = 10
// Workers call the project's own test command by this name.
const PROJECT_CHECK = 'check'
// cmd.exe ends a command at a line break, so what follows one would never have been shown as part of the approved line.
const breaks = /[\p{Cc}\p{Zl}\p{Zp}]/u
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Strict parser. Returns a normalized copy or the first problem in plain words. */
export function parseCommands(input: unknown): {ok: true; list: ApprovedCommand[]} | {ok: false; reason: string} {
 const refuse = (reason: string) => ({ok: false as const, reason})
 if (!Array.isArray(input) || !input.every(isRecord)) return refuse('Send the approved checks as a list.')
 if (input.length > MAX_COMMANDS) return refuse('Approve at most ' + MAX_COMMANDS + ' checks.')
 const list: ApprovedCommand[] = []
 for (const {name, command, minutes = DEFAULT_MINUTES, ...rest} of input) {
  if (Object.keys(rest).length) return refuse('A check has only a name, a command and minutes.')
  if (typeof name !== 'string' || !COMMAND_NAME.test(name))
   return refuse('Name each check with 1 to 24 lower-case letters, digits or hyphens, starting with a letter.')
  if (name === PROJECT_CHECK) return refuse('The name check is reserved for the test command of the project. Choose another name.')
  if (list.some(entry => entry.name === name)) return refuse('Two checks are named ' + name + '. Use each name once.')
  if (typeof command !== 'string' || !command.trim() || command.length > MAX_LENGTH || breaks.test(command))
   return refuse('Enter one line of up to ' + MAX_LENGTH + ' characters as the command of ' + name + '.')
  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES)
   return refuse('Allow ' + name + ' 1 to ' + MAX_MINUTES + ' minutes.')
  list.push({name, command: command.trim(), minutes})
 }
 return {ok: true, list}
}

// The package.json scripts worth offering, each with the name it is offered under. The commands are fixed here, so what a script
// contains never reaches one. The script "check" cannot keep its name, because workers use it for the project's test command.
const SUGGESTED = [
 ['lint', 'lint'],
 ['format', 'format'],
 ['format:check', 'format-check'],
 ['typecheck', 'typecheck'],
 ['check', 'npm-check'],
 ['build', 'build'],
 ['test', 'test']
] as const

/** Suggestions only. Nothing is approved until the owner saves it. */
export function suggestCommands(packageJson: string): ApprovedCommand[] {
 let manifest: unknown
 try {
  manifest = JSON.parse(packageJson)
 } catch {
  return []
 }
 const scripts = isRecord(manifest) ? manifest.scripts : undefined
 if (!isRecord(scripts)) return []
 const offered = (script: string) => {
  const text = Object.hasOwn(scripts, script) ? scripts[script] : ''
  return typeof text === 'string' && !!text.trim()
 }
 return SUGGESTED.filter(([script]) => offered(script)).map(([script, name]) => ({name, command: 'npm.cmd run ' + script, minutes: DEFAULT_MINUTES}))
}

/** Every approved command of a project, with its own test command first. The saved list is parsed again, so a damaged or edited workspace approves nothing by itself. */
export function approvedFor(b: {check?: string; commands?: ApprovedCommand[]}): ApprovedCommand[] {
 const saved = parseCommands(b.commands ?? [])
 const own = b.check?.trim() ? [{name: PROJECT_CHECK, command: b.check, minutes: DEFAULT_MINUTES}] : []
 return [...own, ...(saved.ok ? saved.list : [])]
}
/** What a worker may ask for: nothing until the owner has saved a list for the project. An empty one stands for the test command alone. */
export function workerChecks(b: {check?: string; commands?: ApprovedCommand[]}): ApprovedCommand[] {
 return Array.isArray(b.commands) ? approvedFor(b) : []
}
