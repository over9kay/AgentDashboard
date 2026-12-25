import assert from 'node:assert/strict'
import test from 'node:test'
import {browserHint} from '../src/features/settings/browser-hint.ts'

test('browser tests that cannot run say why, and what to change', () => {
 assert.equal(browserHint({mode: 'verified', check: 'npm.cmd test'}), '')
 assert.equal(browserHint({mode: 'manual', check: 'npm.cmd test'}), '')
 assert.match(browserHint({mode: 'direct', check: 'npm.cmd test'}), /Direct automatic merging runs no browser tests\. Choose another merge mode/)
 for (const check of ['', '  ', undefined]) assert.match(browserHint({mode: 'manual', check}), /after the project test command, and this project has none/)
})
