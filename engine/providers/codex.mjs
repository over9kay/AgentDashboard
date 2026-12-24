import {installRoot} from '../root.ts'
import {spawn} from 'node:child_process'
import path from 'node:path'

const cli = path.join(installRoot, 'node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe')

// The npm executable is not part of the MSIX app. Let it provision its own
// Windows sandbox without changing the environment of Orbit or the desktop.
/**
 * @param {string} cwd
 * @param {readonly string[]} args
 * @param {Record<string, string>} [extra] Variables on top of the environment of Nexus
 */
export function launchCodex(cwd, args, extra) {
 const env = {...process.env, ...extra}
 // Keep a parent node:test runner from suppressing independent child suites.
 delete env.NODE_TEST_CONTEXT
 delete env.CODEX_WINDOWS_REGISTERED_CORE
 delete env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY
 const child = spawn(cli, args, {cwd, env, windowsHide: true})
 // Windows setup helpers can inherit pipe handles after codex.exe exits.
 // Drain any last JSON events, then release pipes still held by helpers.
 child.once('exit', () => {
  const timer = setTimeout(() => {
   child.stdout.destroy()
   child.stderr.destroy()
  }, 1500)
  timer.unref()
  child.once('close', () => clearTimeout(timer))
 })
 return child
}
