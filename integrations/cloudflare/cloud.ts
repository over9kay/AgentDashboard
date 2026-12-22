import {destination, git} from '../../engine/git/publishing.ts'
import {cf, run, direct, installed} from './cloud-client.ts'
import {setup} from './cf-setup.ts'
import {cliConfigure} from './cf-cli-setup.ts'
import {operations} from './cf-ops.ts'
import {detect, preset} from './cloud-detect.ts'
import type {Plan, Release} from './cloud-types.ts'
import {validWorkspaceAction} from '../../src/shared/orbit-actions.js'

type Detection = ReturnType<typeof detect>
// Only the board and run fields read here. Both come from the local store.
type Board = {cloudPlan?: Plan}
type BoardRun = {live?: boolean}
const configure = (p: Plan, apply: boolean) => (direct ? setup(cf, p, apply) : cliConfigure(cf, p, apply, run))
const operate = (p: Plan, d: any) => operations(cf, p, d)
const authorization = 'https://github.com/settings/installations'
const decline = (message: string) => ({error: message})
export async function release(root: string, target: any, preview: boolean, cmd = git) {
 const head = await cmd(root, 'rev-parse', 'HEAD')
 const ref = 'refs/heads/' + target.branch
 const dest = 'refs/heads/' + (preview ? 'orbit-preview' : 'orbit-deploy')
 const remote = await cmd(root, 'ls-remote', '--heads', 'origin', ref, dest)
 const tip = (key: string) =>
  remote
   .split('\n')
   .find(row => row.endsWith('\t' + key))
   ?.split('\t')[0]
 if (!/^[a-f0-9]{40}$/.test(head) || head !== tip(ref)) return decline('Sync the current project branch with GitHub first.')
 if (head === tip(dest)) return {message: 'This commit is already on ' + dest.slice(11) + '. No second build requested.'}
 const published = tip(dest)
 if (published) await cmd(root, 'merge-base', '--is-ancestor', published, head)
 const current = await destination(root, cmd)
 if (current.url !== target.url || current.branch !== target.branch) return decline('GitHub destination changed. Refresh first.')
 await cmd(root, 'push', '--no-follow-tags', '--recurse-submodules=no', 'origin', head + ':' + dest)
 return {message: 'Published ' + head.slice(0, 8) + ' to ' + dest.slice(11) + '. Waiting for Cloudflare.'}
}
export function manager(store: any, advice: (b: any, info: Detection) => Promise<unknown>, deps = {destination, configure, operate, release}) {
 const busy = new Set<any>()
 const reads = new Map<any, Promise<any>>()
 let closed = false
 const {flush, log} = store
 async function history(b: any, p: Plan) {
  const result = await deps.operate(p, {action: 'history'})
  if (closed) return result
  const recent: Release[] = result.history.filter((r: Release) => r.branch === 'orbit-deploy' || r.branch === 'orbit-preview').slice(0, 20)
  const prod = recent.find(r => r.branch === 'orbit-deploy')
  const last = b.releases?.find((r: Release) => r.branch === 'orbit-deploy')
  const changed = JSON.stringify(recent) !== JSON.stringify(b.releases)
  const baseline = b.cloudBaseline
  b.releases = recent
  if (prod?.status === 'success' && prod.id !== b.checkedRelease) {
   // Only the private cloud monitor owns automatic rollback. This poll is
   // display-only, including on PCs upgrading from an older release.
   b.cloudAlert = ''
   b.checkedRelease = prod.id
  }
  if (changed) {
   const failed = recent.find((r, i) => ['fail', 'failed', 'terminated', 'cancelled'].includes(r.status) && recent.findIndex(x => x.branch === r.branch) === i)
   if (failed) b.cloudAlert = failed.branch + ' build ' + failed.status + ' · ' + failed.sha.slice(0, 8) + '. Review deployment logs.'
   else if (b.cloudAlert?.includes('Review deployment logs.')) b.cloudAlert = ''
   if (last && recent.length) log(b, 'Cloudflare', recent[0].branch + ' · ' + recent[0].status + ' · ' + recent[0].sha.slice(0, 8), undefined, 'info')
  }
  if (result.deployment && (!prod || ['success', 'fail', 'cancelled', 'terminated'].includes(prod.status))) b.cloudBaseline = result.deployment
  if (changed || baseline !== b.cloudBaseline) flush()
  return result
 }
 async function handle(b: any, d: any) {
  if (!validWorkspaceAction(d) || d.op !== 'cloud') return decline('Invalid deployment request.')
  if (d.action === 'history' && reads.has(b)) return reads.get(b)
  if (d.action === 'detect' || d.action === 'history') {
   if (d.action === 'detect') return processRequest(b, d)
   const promise = processRequest(b, d)
   reads.set(b, promise)
   try {
    return await promise
   } finally {
    reads.delete(b)
   }
  }
  return processRequest(b, d)
 }
 async function processRequest(b: any, d: any) {
  const lock = d.action !== 'detect'
  if (lock && busy.has(b)) return decline('A Cloudflare operation is running. Refresh shortly.')
  if (lock) busy.add(b)
  try {
   const target = await deps.destination(b.root).catch(() => null)
   if (!target) return decline('Connect this project to one GitHub origin and select its project branch.')
   const repo = target.url.slice('https://github.com/'.length)
   const saved: Plan | undefined = b.cloudPlan?.repo === repo ? b.cloudPlan : preset(repo)
   const info = detect(b.root, repo, d)
   if (d.action === 'detect') return {...info, plan: (!d.template && saved) || info.plan, configured: !!saved, ready: installed, authorization}
   if (d.action === 'advice') return await advice(b, info)
   if (d.action === 'inspect' || d.action === 'setup') {
    if (!info.supported) return {connected: false, message: info.warnings.at(-1), workers: []}
    const plan = info.plan,
     apply = d.action === 'setup'
    if (saved && saved.worker !== plan.worker)
     return decline('This project already has a production Worker. Disconnect its Cloudflare build before changing targets to avoid a second deployment.')
    if (store.db.boards.some((other: Board) => other !== b && other.cloudPlan?.repo === repo && other.cloudPlan.worker !== plan.worker))
     return decline('Another Nexus project already connects this repository to a different production Worker.')
    if (saved?.worker === plan.worker) {
     plan.tag = saved.tag
     plan.previewTag = saved.previewTag
    }
    if (apply && b.runs.some((r: BoardRun) => r.live)) return decline('Wait for active work before connecting production.')
    const result = await deps.configure(plan, apply)
    if (result.connected && apply && !closed) {
     if (saved?.worker !== plan.worker) {
      delete b.cloudBaseline
      delete b.checkedRelease
      delete b.releases
      delete b.cloudAlert
     }
     b.cloudPlan = {...plan, existing: true, tag: result.tag, trigger: result.trigger, url: result.url, previewTag: result.previewTag}
     log(b, 'Cloudflare', 'Connected ' + plan.worker + ' to ' + repo + ' · orbit-deploy', undefined, 'info')
     flush()
     const registered = await store.registerMonitor?.(b.cloudPlan).catch(() => false)
     if (!registered) {
      result.message += ' Cloud monitoring not confirmed. Check the private service binding or reconnect the Worker.'
      b.cloudAlert = 'Cloud monitoring not confirmed for ' + plan.worker + '.'
      flush()
     } else if (b.cloudAlert?.startsWith('Cloud monitoring not confirmed')) {
      b.cloudAlert = ''
      flush()
     }
    }
    return {...result, plan}
   }
   if (!saved) return decline('Connect a Worker for this GitHub project first.')
   if (d.action === 'history') return await history(b, saved)
   if (['preview', 'release'].includes(d.action)) {
    if (d.action === 'preview' && !saved.preview) return decline('Enable a preview target first.')
    if (b.mode !== 'verified' || b.runs.some((r: BoardRun) => r.live)) return decline('Enable verified merging and wait for an idle project.')
    const checked = await deps.configure(saved, false)
    if (!checked.connected) return decline(checked.message)
    const result = await deps.release(b.root, target, d.action === 'preview')
    if ('message' in result) log(b, 'Cloudflare', result.message, undefined, 'info')
    return result
   }
   const result = await deps.operate(saved, d)
   if (d.action === 'health') {
    b.cloudAlert = result.healthy ? '' : result.message
    flush()
   }
   if (result.message) log(b, 'Cloudflare', result.message, undefined, 'info')
   return result
  } catch {
   if (['preview', 'release'].includes(d.action)) return decline('Push not confirmed. Check branch ancestry and GitHub access before retrying.')
   return decline(
    d.action === 'secret'
     ? 'Secret update not confirmed. Check the Worker.'
     : 'Cloudflare operation failed. Check the selected target, sign-in and permissions.'
   )
  } finally {
   if (lock) busy.delete(b)
  }
 }
 async function monitor() {
  for (const b of store.db.boards) {
   if (closed) return
   if ((!b.cloudPlan && !preset(b.publishing?.url?.slice('https://github.com/'.length))) || busy.has(b)) continue
   const response: any = await handle(b, {op: 'cloud', action: 'history', board: b.name})
   if (!closed && response.error && b.cloudPlan && !b.cloudAlert) {
    b.cloudAlert = response.error
    flush()
   }
  }
 }
 return {
  handle,
  monitor,
  busy: () => busy.size > 0,
  stop() {
   closed = true
  }
 }
}
