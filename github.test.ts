import {test} from 'node:test'
import assert from 'node:assert/strict'
import {githubStatus} from './integrations/github/github.ts'

const repo = 'https://github.com/orbit-fixture/demo'
const origin = async () => repo

test('no CLI calls for missing, undetected or changed origins', async () => {
 let calls = 0
 const cli = async () => {
  calls++
  return '[]'
 }
 await assert.rejects(githubStatus('.', repo, {origin: async () => '', cli}), /No GitHub origin/)
 await assert.rejects(githubStatus('.', '', {origin, cli}), /Detect/)
 await assert.rejects(githubStatus('.', repo + '-other', {origin, cli}), /Detect/)
 assert.equal(calls, 0)
})

test('one read-only query returns bounded pull requests, CI and review decisions', async () => {
 const fixture = [
  {number: 3, title: 'Mixed checks', reviewDecision: 'CHANGES_REQUESTED', statusCheckRollup: [{status: 'IN_PROGRESS'}, {state: 'FAILURE'}]},
  {number: 4, title: 'Ready', reviewDecision: 'APPROVED', statusCheckRollup: [{state: 'SUCCESS'}, {conclusion: 'SKIPPED'}]},
  {number: 7, title: 'WIP', isDraft: true, latestReviews: [{state: 'APPROVED'}], statusCheckRollup: [{conclusion: '', status: 'QUEUED'}]},
  {number: 9, title: 'Initial', url: 'https://invalid.example/', author: {login: 'sensitive'}}
 ]
 const requests: string[][] = []
 const cli = async (args: string[]) => {
  requests.push(args)
  return JSON.stringify(fixture)
 }
 const data = await githubStatus('.', repo, {origin, cli})
 assert.equal(requests.length, 1)
 assert.deepEqual(requests[0].slice(0, 9), ['pr', 'list', '--repo', 'github.com/orbit-fixture/demo', '--state', 'open', '--limit', '20', '--json'])
 assert.equal(data.url, repo)
 assert.deepEqual(
  data.pulls.map(p => [p.ci, p.review]),
  [
   ['Failed', 'Changes requested'],
   ['Passed', 'Approved'],
   ['Pending', '1 approval'],
   ['No checks', 'No reviews']
  ]
 )
 assert.equal(data.pulls[2].draft, true)
 assert.doesNotMatch(JSON.stringify(data), /sensitive|invalid\.example/)
 const empty = await githubStatus('.', repo, {origin, cli: async () => '[]'})
 assert.deepEqual(empty.pulls, [])
})

test('normalization keeps the first 20 pulls in order, caps titles and drops metadata', async () => {
 const prefix = '0123456789'.repeat(30)
 const fixture = Array.from({length: 21}, (_, i) => ({
  number: 101 + ((i * 7) % 23),
  title: i === 19 ? prefix + 'extra' : `Pull ${i}`,
  author: {login: 'unrelated'}
 }))
 const cli = async () => JSON.stringify(fixture)
 const {pulls} = await githubStatus('.', repo, {origin, cli})
 assert.equal(pulls.length, 20)
 assert.equal(pulls[19].title, prefix)
 assert.ok(pulls.every(p => p.title.length <= 300))
 assert.deepEqual(
  pulls,
  fixture.slice(0, 20).map(({number, title}) => ({
   number,
   title: title.slice(0, 300),
   draft: false,
   ci: 'No checks',
   review: 'No reviews'
  }))
 )
})

test('CLI failures are actionable without exposing diagnostics', async () => {
 for (const [code, pattern] of [
  ['ENOENT', /Install GitHub CLI/],
  ['auth', /authentication/]
 ] as const) {
  const cli = async () => {
   throw Object.assign(Error('sensitive output'), {code})
  }
  await assert.rejects(githubStatus('.', repo, {origin, cli}), e => {
   assert.ok(e instanceof Error)
   assert.match(e.message, pattern)
   assert.doesNotMatch(e.message, /sensitive output/)
   return true
  })
 }
})

test('non-list check rollups with a length fail with the generic error, absent or empty ones have no checks', async () => {
 for (const statusCheckRollup of ['x', {length: 1}]) {
  const cli = async () => JSON.stringify([{number: 1, title: 'Malformed', statusCheckRollup}])
  await assert.rejects(githubStatus('.', repo, {origin, cli}), /Could not read pull requests/)
 }
 const fixture = [undefined, [], '', {length: 0}].map((statusCheckRollup, i) => ({number: i + 1, title: `Pull ${i}`, statusCheckRollup}))
 const {pulls} = await githubStatus('.', repo, {origin, cli: async () => JSON.stringify(fixture)})
 assert.deepEqual(
  pulls.map(p => p.ci),
  ['No checks', 'No checks', 'No checks', 'No checks']
 )
})

test('inherited property names are never review decisions', async () => {
 const fixture = ['constructor', '__proto__'].map((reviewDecision, i) => ({number: i + 1, title: `Pull ${i}`, reviewDecision}))
 const {pulls} = await githubStatus('.', repo, {origin, cli: async () => JSON.stringify(fixture)})
 assert.deepEqual(
  pulls.map(p => p.review),
  ['No reviews', 'No reviews']
 )
})

test('a CLI rejection with null gives the generic error', async () => {
 await assert.rejects(githubStatus('.', repo, {origin, cli: () => Promise.reject(null)}), /Could not read pull requests/)
})
