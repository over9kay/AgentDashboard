// Runs the attempts of several models at one step, has them compared, and hands the owner's pick to the normal merge.
// The rules are in contest.ts. A step follows its attempts: every look at the queue brings it in line with them, so whatever
// ends, stops or restarts an attempt needs no knowledge of contests.

import {setTimeout as delay} from 'node:timers/promises'
import * as git from '../git/git2.ts'
import {REFUSALS} from '../../integrations/remote/remote-control.ts'
import {beginContest, changeSize, closeContest, comparePrompt, contestStatus, parsePick, type Candidate} from './contest.ts'
import type {ControlBoard, ControlRun, ControlTask} from './control.ts'

type Ports = {
 /** Whether nothing new may start in the project now, because it is paused, over its budget or being verified. */
 held: (b: ControlBoard) => boolean
 /** Whether every slot is taken. */
 full: (b: ControlBoard) => boolean
 stop: (r: ControlRun, reason: string) => void
 finish: (b: ControlBoard, r: ControlRun, status: string, text: string) => void
 /** Opens a read-only run of the project's Reviewer at the step. Throws when the project has none. */
 review: (b: ControlBoard, t: ControlTask) => ControlRun
 ask: (b: ControlBoard, r: ControlRun, cwd: string, prompt: string) => Promise<string>
 integrate: (b: ControlBoard, r: ControlRun) => void
 /** Removes the folders of runs nobody needs any more. */
 discard: (b: ControlBoard, runs: ControlRun[]) => void
 log: (b: ControlBoard, title: string, text: string, r: ControlRun | undefined, type: string, task?: string) => void
}

const STOPPED = 'Stopped by operator'
const OUTDATED =
 'An attempt changed while the reviewer compared them, so this comparison is not used. The attempts are compared again when all of them are ready.'
const outcomes: Record<string, string> = {
 'Awaiting approval': 'The attempts are ready. Choose one of them.',
 Failed: 'No attempt passed its checks.',
 Stopped: 'The attempts were stopped.',
 Interrupted: 'The attempts were interrupted.',
 Succeeded: 'No attempt found anything to change.'
}
const waits = (t: ControlTask) => ['Planned', 'Retrying'].includes(t.status)
const check: (ok: unknown, message: string) => asserts ok = (ok, message) => {
 if (!ok) throw Error(message)
}

export function attemptRunner(ports: Ports) {
 const attemptsOf = (b: ControlBoard, t: ControlTask) => b.tasks.filter(a => t.contest?.attempts?.includes(a.id))
 const runOf = (b: ControlBoard, a: ControlTask) => b.runs.find(r => r.task === a.id && r.main)
 const comparison = (b: ControlBoard, t: ControlTask) => b.runs.find(r => r.live && r.comparison && r.task === t.id)
 /** The runs the owner can pick from, in the order of the attempts. */
 const candidates = (b: ControlBoard, t: ControlTask) =>
  attemptsOf(b, t).flatMap(a => {
   const r = runOf(b, a)
   return r && !r.live && r.status === 'Awaiting approval' && r.candidate && r.pending === r.candidate ? [r] : []
  })

 async function describe(b: ControlBoard, r: ControlRun): Promise<Candidate> {
  return {...changeSize(r), attempt: r.task ?? '', check: r.checkStatus ?? 'none is set up for this project', patch: await git.diff(b.root, r)}
 }
 // The recommendation only helps the owner, so anything that goes wrong here leaves the choice open without one.
 async function compare(b: ControlBoard, t: ControlTask, runs: ControlRun[]) {
  const {contest} = t
  if (!contest) return
  // The owner can continue an attempt while the reviewer reads. Its change is then another one, or not ready yet, so
  // nothing the reviewer says or fails at counts any more, and the attempts are compared again once all are ready.
  const changes = (list: ControlRun[]) => list.map(run => run.id + ' ' + run.candidate).join()
  const read = changes(runs)
  const current = () => t.contest === contest && changes(candidates(b, t)) === read
  let r: ControlRun | undefined
  try {
   r = ports.review(b, t)
   const described = await Promise.all(runs.map(run => describe(b, run)))
   const answer = await ports.ask(b, r, b.root, comparePrompt(t, described))
   if (!current()) {
    ports.finish(b, r, 'Succeeded', OUTDATED)
    return
   }
   const pick = parsePick(
    answer,
    described.map(({attempt}) => attempt)
   )
   check(pick, 'The reviewer named no attempt. Compare them yourself.')
   contest.recommendation = pick
   contest.compared = true
   ports.finish(b, r, 'Succeeded', pick.reasons)
  } catch (e) {
   const reason = e instanceof Error ? e.message : String(e)
   // After a restart of Nexus the reviewer is asked again.
   if (current()) contest.compared = r?.stop !== 'Server shutting down'
   if (r) ports.finish(b, r, r.stop ? 'Stopped' : 'Failed', r.stop || reason)
   else ports.log(b, 'Coordinator', 'The attempts could not be compared. ' + reason, undefined, 'info', t.id)
  }
 }

 function end(b: ControlBoard, t: ControlTask, picked?: ControlRun) {
  const judge = comparison(b, t)
  if (judge) ports.stop(judge, STOPPED)
  ports.discard(b, closeContest(b, t.id, t.contest?.attempts ?? [], picked))
 }
 function follow(b: ControlBoard, t: ControlTask) {
  const {contest} = t
  if (!contest) return
  // The owner reset, finished or archived the step, which is possible only while no attempt works or waits for an answer.
  if (t.archivedAt || ['Planned', 'Succeeded'].includes(t.status)) {
   end(b, t)
   return
  }
  const steps = attemptsOf(b, t)
  b.auto.push(...steps.filter(a => waits(a) && !b.auto.includes(a.id)).map(a => a.id))
  let status = contestStatus(steps.map(a => a.status))
  if (status === 'Awaiting approval' && !contest.compared) {
   const ready = candidates(b, t)
   if (ready.length < 2) {
    if (ready[0]?.task) contest.recommendation = {attempt: ready[0].task, reasons: 'It is the only attempt that can be merged.'}
    contest.compared = true
   } else if (comparison(b, t)) status = 'Running'
   else if (!ports.held(b)) {
    status = 'Running'
    if (!ports.full(b)) void compare(b, t, ready)
   }
  }
  if (t.status === status) return
  t.status = status
  if (status === 'Succeeded') t.completedAt = Date.now()
  if (outcomes[status]) ports.log(b, 'Coordinator', t.title + ' · ' + outcomes[status], undefined, 'state', t.id)
  if (status === 'Succeeded') end(b, t)
 }
 /** Brings every step that several models work on in line with its attempts. */
 function settle(b: ControlBoard) {
  for (const t of b.tasks.filter(t => t.contest?.attempts)) follow(b, t)
  // The step of these attempts was removed, or no longer knows them.
  const known = new Set(b.tasks.flatMap(t => t.contest?.attempts ?? []))
  const left = b.tasks.filter(a => a.kind === 'attempt' && !known.has(a.id))
  for (const a of left) ports.discard(b, closeContest(b, a.parent, [a.id]))
 }

 /** Replaces a step by its attempts and returns them. An earlier contest that ended without a pick makes room. */
 function begin(b: ControlBoard, t: ControlTask, profile: string, focus: string): ControlTask[] {
  if (t.contest?.attempts) end(b, t)
  const steps = beginContest(b, t)
  for (const step of steps) Object.assign(step, {profile}, focus ? {focus} : {})
  return steps
 }
 /** Stops whatever still works or waits at the step. What is finished can still be picked. */
 function stop(b: ControlBoard, t: ControlTask) {
  const steps = attemptsOf(b, t).filter(a => a.status === 'Running' || waits(a))
  const judge = comparison(b, t)
  check(t.contest && (steps.length || judge), 'No active run')
  t.contest.compared = true
  const ids = steps.map(a => a.id)
  b.auto = b.auto.filter(id => !ids.includes(id))
  for (const a of steps) {
   const r = runOf(b, a)
   if (r?.live) ports.stop(r, STOPPED)
   else Object.assign(a, {status: 'Stopped', retryAt: 0, retryRun: null})
  }
  if (judge) ports.stop(judge, STOPPED)
 }
 /** Ends the contest without a pick. */
 function decline(b: ControlBoard, t: ControlTask) {
  check(!attemptsOf(b, t).some(a => a.status === 'Running' || waits(a)), 'An attempt is still working. Stop the step first.')
  check(candidates(b, t).length, 'No attempt waits for your choice')
  end(b, t)
  t.status = 'Stopped'
 }
 /** Hands one attempt to the step and lets it go through the normal merge of the project. Nothing changes when it is refused. */
 async function choose(b: ControlBoard, t: ControlTask | undefined, attempt: unknown, candidate: unknown, remote = false) {
  const picked = () => {
   check(t && !t.archivedAt && t.contest?.attempts, 'No models work on this step')
   const a = attemptsOf(b, t).find(a => a.id === attempt)
   check(a, 'Unknown attempt')
   check(!attemptsOf(b, t).some(a => a.status === 'Running' || waits(a)), 'An attempt is still working. Choose when all of them are done.')
   const r = candidates(b, t).find(r => r.task === a.id)
   check(r && r.candidate === candidate, REFUSALS.candidateChanged)
   // From the website the owner picks only an attempt that was shown there completely.
   check(!remote || r.remoteSeen === candidate, REFUSALS.approveAtPc)
   check(b.mode !== 'verified' || b.check, 'Restore a verification command first')
   check(!b.runs.some(o => o.live && o.task === t.id && !o.comparison), 'Another worker still reads this step. Choose when it is done.')
   return {t, r}
  }
  let choice = picked()
  const judge = comparison(b, choice.t)
  if (judge) {
   ports.stop(judge, 'The owner has chosen')
   while (judge.live) await delay(50)
   choice = picked()
  }
  check(!ports.full(b), 'All agent slots are busy. Choose again when one is free.')
  const {r} = choice
  end(b, choice.t, r)
  r.mode = b.mode
  if (r.mode !== 'manual') delete r.pending
  ports.integrate(b, r)
 }
 return {settle, begin, stop, decline, choose}
}
