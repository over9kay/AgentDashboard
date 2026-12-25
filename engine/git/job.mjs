// Runs the command in NEXUS_COMMAND inside the sandbox and ends everything it started along with it. A page server that is started
// through a shell loses its parent and would otherwise keep its port, so the next tests would look at the pages of an earlier change.
// Windows does this for a job object: once the last handle to it closes, every process in it ends.
import {spawn} from 'node:child_process'
import {dlopen} from 'node:ffi'

const BASIC_AND_EXTENDED_LIMITS = 9
const KILL_ON_JOB_CLOSE = 0x2000

const {functions: windows} = dlopen('kernel32.dll', {
 CreateJobObjectW: {arguments: ['pointer', 'pointer'], return: 'pointer'},
 SetInformationJobObject: {arguments: ['pointer', 'i32', 'buffer', 'u32'], return: 'i32'},
 GetCurrentProcess: {arguments: [], return: 'pointer'},
 AssignProcessToJobObject: {arguments: ['pointer', 'pointer'], return: 'i32'}
})
// JOBOBJECT_EXTENDED_LIMIT_INFORMATION of 64-bit Windows, all zero except its LimitFlags.
const limits = Buffer.alloc(144)
limits.writeUInt32LE(KILL_ON_JOB_CLOSE, 16)
const job = windows.CreateJobObjectW(0n, 0n)
if (
 !job ||
 !windows.SetInformationJobObject(job, BASIC_AND_EXTENDED_LIMITS, limits, limits.length) ||
 !windows.AssignProcessToJobObject(job, windows.GetCurrentProcess())
) {
 throw Error('Nexus could not prepare this command, so it did not run.')
}

const {NEXUS_COMMAND: command, ...env} = process.env
// cmd.exe takes the line between the outer quotes as it is. This process holds the only handle to the job.
const child = spawn('cmd.exe', ['/d', '/s', '/c', '"' + command + '"'], {env, stdio: 'inherit', windowsVerbatimArguments: true})
child.once('exit', code => process.exit(code ?? 1))
