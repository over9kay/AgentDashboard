import test from 'node:test'
import assert from 'node:assert/strict'
import {describeLocal, EFFORTS} from '../src/shared/contract.ts'
import {DELIVERY_DEFAULTS, parseDelivery} from '../src/shared/delivery.ts'
import type {DeliverySettings} from '../src/shared/delivery.ts'
import {changes, EFFORT_CHOICES, fromForm, panelAvailable, summary, toForm} from '../src/features/settings/delivery-settings.ts'
import type {DeliveryForm} from '../src/features/settings/delivery-settings.ts'

const OFF = 'All delivery options are off. Nexus integrates one candidate at a time, as in 3.7.'

function settingsOf(raw: unknown): DeliverySettings {
 const parsed = parseDelivery(raw)
 assert.ok(parsed.ok)
 return parsed.settings
}

const full = settingsOf(DELIVERY_DEFAULTS)
const singles = Object.entries(DELIVERY_DEFAULTS).map(([name, value]) => ({name, settings: settingsOf({[name]: value})}))

function reasonFor(edit: Partial<DeliveryForm>): string {
 const result = fromForm({...toForm({}), ...edit})
 assert.equal(result.ok, false, `accepted ${JSON.stringify(edit)}`)
 return result.ok ? '' : result.reason
}

test('panelAvailable needs a valid descriptor that advertises deliverySettings', () => {
 const base = {...describeLocal(), features: ['state', 'tasks']}
 const offered = {...base, features: [...base.features, 'deliverySettings']}
 assert.equal(panelAvailable(undefined), false)
 assert.equal(panelAvailable(null), false)
 assert.equal(panelAvailable('deliverySettings'), false)
 assert.equal(panelAvailable({features: ['deliverySettings']}), false, 'an incomplete descriptor')
 assert.equal(panelAvailable({...offered, path: 'x'}), false, 'an unexpected field')
 assert.equal(panelAvailable(base), false)
 assert.equal(panelAvailable(offered), true)
})

test('toForm of empty settings has every section off with the default values', () => {
 assert.deepEqual(toForm({}), {
  reviewOn: false,
  parallel: 3,
  batchOn: false,
  batchMax: 4,
  scheduleOn: false,
  unlockFirst: true,
  backpressure: 4,
  timeoutsOn: false,
  queueMinutes: 240,
  reviewMinutes: 30,
  effortOn: false,
  'routine-review': 'medium',
  implementation: 'high',
  qa: 'high',
  architecture: 'max',
  'sensitive-review': 'max',
  sensitivePaths: '',
  recoveryOn: false,
  cacheOn: false
 })
 assert.deepEqual(fromForm(toForm({})), {ok: true, settings: {}})
})

test('a section stored with its own switch off is shown as off and is not sent', () => {
 const stored: DeliverySettings = {batch: {enabled: false, max: 7}, recovery: {resumeInterrupted: false}, cache: {reuse: false}}
 assert.deepEqual(toForm(stored), toForm({}))
 assert.deepEqual(fromForm(toForm(stored)), {ok: true, settings: {}})
 assert.deepEqual(summary(stored), [OFF])
})

test('settings round-trip through the form', () => {
 assert.deepEqual(fromForm(toForm(full)), {ok: true, settings: full})
 assert.equal(singles.length, 7)
 for (const {name, settings} of singles) {
  assert.deepEqual(Object.keys(settings), [name])
  assert.deepEqual(fromForm(toForm(settings)), {ok: true, settings}, name)
 }
 const custom = settingsOf({
  review: {parallel: 1},
  batch: {enabled: true, max: 8},
  schedule: {unlockFirst: false, backpressure: 0},
  timeouts: {queueMinutes: 1, reviewMinutes: 1440},
  effort: {
   enabled: true,
   table: {'routine-review': 'low', implementation: 'medium', qa: 'xhigh', architecture: 'ultra', 'sensitive-review': 'high'},
   sensitivePaths: ['src/billing', 'docs/legal notes']
  }
 })
 assert.deepEqual(fromForm(toForm(custom)), {ok: true, settings: custom})
})

test('sensitive paths are read one per line without blank lines or duplicates', () => {
 const result = fromForm({...toForm({}), effortOn: true, sensitivePaths: ' src/billing \r\n\r\ndocs\nsrc/billing\n'})
 assert.ok(result.ok)
 assert.deepEqual(result.settings.effort?.sensitivePaths, ['src/billing', 'docs'])
})

test('out-of-range and unsafe input returns the reason of the parser', () => {
 assert.equal(reasonFor({reviewOn: true, parallel: 5}), 'review.parallel must be a whole number from 1 to 4')
 assert.equal(reasonFor({reviewOn: true, parallel: Number.NaN}), 'review.parallel must be a whole number from 1 to 4')
 assert.equal(reasonFor({batchOn: true, batchMax: 1}), 'batch.max must be a whole number from 2 to 8')
 assert.equal(reasonFor({scheduleOn: true, backpressure: 17}), 'schedule.backpressure must be a whole number from 0 to 16')
 assert.equal(reasonFor({timeoutsOn: true, queueMinutes: 0}), 'timeouts.queueMinutes must be a whole number from 1 to 1440')
 assert.equal(reasonFor({timeoutsOn: true, reviewMinutes: 2.5}), 'timeouts.reviewMinutes must be a whole number from 1 to 1440')
 assert.match(reasonFor({effortOn: true, qa: 'extreme'}), /^effort\.table\.qa must be one of /)
 for (const path of ['../secret', 'C:\\Windows', '/etc', 'src/*.ts']) {
  assert.match(reasonFor({effortOn: true, sensitivePaths: `docs\n${path}`}), /^effort\.sensitivePaths\[1\] must be a project-relative path/, path)
 }
 assert.deepEqual(fromForm({...toForm({}), parallel: 99, sensitivePaths: '../secret'}), {ok: true, settings: {}}, 'values of a section that is off are ignored')
})

test('summary describes empty, single and full settings', () => {
 assert.deepEqual(summary({}), [OFF])
 assert.deepEqual(summary({review: {parallel: 3}}), [
  'Up to 3 independent reviews run at the same time. The branch still advances one verified commit at a time.'
 ])
 assert.deepEqual(summary({review: {parallel: 1}}), ['Independent reviews run one at a time. The branch still advances one verified commit at a time.'])
 assert.deepEqual(summary({schedule: {unlockFirst: false, backpressure: 1}}), ['New builders wait while the integration queue holds 1 run or more.'])
 assert.deepEqual(summary({schedule: {unlockFirst: false, backpressure: 0}}), ['Scheduling has no active rule, so tasks start as in 3.7.'])
 for (const {name, settings} of singles) {
  const lines = summary(settings)
  assert.ok(lines.length > 0 && !lines.includes(OFF), name)
  for (const line of lines) assert.ok(summary(full).includes(line), `${name}: ${line}`)
 }
 assert.deepEqual(
  summary(full),
  singles.flatMap(({settings}) => summary(settings))
 )
 const effort = {...settingsOf({effort: DELIVERY_DEFAULTS.effort}).effort, sensitivePaths: ['src/billing', 'docs']}
 assert.deepEqual(summary(settingsOf({effort})), [
  'Effort follows the type of work (Routine review: Medium, Implementation: High, QA: High, Architecture: Max, Sensitive review: Max).',
  'Changes in 2 configured paths also count as sensitive.'
 ])
})

test('summary names a crash or a forced exit only when interrupted runs resume', () => {
 const line = 'After a crash or a forced exit, interrupted runs resume once Nexus has compared them with Git.'
 assert.deepEqual(summary({recovery: {resumeInterrupted: true}}), [line])
 assert.ok(summary(full).includes(line))
 for (const recovery of [undefined, {resumeInterrupted: false}]) {
  const lines = summary({...full, recovery})
  assert.equal(lines.length, summary(full).length - 1)
  assert.ok(!lines.some(text => /interrupted runs/i.test(text)))
 }
})

test('changes lists only the sections that go from off to on', () => {
 assert.deepEqual(changes({}, full), [
  'Parallel reviews',
  'Batch integration',
  'Scheduling',
  'Time limits',
  'Adaptive effort',
  'Recovery',
  'Dependencies'
 ])
 assert.deepEqual(changes(full, {}), [])
 assert.deepEqual(changes(full, full), [])
 assert.deepEqual(changes({review: {parallel: 2}}, {review: {parallel: 4}, cache: {reuse: true}}), ['Dependencies'])
 assert.deepEqual(changes({batch: {enabled: false, max: 4}}, {batch: {enabled: true, max: 4}}), ['Batch integration'])
 assert.deepEqual(changes({cache: {reuse: true}}, {recovery: {resumeInterrupted: false}}), [])
})

test('every known effort is offered with a label', () => {
 assert.deepEqual(
  EFFORT_CHOICES.map(choice => choice.id),
  [...EFFORTS]
 )
 for (const choice of EFFORT_CHOICES) assert.notEqual(choice.label, choice.id)
})
