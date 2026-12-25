import {useEffect, useId, useRef, useState, type FormEvent} from 'react'
import {Bot, Plus, FolderGit2, ShieldCheck, ArrowUpRight, Save, Layers, SlidersHorizontal} from 'lucide-react'
import {Heading, useOrbit, modelName, effortName, confirmWorker, claude, AddProjectButton, useCompatibility, ModelOptions} from '../../app/client'
import {choiceNote} from '../../shared/model-choice'
import {GitHub} from '../projects/GitHub.tsx'
import TeamPresets from '../agents/TeamPresets'
import {BrowserSwitch} from './BrowserTests'
import Commands from './Commands'
import {PicturePanel} from './PicturePanel'
import DeliverySettings from './DeliverySettings'
import {Fold} from '../../components/Fold'
export {TeamPresets}

// Engine payload shapes, limited to the fields read in this file.
type Run = {live?: boolean; profile?: string}
type Task = {id: string; profile: string; status: string}

function field(label: string, name: string, value: any, min = 0, max = 1440) {
 return (
  <label>
   {label}
   <input type="number" required name={name} defaultValue={value} min={min} max={max} />
  </label>
 )
}
const route = (model: string, effort: string) => (model ? modelName(model) + ' · ' + effortName(model, effort) : 'Not set')
// Where a profile's model comes from in the selected project's effective team.
function profileLabel(team: any, p: any) {
 if (p.role === 'Coordinator') return route(team.coordinator.model, team.coordinator.effort) + ' · coordinator'
 if (p.model) return route(p.model, p.effort) + ' · override'
 return route(team.model, team.effort) + (team.coordinator.mixed ? ' · team default or Mixed' : ' · team default')
}
function openCoordinator() {
 window.dispatchEvent(new CustomEvent('orbit-action', {detail: {action: 'coordinatorSettings'}}))
}
const blank = {name: '', role: 'Builder', prompt: '', model: '', effort: '', scope: '', minutes: 0, enforce: false}

// The selected project's working team at a glance. Remote dashboards hold only sanitized routing.
export function TeamSummary() {
 const {b, team, setView} = useOrbit()
 const headingId = useId()
 const workers = team.profiles.filter((p: any) => p.role !== 'Coordinator')
 const reviewers = workers.filter((p: any) => p.role === 'Reviewer')
 const overrides = workers.filter((p: any) => p.model)
 const status = team.remote ? '' : !team.linked ? 'Unsaved' : team.modified ? 'Modified' : 'Saved'
 const anthropic = claude(team.model) || claude(team.coordinator.model) || team.coordinator.mixed || workers.some((p: any) => claude(p.model))
 const facts: [string, string][] = [
  ['Coordinator', route(team.coordinator.model, team.coordinator.effort)],
  ['Worker default', route(team.model, team.effort)],
  ['Mixed routing', team.coordinator.mixed ? 'On · the coordinator can choose worker models, including Claude' : 'Off'],
  ['Reviewers', reviewers.map((p: any) => p.name + ' · ' + (p.model ? route(p.model, p.effort) : 'team default')).join(', ') || 'None'],
  ['Overrides', overrides.map((p: any) => p.name + ' · ' + route(p.model, p.effort)).join(', ') || 'None']
 ]
 return (
  <section className="panel stack team-summary" aria-labelledby={headingId}>
   <div className="row spread team-summary-head">
    <h2 id={headingId} className="row">
     <Layers />
     Effective team
    </h2>
    {status && (
     <span className="team-state" data-state={status.toLowerCase()}>
      {status}
     </span>
    )}
   </div>
   <b className="team-summary-name">
    {team.name} · {b.name}
   </b>
   <dl className="team-facts">
    {facts.map(([term, value]) => (
     <div key={term}>
      <dt>{term}</dt>
      <dd>{value}</dd>
     </div>
    ))}
   </dl>
   {anthropic && <small className="gold">Claude routes in this team send prompts and project data to Anthropic.</small>}
   <button type="button" onClick={() => setView('agents')}>
    {team.remote ? 'View team' : 'Manage team and presets'} <ArrowUpRight />
   </button>
  </section>
 )
}

// Versions of this browser bundle and of the engine, read through the same helper on both surfaces.
export function VersionCompatibility() {
 const status = useCompatibility()
 const headingId = useId()
 const facts: [string, string][] = [
  ['Dashboard (browser bundle)', 'Nexus · contract ' + status.bundleVersion],
  ['Engine', status.engineVersion === null ? 'Not reported' : 'Nexus · contract ' + status.engineVersion],
  ['Status', status.title]
 ]
 if (status.missingFeatures.length) facts.push(['Missing features', status.missingFeatures.join(', ')])
 if (status.unknownModels.length) facts.push(['Models this dashboard does not recognize', status.unknownModels.join(', ')])
 if (status.unknownEfforts.length) facts.push(['Efforts this dashboard does not recognize', status.unknownEfforts.join(', ')])
 if (status.level === 'incompatible' && status.action) facts.push(['What to do', status.action])
 return (
  <section className="panel stack" aria-labelledby={headingId} data-compat={status.level}>
   <h2 id={headingId} className="row">
    <ShieldCheck />
    Version and compatibility
   </h2>
   <p>{status.detail}</p>
   <dl className="team-facts">
    {facts.map(([term, value]) => (
     <div key={term}>
      <dt>{term}</dt>
      <dd>{value}</dd>
     </div>
    ))}
   </dl>
  </section>
 )
}

function ProfileForm({profile: p, saved}: {profile: any; saved: (name: string) => void}) {
 const {db, b, team, send, notify, online} = useOrbit()
 const [model, override] = useState<string>(p.model || '')
 const [busy, setBusy] = useState(false)
 const [error, setError] = useState('')
 const coordinator = p.role === 'Coordinator'
 const models = (db.models || []).filter((m: any) => m.levels?.length)
 const levels: string[] = models.find((m: any) => m.name === model)?.levels || []
 const project = b.name
 async function save(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  if (busy) return
  const data: any = Object.fromEntries(new FormData(e.currentTarget))
  if (!coordinator && model && !levels.includes(data.effort)) return setError('Choose a supported model and effort.')
  const name = p.name || String(data.name || '').trim()
  const choice = coordinator ? {} : {model, effort: model ? data.effort : ''}
  setBusy(true)
  setError('')
  const result = await send('profile', {...data, name, minutes: Number(data.minutes), enforce: !!data.enforce, ...choice})
  setBusy(false)
  if (!result) {
   setError('Could not save ' + (name || 'the profile') + ' to ' + project + '. Check the notification, then try again.')
   return
  }
  notify(name + ' saved to the working team of ' + project)
  saved(name)
 }
 return (
  <form className="panel stack" onSubmit={save} aria-busy={busy}>
   <h2>{p.name || 'New profile'}</h2>
   <small>
    Working team · {team.name}
    {team.modified ? ' (modified)' : ''} · {project}
   </small>
   {!p.name && (
    <>
     <label>
      Name
      <input name="name" required maxLength={60} />
     </label>
     <label>
      Role
      <select name="role">
       <option>Builder</option>
       <option>Reviewer</option>
       <option>Researcher</option>
      </select>
     </label>
    </>
   )}
   <p>{p.role === 'Builder' ? 'Workspace writes within an isolated Git worktree.' : 'Read-only access. Reviewers inspect the assigned worktree.'}</p>
   {coordinator ? (
    <div className="stack">
     <p>
      {profileLabel(team, p)}
      {team.coordinator.mixed ? ' · Mixed routing on' : ''}
     </p>
     <button type="button" onClick={openCoordinator}>
      <SlidersHorizontal />
      Change coordinator model, effort and Mixed
     </button>
    </div>
   ) : (
    <div className="pair">
     <label>
      Model
      <select
       value={model}
       onChange={e => {
        if (confirmWorker(model || team.model, e.target.value || team.model, project)) override(e.target.value)
       }}>
       <option value="">
        Team default · {route(team.model, team.effort)}
        {team.coordinator.mixed ? ' or Mixed' : ''}
       </option>
       {model && !levels.length && (
        <option value={model} disabled>
         {modelName(model)} · unavailable
        </option>
       )}
       <ModelOptions models={models} />
      </select>
     </label>
     <label>
      Effort
      <select key={model} name="effort" disabled={!model || !levels.length} defaultValue={levels.includes(p.effort) ? p.effort : levels[0]}>
       {model ? (
        levels.map(l => (
         <option key={l} value={l}>
          {effortName(model, l)}
         </option>
        ))
       ) : (
        <option>{effortName(team.model, team.effort)}</option>
       )}
      </select>
     </label>
    </div>
   )}
   {!coordinator && !model && team.coordinator.mixed && (
    <small>
     Mixed routing is on. The coordinator may choose another model, including Claude, for new tasks assigned to this profile. Pin a model to override it.
    </small>
   )}
   {!coordinator && claude(model) && (
    <small className="gold">
     {modelName(model)} runs through Claude Code. Prompts and project data go to Anthropic. {choiceNote(model, b.runs)}
    </small>
   )}
   <label>
    Instructions
    <textarea name="prompt" defaultValue={p.prompt} rows={6} required maxLength={10000} />
   </label>
   <label>
    Default file scope
    <input name="scope" defaultValue={p.scope} placeholder="src/ui, tests/ui" />
   </label>
   <small>Relative file or folder paths for scheduling. This does not restrict filesystem access.</small>
   {(!p.name || p.role === 'Builder') && (
    <label className="row">
     <input type="checkbox" name="enforce" defaultChecked={p.enforce} />
     Block merges outside the profile scope
    </label>
   )}
   {field('Runtime in minutes · 0 inherits project', 'minutes', p.minutes || 0)}
   <small>Presets include only saved profile settings. Save these edits to the working team before saving or updating a preset.</small>
   {error && (
    <small className="red" role="alert">
     {error}
    </small>
   )}
   <button className="primary" disabled={busy || !online}>
    <Save />
    {busy ? 'Saving…' : 'Save to working team'}
   </button>
  </form>
 )
}

export function Profiles() {
 const {b, team} = useOrbit()
 const [selected, choose] = useState('Developer')
 const list: any[] = team.profiles
 // A profile removed by applying or resetting a preset falls back to the required Developer profile.
 const current =
  selected === '' ? null : list.find(a => a.name === selected) || list.find(a => a.name === 'Developer') || list.find(a => a.role !== 'Coordinator') || null
 const shown = current ? current.name : ''
 const p = current || blank
 // Drafts reinitialize when the project, the selected profile or role, or this profile's saved values
 // change. The preset id is not part of the key, so Save as new preset keeps an in-progress draft.
 const version = JSON.stringify([b.name, shown, p.name, p.role, p.model, p.effort, p.prompt, p.scope, p.minutes, p.enforce])
 return (
  <>
   <Heading
    caption={
     'Profiles belong to the working team of ' + b.name + '. Other projects keep their own teams. Drag a worker from the mission map onto a task to deploy it.'
    }>
    Agent profiles
   </Heading>
   <TeamPresets />
   <Fold pref="profiles.roles" title="Role settings" count={list.length} hint="Model, effort, instructions and file scope of each role">
    <div className="settings-grid">
     <div className="stack" role="group" aria-label={'Profiles in the working team of ' + b.name}>
      {list.map(a => (
       <button className="role-line" aria-pressed={a.name === shown} key={a.name} onClick={() => choose(a.name)}>
        <Bot />
        <span>
         {a.name}
         <small>
          {a.role} · {profileLabel(team, a)}
         </small>
        </span>
        <i>{b.runs.filter((r: Run) => r.live && r.profile === a.name).length || ''}</i>
       </button>
      ))}
      <button aria-pressed={shown === ''} onClick={() => choose('')}>
       <Plus />
       New profile
      </button>
     </div>
     <ProfileForm key={version} profile={p} saved={choose} />
    </div>
   </Fold>
  </>
 )
}
function LocalSync() {
 const {b, send} = useOrbit()
 const sync = b.localSync
 const [busy, setBusy] = useState(false)
 async function syncNow() {
  setBusy(true)
  try {
   await send('syncNow')
  } finally {
   setBusy(false)
  }
 }
 return (
  <section className="panel stack local-pair">
   <div className="row">
    <h2>
     <FolderGit2 />
     Local Git sync
    </h2>
    <strong className="local-sync" data-state={sync.state}>
     {sync.state}
    </strong>
    <div className="space" />
    <button onClick={syncNow} disabled={busy || sync.state === 'checking'}>
     {busy ? 'Syncing…' : 'Sync now'}
    </button>
   </div>
   <div className="pair">
    <div>
     Current project ·{' '}
     <code>
      {sync.branch} {sync.head?.slice(0, 8)}
     </code>
    </div>
    <div>
     Paired project ·{' '}
     <code>
      {sync.peerBranch} {sync.peerHead?.slice(0, 8)}
     </code>
     <small>{sync.peer}</small>
    </div>
   </div>
   <p role="status">{sync.message}</p>
   <small>
    Only commits sync between these branches. Commit your local edits to share them.
    {sync.checked > 0 && ' Last checked ' + new Date(sync.checked).toLocaleString()}
   </small>
  </section>
 )
}
const starterSuites = [
 {id: 'bootstrap-node', label: 'Node built-in tests', reason: 'Use the Node test runner for the first JavaScript tests.'},
 {id: 'bootstrap-python', label: 'Python unittest', reason: 'Use unittest discovery for the first Python tests.'}
]
const statusLabels = {
 scanning: 'Detecting tests',
 none: 'No suite detected',
 configured: 'Configured',
 checking: 'Testing',
 passed: 'Passed',
 failed: 'Failed',
 stale: 'Needs review'
}
// The engine's verification summary for the selected project, limited to the fields read here.
type Suite = {id: string; label: string; reason: string}
type VerificationState = {status?: keyof typeof statusLabels; selected?: string; options?: Suite[]; message?: string}

export function Verification() {
 const {b, online, send} = useOrbit()
 const [draft, pick] = useState('')
 const [pending, setPending] = useState('')
 const [error, setError] = useState('')
 const {status, selected = '', options = [], message}: VerificationState = b.verification || {}
 const custom = !selected && (b.mode === 'verified' || b.hasCustomCheck || !!b.check || !!b.setup)
 const approved = custom && b.mode === 'verified' && (b.canRun === true || !!b.check?.trim())
 const starters = status === 'none' && b.mode === 'manual' && !custom && !options.some(option => !option.id.startsWith('bootstrap-'))
 const suites = options.filter(option => !option.id.startsWith('bootstrap-') || option.id === selected || starters)
 if (starters)
  for (const suite of starterSuites) {
   if (!suites.some(option => option.id === suite.id)) suites.push(suite)
  }
 const applied = suites.find(option => option.id === selected) || starterSuites.find(option => option.id === selected)
 const current = applied?.label || selected || (custom ? 'Custom settings' : 'No test suite')
 const choice = suites.find(option => option.id === draft) || suites.find(option => option.id === selected)
 const bootstrap = choice?.id.startsWith('bootstrap-')
 const setupTask =
  selected.startsWith('coordinator-') && b.tasks.find((t: Task) => t.id === b.verification?.taskId && t.profile === 'Developer' && t.status === 'Planned')
 const busy = !!pending || status === 'scanning' || status === 'checking'
 const disabled = busy || !online
 // A different applied suite or project discards the unsaved choice and its error. The last pair handled
 // is remembered, so the reset runs once per change.
 const handled = useRef<string | null>(null)
 useEffect(() => {
  const target = JSON.stringify([selected, b.name])
  if (handled.current === target) return
  handled.current = target
  pick('')
  setError('')
 }, [selected, b.name])
 async function request(action: 'select' | 'scan' | 'test' | 'assist' | 'create') {
  if (disabled) return
  if (action === 'select') {
   if (!choice) return
   if (
    (custom || selected || b.mode === 'direct') &&
    !confirm('Replace the current merge and test settings for ' + b.name + ' with verified automatic merges using ' + choice.label + '?')
   )
    return
  }
  setError('')
  setPending(action)
  const result =
   action === 'create'
    ? await send('deploy', {id: setupTask.id, profile: 'Developer'})
    : await send('verification', action === 'select' && choice ? {action, id: choice.id} : {action})
  setPending('')
  if (!result) setError('Could not confirm the request. Check the latest test status before retrying.')
  else if (action === 'scan') pick('')
 }
 return (
  <section className="panel stack" id="verification" aria-label="Project verification" aria-busy={busy}>
   <div className="row spread">
    <h2 className="row">
     <ShieldCheck />
     Project verification
    </h2>
    <span id="verification-status" role="status" className={status === 'passed' ? 'green' : status === 'failed' ? 'red' : 'gold'}>
     {pending ? 'Sending request…' : (status && statusLabels[status]) || (custom ? 'Custom' : 'Not scanned')}
    </span>
   </div>
   <div className="verify-grid">
    <div className="stack">
     <b>{current}</b>
     <p>
      {message ||
       (custom
        ? 'Your custom settings stay in place until you apply a replacement.'
        : 'Nexus scans tracked files without running project code. When no checks are configured, it applies the recommended suite.')}
     </p>
     <div className="row verify-actions">
      {starters && (
       <button className="primary" id="verification-assist" disabled={disabled} onClick={() => request('assist')}>
        Ask coordinator
       </button>
      )}
      {setupTask && (
       <button className="primary" id="verification-create" disabled={disabled} onClick={() => request('create')}>
        Create &amp; verify tests
       </button>
      )}
      <button id="verification-scan" disabled={disabled} onClick={() => request('scan')}>
       Detect tests
      </button>
      <button id="verification-test" disabled={disabled || (!selected && !approved) || status === 'stale'} onClick={() => request('test')}>
       Test now
      </button>
     </div>
     <small>
      Test now runs the {approved ? 'approved custom check' : 'applied Nexus suite'} in a sandbox. Nexus prepares supported public npm packages and Python
      wheels automatically in isolated environments. Private registries, native builds and missing runtimes may require setup on the PC.
     </small>
     {starters && <small>Ask coordinator uses your coordinator model to plan a test task. You choose when to start it.</small>}
    </div>
    <div className="stack">
     {suites.length > 0 ? (
      <>
       <div className="row verify-choice">
        <label className="space">
         Test suite
         <select id="verification-choice" disabled={disabled} value={choice?.id || ''} onChange={e => pick(e.target.value)}>
          <option value="" disabled>
           Choose a suite
          </option>
          {suites.map(option => (
           <option key={option.id} value={option.id}>
            {option.label}
           </option>
          ))}
         </select>
        </label>
        <button
         className="primary"
         id="verification-apply"
         disabled={disabled || !choice || (choice.id === selected && status !== 'stale')}
         onClick={() => request('select')}>
         Apply
        </button>
       </div>
       {choice?.reason && <small>{choice.reason}</small>}
       {(bootstrap || starters) && (
        <p>
         Choose a test runner, apply it, then ask the coordinator to write the first tests. At least one test must run and the suite must pass before merging.
        </p>
       )}
       <small>Applying a suite enables automatic merges after tests and independent review pass.</small>
      </>
     ) : (
      <p>
       {custom
        ? 'Detect tests to see available Nexus suites. Applying one replaces your custom configuration.'
        : 'Verified merges require passing tests and independent review. Detect tests to find a suite or choose a runner for your first tests.'}
      </p>
     )}
    </div>
   </div>
   {!online && <small className="gold">Waiting for the PC to reconnect…</small>}
   {error && (
    <small className="red" role="alert">
     {error}
    </small>
   )}
  </section>
 )
}

export function Publishing() {
 const {b, send, notify, setView, view} = useOrbit()
 const [busy, setBusy] = useState(false)
 const cfg = b.publishing
 const locked = busy || b.mode !== 'verified' || b.runs.some((r: Run) => r.live)
 async function change(enabled: boolean, deploy = false) {
  setBusy(true)
  try {
   if (!enabled) {
    await send('publishing', {action: 'off'})
    return
   }
   const info = await send('publishing', {action: 'inspect'})
   if (!info) return
   if (!info.target) return notify('Use a checked-out GitHub branch with one matching fetch and push origin.')
   const {url, branch} = info.target
   if (
    !confirm(
     'Publish future verified merges for ' +
      b.name +
      ' to ' +
      url +
      ' on ' +
      branch +
      '? ' +
      (deploy
       ? 'Nexus will also update orbit-deploy for release changes. Configured Cloudflare targets will go live.'
       : 'Nexus will only push the project branch. Existing automation on that branch may deploy.')
    )
   )
    return
   await send('publishing', {action: 'enable', url, branch, deploy})
  } finally {
   setBusy(false)
  }
 }
 return (
  <section className="panel stack" aria-label="Automatic publishing">
   <h2 className="row">
    <FolderGit2 />
    Automatic publishing
   </h2>
   <small>
    {b.name} · {cfg?.enabled ? cfg.url + ' · ' + cfg.branch : 'Off'}
   </small>
   <label className="row">
    <input id="publish-push" type="checkbox" checked={!!cfg?.enabled} disabled={cfg?.enabled ? busy : locked} onChange={e => change(e.target.checked)} />
    Push verified merges to GitHub
   </label>
   <label className="row">
    <input id="publish-deploy" type="checkbox" checked={!!cfg?.deploy} disabled={!cfg?.enabled || locked} onChange={e => change(true, e.target.checked)} />
    Trigger deployment when needed
   </label>
   {cfg?.enabled && ['https://github.com/over9kay/SuperFunkyBall', 'https://github.com/over9kay/AgentDashboard'].includes(cfg.url) ? (
    <p>
     Cloudflare builds every update to <code>orbit-deploy</code> for{' '}
     {cfg.url.endsWith('/SuperFunkyBall') ? 'Super Funky Ball production' : 'owner-only stats dashboard'}. Your PC can go offline after the push. Nexus skips
     recognized tests and docs. Direct pushes to that branch always trigger a build.
    </p>
   ) : (
    <p>
     Point your host or workflow at <code>orbit-deploy</code>. Nexus updates it after a successful push and skips changes limited to recognized tests and docs.
     Hosting rules on other branches still apply.
    </p>
   )}
   {locked && !busy && <small>Enable verified merging and finish active runs to turn publishing on.</small>}
   {b.publishStatus && <strong role="status">{b.publishStatus}</strong>}
   {view === 'settings' && (
    <button onClick={() => setView('deployments')}>
     Manage deployments <ArrowUpRight />
    </button>
   )}
  </section>
 )
}

export function Settings() {
 const {db, b, send, notify} = useOrbit()
 const [mode, choose] = useState(b.mode)
 // Switching projects or saving another merge mode replaces an unsaved choice. The last pair handled is
 // remembered, so the reset runs once per change.
 const handled = useRef<string | null>(null)
 useEffect(() => {
  const saved = JSON.stringify([b.mode, b.name])
  if (handled.current === saved) return
  handled.current = saved
  choose(b.mode)
 }, [b.mode, b.name])
 // Uncontrolled fields reinitialize when this project's saved execution settings change.
 const version = JSON.stringify([b.name, b.mode, b.slots, db.slots, b.minutes, b.stall, b.retries, b.budget, b.autoRepair, db.backend, b.setup, b.check])
 async function save(e: any) {
  e.preventDefault()
  const d: any = Object.fromEntries(new FormData(e.target))
  for (const name of ['slots', 'globalSlots', 'budget', 'stall', 'minutes', 'retries']) d[name] = Number(d[name])
  d.autoRepair = !!d.autoRepair
  if (
   (d.setup !== b.setup || d.check !== b.check) &&
   !confirm('Trust these local commands? They run in a workspace-write sandbox and can execute project code.')
  )
   return
  if (await send('config', d)) notify('Execution settings saved')
 }
 return (
  <>
   <Heading caption="Configure execution rules for this workspace. Changes apply to new work.">Project settings</Heading>
   <Verification />
   <Publishing key={b.name} />
   {b.localSync && <LocalSync key={b.name} />}
   <div className="settings-grid flip">
    <div className="stack">
     <form className="panel stack" id="execution" key={version} onSubmit={save}>
      <h2>
       <ShieldCheck /> Integration policy
      </h2>
      <label>
       Merge mode
       <select name="mode" value={mode} onChange={e => choose(e.target.value)}>
        <option value="manual">Manual approval</option>
        <option value="verified">Verified automatic</option>
        <option value="direct">Direct automatic</option>
       </select>
      </label>
      <p>
       {mode === 'manual'
        ? 'Review the proposed diff before merging. Configured tests run on approval.'
        : mode === 'verified'
          ? 'A combined build must pass the test command and a separate read-only review.'
          : 'Merge after Git checks only. Tests and independent review are skipped.'}
      </p>
      <label>
       Setup command
       <input name="setup" key={'setup:' + b.setup} defaultValue={b.setup} placeholder="Optional · local dependency setup" />
      </label>
      <label>
       Combined test command
       <input name="check" key={'check:' + b.check} defaultValue={b.check} required={mode === 'verified'} placeholder="Example · npm test" />
      </label>
      <small>
       Use trusted, noninteractive, sandbox-compatible commands. Never start a desktop game. Setup runs per worktree. The test command has no internet access.
      </small>
      <h2>Scheduling</h2>
      <div className="pair">
       {field('Project slots', 'slots', b.slots, 1, 16)}
       {field('Global slots', 'globalSlots', db.slots, 1, 16)}
       {field('Runtime · min', 'minutes', b.minutes, 1)}
       {field('Stall timeout · min', 'stall', b.stall, 1)}
       {field('Maximum retries', 'retries', b.retries, 0, 5)}
       {field('Token limit · 0 unlimited', 'budget', b.budget, 0, 1e10)}
      </div>
      <label className="row">
       <input type="checkbox" name="autoRepair" defaultChecked={b.autoRepair} />
       Return failed checks to the builder for repair
      </label>
      <label>
       Runtime across projects
       <select name="backend" defaultValue={db.backend}>
        <option value="auto">Automatic · App Server with CLI fallback</option>
        <option value="app-server">Persistent App Server</option>
        <option value="cli">Codex CLI</option>
       </select>
      </label>
      <button className="primary">
       <Save />
       Save execution settings
      </button>
     </form>
     <Commands key={b.name} />
     <BrowserSwitch key={'browser ' + b.name} />
     <PicturePanel key={'pictures ' + b.name} />
    </div>
    <div className="stack">
     <DeliverySettings key={b.name} />
     <div className="panel stack">
      <h2>
       <FolderGit2 /> {b.name}
      </h2>
      <code>{b.root}</code>
     </div>
     <TeamSummary />
     <AddProjectButton />
     <GitHub />
     <VersionCompatibility />
     <div className="panel stack">
      <h2>Coordinator session</h2>
      <p>Starting fresh saves this conversation to History and keeps your tasks and run reports.</p>
      <button onClick={() => confirm('Save this chat to History and start a new one?') && send('fresh')}>New conversation</button>
     </div>
    </div>
   </div>
  </>
 )
}
