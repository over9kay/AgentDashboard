import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'

// Run on a trusted second machine with an existing SSH login to the ORBIT host.
/** @param {string} target */
export function tunnel(target) {
 if (!/^(?:[\w][\w.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(target || '')) throw Error('Use an SSH host alias or user@hostname')
 return ['-N', '-T', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-L', '127.0.0.1:4782:127.0.0.1:4782', target]
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
 const options = tunnel(process.argv[2])
 console.log('After SSH authentication, open http://127.0.0.1:4782/ on this computer. Press Ctrl+C to disconnect.')
 const child = spawn('ssh', options, {stdio: 'inherit'})
 child.on('error', e => {
  console.error(e.message)
  process.exitCode = 1
 })
 child.on('exit', code => {
  process.exitCode = code ?? 1
 })
}
