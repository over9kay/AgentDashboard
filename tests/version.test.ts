import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = (file: string) => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
const {version}: {version: string} = JSON.parse(read('package.json'))

test('the Codex client version matches package.json', () => {
 assert.equal(/\bclientInfo: \{[^}]*\bversion: '([^']*)'/.exec(read('engine/providers/runtime.ts'))?.[1], version)
})

test('the MCP server version matches package.json', () => {
 assert.equal(/\bserverInfo = \{[^}]*\bversion: '([^']*)'/.exec(read('integrations/remote/nexus-mcp.ts'))?.[1], version)
})

test('the lockfile carries the version of package.json', () => {
 const lock: {version?: string; packages?: Record<string, {version?: string}>} = JSON.parse(read('package-lock.json'))
 assert.deepEqual([lock.version, lock.packages?.['']?.version], [version, version])
})
