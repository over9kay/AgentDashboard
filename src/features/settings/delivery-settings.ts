// The form model and wording of the per-project Delivery panel. Pure data and functions only.
// The panel only sends a request: parseDelivery checks every value here and the engine validates it again before storing it.

import {DELIVERY_DEFAULTS, parseDelivery} from '../../shared/delivery.ts'
import type {DeliverySettings} from '../../shared/delivery.ts'
import {EFFORTS, validateDescriptor} from '../../shared/contract.ts'
import {DEFAULT_TABLE} from '../../shared/effort-route.ts'
import type {EffortTable, TableRule} from '../../shared/effort-route.ts'

type Section = keyof DeliverySettings

/** Every value of the panel in one flat object. The effort table keeps its rule ids as keys; sensitivePaths holds one path per line. */
export type DeliveryForm = Record<TableRule, string> & {
 reviewOn: boolean
 parallel: number
 batchOn: boolean
 batchMax: number
 scheduleOn: boolean
 unlockFirst: boolean
 backpressure: number
 timeoutsOn: boolean
 queueMinutes: number
 reviewMinutes: number
 effortOn: boolean
 sensitivePaths: string
 recoveryOn: boolean
 cacheOn: boolean
}

const SECTIONS: readonly Section[] = ['review', 'batch', 'schedule', 'timeouts', 'effort', 'recovery', 'cache']

export const SECTION_TITLES: Readonly<Record<Section, string>> = {
 review: 'Parallel reviews',
 batch: 'Batch integration',
 schedule: 'Scheduling',
 timeouts: 'Time limits',
 effort: 'Adaptive effort',
 recovery: 'Recovery',
 cache: 'Dependencies'
}

export const EFFORT_RULES: readonly (readonly [TableRule, string])[] = [
 ['routine-review', 'Routine review'],
 ['implementation', 'Implementation'],
 ['qa', 'QA'],
 ['architecture', 'Architecture'],
 ['sensitive-review', 'Sensitive review']
]

const EFFORT_LABELS = new Map([
 ['low', 'Low'],
 ['medium', 'Medium'],
 ['high', 'High'],
 ['xhigh', 'Extra high'],
 ['max', 'Max'],
 ['ultra', 'Ultra']
])
const effortLabel = (id: string) => EFFORT_LABELS.get(id) ?? id

export const EFFORT_CHOICES: readonly {id: string; label: string}[] = EFFORTS.map(id => ({id, label: effortLabel(id)}))

/** True only for a valid engine descriptor that advertises the deliverySettings feature. */
export function panelAvailable(engineContract: unknown): boolean {
 const parsed = validateDescriptor(engineContract)
 return parsed.ok && parsed.descriptor.features.includes('deliverySettings')
}

// A stored section whose own switch is false behaves like a missing one, so it counts as off.
function isOn(settings: DeliverySettings, section: Section): boolean {
 switch (section) {
  case 'batch':
   return settings.batch?.enabled === true
  case 'effort':
   return settings.effort?.enabled === true
  case 'recovery':
   return settings.recovery?.resumeInterrupted === true
  case 'cache':
   return settings.cache?.reuse === true
  default:
   return settings[section] !== undefined
 }
}

/** The form for saved settings. A section that is off shows the suggested default values. */
export function toForm(settings: DeliverySettings): DeliveryForm {
 const review = settings.review ?? DELIVERY_DEFAULTS.review
 const batch = settings.batch?.enabled ? settings.batch : DELIVERY_DEFAULTS.batch
 const schedule = settings.schedule ?? DELIVERY_DEFAULTS.schedule
 const timeouts = settings.timeouts ?? DELIVERY_DEFAULTS.timeouts
 const effort = settings.effort?.enabled ? settings.effort : null
 const table: EffortTable = effort ? effort.table : DEFAULT_TABLE
 const paths = effort ? effort.sensitivePaths : DELIVERY_DEFAULTS.effort.sensitivePaths
 return {
  reviewOn: isOn(settings, 'review'),
  parallel: review.parallel,
  batchOn: isOn(settings, 'batch'),
  batchMax: batch.max,
  scheduleOn: isOn(settings, 'schedule'),
  unlockFirst: schedule.unlockFirst,
  backpressure: schedule.backpressure,
  timeoutsOn: isOn(settings, 'timeouts'),
  queueMinutes: timeouts.queueMinutes,
  reviewMinutes: timeouts.reviewMinutes,
  effortOn: isOn(settings, 'effort'),
  'routine-review': table['routine-review'],
  implementation: table.implementation,
  qa: table.qa,
  architecture: table.architecture,
  'sensitive-review': table['sensitive-review'],
  sensitivePaths: paths.join('\n'),
  recoveryOn: isOn(settings, 'recovery'),
  cacheOn: isOn(settings, 'cache')
 }
}

/** The settings to send, built from the sections that are on, or the parser's reason. Values of a section that is off are ignored. */
export function fromForm(form: DeliveryForm): ReturnType<typeof parseDelivery> {
 const settings: DeliverySettings = {}
 if (form.reviewOn) settings.review = {parallel: form.parallel}
 if (form.batchOn) settings.batch = {enabled: true, max: form.batchMax}
 if (form.scheduleOn) settings.schedule = {unlockFirst: form.unlockFirst, backpressure: form.backpressure}
 if (form.timeoutsOn) settings.timeouts = {queueMinutes: form.queueMinutes, reviewMinutes: form.reviewMinutes}
 if (form.effortOn) {
  settings.effort = {
   enabled: true,
   table: {
    'routine-review': form['routine-review'],
    implementation: form.implementation,
    qa: form.qa,
    architecture: form.architecture,
    'sensitive-review': form['sensitive-review']
   },
   sensitivePaths: form.sensitivePaths
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line !== '')
  }
 }
 if (form.recoveryOn) settings.recovery = {resumeInterrupted: true}
 if (form.cacheOn) settings.cache = {reuse: true}
 return parseDelivery(settings)
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Plain sentences about the options that are on, one entry per effect. */
export function summary(settings: DeliverySettings): string[] {
 const {review, batch, schedule, timeouts, effort, recovery, cache} = settings
 const lines: string[] = []
 if (review) {
  const reviews = review.parallel === 1 ? 'Independent reviews run one at a time.' : `Up to ${review.parallel} independent reviews run at the same time.`
  lines.push(`${reviews} The branch still advances one verified commit at a time.`)
 }
 if (batch?.enabled) lines.push(`Up to ${batch.max} changes are tested together. Each change is still reviewed on its own, and so is the combined result.`)
 if (schedule) {
  if (schedule.unlockFirst) lines.push('Among ready tasks of equal priority, the ones that unlock the most work start first.')
  if (schedule.backpressure > 0) lines.push(`New builders wait while the integration queue holds ${count(schedule.backpressure, 'run')} or more.`)
  if (!schedule.unlockFirst && schedule.backpressure === 0) lines.push('Scheduling has no active rule, so tasks start as in 3.7.')
 }
 if (timeouts) {
  const queue = count(timeouts.queueMinutes, 'minute')
  lines.push(`A run may wait up to ${queue} to integrate, and a review may take up to ${count(timeouts.reviewMinutes, 'minute')}.`)
 }
 if (effort?.enabled) {
  const levels = EFFORT_RULES.map(([rule, label]) => `${label}: ${effortLabel(effort.table[rule])}`).join(', ')
  lines.push(`Effort follows the type of work (${levels}).`)
  if (effort.sensitivePaths.length) lines.push(`Changes in ${count(effort.sensitivePaths.length, 'configured path')} also count as sensitive.`)
 }
 if (recovery?.resumeInterrupted) lines.push('After a crash or a forced exit, interrupted runs resume once Nexus has compared them with Git.')
 if (cache?.reuse) lines.push('Verified dependency installs are reused as separate copies.')
 return lines.length ? lines : ['All delivery options are off. Nexus integrates one candidate at a time, as in 3.7.']
}

/** The titles of the sections that are off before and on after. */
export function changes(before: DeliverySettings, after: DeliverySettings): string[] {
 return SECTIONS.filter(section => isOn(after, section) && !isOn(before, section)).map(section => SECTION_TITLES[section])
}
