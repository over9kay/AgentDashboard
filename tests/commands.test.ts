import test from 'node:test'
import assert from 'node:assert/strict'
import {approvedFor, parseCommands, suggestCommands, workerChecks} from '../engine/verification/commands.ts'

const lint = {name: 'lint', command: 'npm.cmd run lint', minutes: 5}
const reasonOf = (input: unknown) => {
 const parsed = parseCommands(input)
 return parsed.ok ? 'accepted' : parsed.reason
}
const manifest = (scripts: unknown) => JSON.stringify({name: 'fixture', scripts})

test('a valid list is returned as a normalised copy with 10 minutes by default', () => {
 const raw = [
  {name: 'lint', command: '  npm.cmd run lint ', minutes: 5},
  {name: 'format-check', command: 'npm.cmd run format:check'}
 ]
 assert.deepEqual(parseCommands(raw), {
  ok: true,
  list: [
   {name: 'lint', command: 'npm.cmd run lint', minutes: 5},
   {name: 'format-check', command: 'npm.cmd run format:check', minutes: 10}
  ]
 })
 assert.deepEqual(parseCommands([]), {ok: true, list: []})
})

test('the limits themselves are accepted: 12 checks, 24 characters, 2000 characters, 1 and 30 minutes', () => {
 const twelve = Array.from({length: 12}, (_, i) => ({name: 'c' + i, command: 'echo ' + i, minutes: 1}))
 assert.deepEqual(parseCommands(twelve), {ok: true, list: twelve})
 const longest = [{name: 'a'.repeat(24), command: 'x'.repeat(2000), minutes: 30}]
 assert.deepEqual(parseCommands(longest), {ok: true, list: longest})
})

test('names are unique, lower case and never the reserved word check', () => {
 assert.equal(reasonOf([lint, {...lint, command: 'npm.cmd run other'}]), 'Two checks are named lint. Use each name once.')
 assert.equal(reasonOf([{...lint, name: 'check'}]), 'The name check is reserved for the test command of the project. Choose another name.')
 for (const name of ['Lint', 'a b', '1st', '-lint', 'lint!', 'lint\n', '', 'a'.repeat(25), 7, undefined])
  assert.equal(reasonOf([{...lint, name}]), 'Name each check with 1 to 24 lower-case letters, digits or hyphens, starting with a letter.', String(name))
})

test('a command is one line of at most 2000 characters', () => {
 for (const command of ['npm.cmd run lint\ndel *', 'npm.cmd run lint\r\n', 'a\0b', 'a\u2028b', '   ', '', 'x'.repeat(2001), ['npm'], undefined])
  assert.equal(reasonOf([{...lint, command}]), 'Enter one line of up to 2000 characters as the command of lint.', JSON.stringify(command))
})

test('minutes are whole numbers from 1 to 30', () => {
 for (const minutes of [0, 31, 1.5, '10', null, Number.NaN]) assert.equal(reasonOf([{...lint, minutes}]), 'Allow lint 1 to 30 minutes.', String(minutes))
})

test('a 13th check, unknown fields and anything that is not a list are refused', () => {
 const thirteen = Array.from({length: 13}, (_, i) => ({name: 'c' + i, command: 'echo ' + i, minutes: 1}))
 assert.equal(reasonOf(thirteen), 'Approve at most 12 checks.')
 assert.equal(reasonOf([{...lint, cwd: 'C:\\'}]), 'A check has only a name, a command and minutes.')
 for (const input of [undefined, null, 'lint', {0: lint}, [null], [['lint']]])
  assert.equal(reasonOf(input), 'Send the approved checks as a list.', JSON.stringify(input))
})

test('suggestions come from seven fixed script names and never repeat what a script contains', () => {
 const scripts = {
  test: 'node --test && del secrets.txt',
  build: 'vite build',
  deploy: 'wrangler deploy',
  'format:check': 'biome format .',
  lint: 'biome lint .',
  'test:ui': 'node ui.mjs',
  check: 'tsc',
  typecheck: 'tsc --noEmit',
  format: 'biome format --write .'
 }
 assert.deepEqual(suggestCommands(manifest(scripts)), [
  {name: 'lint', command: 'npm.cmd run lint', minutes: 10},
  {name: 'format', command: 'npm.cmd run format', minutes: 10},
  {name: 'format-check', command: 'npm.cmd run format:check', minutes: 10},
  {name: 'typecheck', command: 'npm.cmd run typecheck', minutes: 10},
  {name: 'npm-check', command: 'npm.cmd run check', minutes: 10},
  {name: 'build', command: 'npm.cmd run build', minutes: 10},
  {name: 'test', command: 'npm.cmd run test', minutes: 10}
 ])
})

test('every suggested list can be saved as it is', () => {
 const list = suggestCommands(manifest(Object.fromEntries(['lint', 'format', 'format:check', 'typecheck', 'check', 'build', 'test'].map(name => [name, 'x']))))
 assert.equal(list.length, 7)
 assert.deepEqual(parseCommands(list), {ok: true, list})
})

test('a manifest without usable scripts suggests nothing', () => {
 for (const text of ['', '{', 'null', '[]', '{"scripts":["lint"]}', manifest(null), manifest({lint: ''}), manifest({lint: {run: 'x'}}), manifest({serve: 'x'})])
  assert.deepEqual(suggestCommands(text), [], text)
})

test('a worker may call check first and only when the project has a test command', () => {
 assert.deepEqual(approvedFor({check: 'npm.cmd test', commands: [lint]}), [{name: 'check', command: 'npm.cmd test', minutes: 10}, lint])
 assert.deepEqual(approvedFor({check: 'npm.cmd test'}), [{name: 'check', command: 'npm.cmd test', minutes: 10}])
 assert.deepEqual(approvedFor({check: '  ', commands: [lint]}), [lint])
 assert.deepEqual(approvedFor({}), [])
})

test('workers may ask for nothing until the owner has saved a list, not even for the test command', () => {
 const own = {name: 'check', command: 'npm.cmd test', minutes: 10}
 assert.deepEqual(workerChecks({check: 'npm.cmd test'}), [])
 assert.deepEqual(workerChecks({check: 'npm.cmd test', commands: []}), [own])
 assert.deepEqual(workerChecks({check: 'npm.cmd test', commands: [lint]}), [own, lint])
 assert.deepEqual(workerChecks({commands: []}), [])
 for (const commands of ['lint', {length: 1, 0: lint}, null]) assert.deepEqual(workerChecks(JSON.parse(JSON.stringify({check: 'npm.cmd test', commands}))), [])
})

test('a damaged saved list approves nothing but the test command', () => {
 const damaged: unknown[] = ['lint', [lint, {name: 'lint', command: 'del *', minutes: 5}], [{...lint, command: 'a\nb'}], {length: 1, 0: lint}]
 for (const commands of damaged) {
  const board = JSON.parse(JSON.stringify({check: 'npm.cmd test', commands}))
  assert.deepEqual(approvedFor(board), [{name: 'check', command: 'npm.cmd test', minutes: 10}])
 }
})
