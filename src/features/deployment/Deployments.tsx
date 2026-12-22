import {useEffect, useLayoutEffect, useRef, useState, type FormEvent} from 'react'
import {Activity, ArrowRight, ArrowUpRight, Check, Cloud, GitBranch, History, KeyRound, RefreshCw, RotateCcw, ShieldCheck, Terminal} from 'lucide-react'
import {Heading, AddProjectButton, useOrbit} from '../../app/client'
import {Publishing} from '../settings/Settings'
import type {Plan, Release} from '../../../integrations/cloudflare/cloud-types'
import './deployments.css'
import CloudHealth from './CloudHealth'
import {hosted} from '../../../integrations/remote/studio'

type Detection = {plan: Plan; configured: boolean; ready: boolean; framework: string; warnings: string[]; supported: boolean; authorization: string}
type Inspection = {connected: boolean; ready?: boolean; message: string; workers: string[]; trigger?: string; url?: string; githubUrl?: string; plan?: Plan}
type Records = {history: Release[]; secrets: string[]; deployment?: string; url?: string}
const templates = {auto: 'Auto-detect', website: 'Website', game: 'Game', api: 'API', private: 'Private dashboard'}
const operations = {
 release: ['Publish release', 'Push the release to orbit-deploy? This can change the live site.'],
 preview: ['Publish preview', 'Push to orbit-preview? This can publish a preview of your project.'],
 redeploy: ['Redeploy', 'Start another production deployment?'],
 rollback: ['Roll back', 'Restore the previous production version? This changes the live Worker.'],
 health: ['Check health', ''],
 advice: ['Ask coordinator', 'Request deployment advice using a coordinator turn?']
}
type Operation = keyof typeof operations
const operationNames = Object.keys(operations).filter((action): action is Operation => Object.hasOwn(operations, action))

function Site({url, label}: {url?: string; label?: string}) {
 if (!url || !/^https:\/\/[a-z\d.-]+(?:[/?#]|$)/i.test(url)) return null
 return (
  <a target="_blank" rel="noreferrer" href={url}>
   {label || url} <ArrowUpRight />
  </a>
 )
}

export default function Deployments() {
 const {b} = useOrbit()
 return <ProjectDeployments key={b.name} />
}

function ProjectDeployments() {
 const {b, send, online} = useOrbit()
 const [info, detect] = useState<Detection>()
 const [draft, setDraft] = useState<Plan>()
 const [inspection, inspect] = useState<Inspection>()
 const [workers, listWorkers] = useState<string[]>([])
 const [records, record] = useState<Records>()
 const [logs, showLogs] = useState<{id: string; text: string}>()
 const [step, go] = useState(0)
 const [busy, working] = useState('')
 const [notice, report] = useState('')
 const [error, warn] = useState('')
 const configured = info?.configured
 const blocked = !!busy || !online
 async function cloud(action: string, data = {}) {
  const answer = await send('cloud', {action, ...data})
  if (answer?.error) throw Error(answer.error)
  return answer
 }
 async function run(label: string, job: () => Promise<void>) {
  if (blocked) return
  working(label)
  warn('')
  report('')
  try {
   await job()
  } catch (e) {
   warn(e instanceof Error ? e.message : String(e))
  } finally {
   working('')
  }
 }
 async function refresh() {
  const data = await cloud('history')
  if (data) record(data)
  else warn('Could not refresh deployments. Check your connection and Cloudflare permissions.')
 }
 async function load(template?: string) {
  const data: Detection = await cloud('detect', template ? {template} : {})
  if (!data) return warn('Unable to detect this project. Check its GitHub origin and try again.')
  if (template && info) detect({...data, plan: info.plan, configured: info.configured})
  else detect(data)
  setDraft(data.plan)
  inspect(undefined)
  if (!template) {
   record(undefined)
   showLogs(undefined)
   go(data.configured ? 0 : 1)
   if (data.configured && data.ready) await refresh()
  }
 }
 // The engine lists the newest release first. When it changes, history reloads unless it already shows that release.
 const newestRelease: Release | undefined = b.releases?.[0]
 const releaseId = newestRelease?.id
 const releaseStatus = newestRelease?.status
 function autodetect() {
  if (!info) void run('Detecting project', () => load())
 }
 function syncHistory(id?: string, status?: string) {
  if (!online || !configured || blocked || !records || id === undefined) return
  const newest = records.history[0]
  if (id !== newest?.id || status !== newest?.status) void run('Refreshing deployment history', refresh)
 }
 // Effects call the newest handlers, so a new closure on every render never re-runs them.
 const latest = useRef({autodetect, syncHistory})
 useLayoutEffect(() => {
  latest.current = {autodetect, syncHistory}
 })
 useEffect(() => {
  if (online) latest.current.autodetect()
 }, [online])
 useEffect(() => {
  latest.current.syncHistory(releaseId, releaseStatus)
 }, [releaseId, releaseStatus])
 function change(values: Partial<Plan>) {
  if (draft) setDraft({...draft, ...values})
  inspect(undefined)
  warn('')
 }
 async function connect(action: 'inspect' | 'setup' | 'list') {
  if (!draft) return
  const {worker, existing, domain, private: restricted, template, autoRollback, preview} = draft
  if (action !== 'list') {
   if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(worker)) return warn('Use a Worker name up to 63 characters long with lowercase letters, digits and internal hyphens.')
   if (domain && !/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(domain))
    return warn('Enter a hostname such as app.example.com without a protocol or path.')
  }
  if (
   action === 'setup' &&
   !confirm('Connect ' + draft.repo + ' to ' + worker + ' on Cloudflare? Builds from orbit-deploy can change ' + (domain || 'the live site') + '.')
  )
   return
  await run(action === 'setup' ? 'Connecting Worker' : 'Checking Cloudflare', async () => {
   const result: Inspection = await cloud(action === 'list' ? 'inspect' : action, {
    worker: action === 'list' ? draft.worker || target?.worker : worker,
    existing,
    domain: action === 'list' ? '' : domain,
    private: restricted,
    template,
    autoRollback,
    preview
   })
   if (!result) return warn('Connection unconfirmed. Check Cloudflare before retrying.')
   listWorkers(result.workers)
   if (action === 'list') {
    if (!result.workers.length) warn(result.message)
    return
   }
   inspect(result)
   if (action === 'inspect') {
    if (result.ready || result.connected) {
     if (result.plan) setDraft(result.plan)
     go(3)
    } else warn(result.message)
   } else if (result.connected) {
    report(result.message)
    await load()
   } else warn(result.message)
  })
 }
 function operate(action: Operation) {
  const [label, prompt] = operations[action]
  if (prompt && (!info || !confirm(info.plan.repo + ' · ' + info.plan.worker + '\n' + prompt))) return
  void run(label, async () => {
   const result = await cloud(action)
   if (!result) return warn('Action unconfirmed. Refresh deployment history before retrying.')
   report(result.message)
   if (action !== 'advice') await refresh()
  })
 }
 function secret(event: FormEvent<HTMLFormElement>) {
  event.preventDefault()
  const form = event.currentTarget
  const fields = new FormData(form)
  const name = String(fields.get('name'))
  if (!info || !confirm('Set ' + name + ' on ' + info.plan.worker + '? This replaces any previous value and may deploy a new version.')) return
  form.reset()
  void run('Saving secret', async () => {
   const result = await cloud('secret', {name, value: fields.get('value')})
   if (!result) return warn('Secret update unconfirmed. Check the Worker before retrying.')
   report(result.message)
   await refresh()
  })
 }
 const target = info?.plan
 return (
  <div className="deployments">
   <Heading caption="Connect GitHub to Cloudflare Workers and track releases for this project.">Deployments</Heading>
   <div className="stack">
    {configured &&
     target?.worker &&
     (hosted ? (
      <CloudHealth worker={target.worker} />
     ) : (
      <p className="panel stack cloud-summary">
       Cloudflare checks releases even when this PC is offline. Manage monitoring and rollback in{' '}
       <Site url="https://stats.liquidbrain.games/orbit" label="Owner Studio → Settings → Deployments" />.
      </p>
     ))}
    <section className="panel stack cloud-summary">
     <div className="row spread">
      <h2 className="row">
       <Cloud />
       Cloudflare Workers
      </h2>
      <button disabled={blocked} onClick={() => run('Detecting project', () => load())}>
       <RefreshCw />
       Refresh
      </button>
     </div>
     {info && (
      <div className="cloud-route">
       <div>
        <small>GitHub</small>
        <strong>{info.plan.repo || 'No origin'}</strong>
       </div>
       <ArrowRight />
       <div>
        <small>Production branch</small>
        <code>orbit-deploy</code>
       </div>
       <ArrowRight />
       <div>
        <small>{configured ? 'Worker' : 'Suggested Worker'}</small>
        <strong>{info.plan.worker || 'Choose a name'}</strong>
       </div>
      </div>
     )}
     {info && (
      <div className="row spread">
       <span className={configured ? 'green' : 'muted'}>
        {configured ? 'Configured' : 'Setup required'} · {info.framework}
       </span>
       {configured && <Site url={records?.url || info.plan.url} />}
      </div>
     )}
     {(!online || busy || notice) && <p role="status">{!online ? 'Waiting for the PC to reconnect…' : busy ? busy + '…' : notice}</p>}
     {error && (
      <p role="alert" className="gold">
       {error}
      </p>
     )}
     {b.cloudAlert && <p className="gold">{b.cloudAlert}</p>}
     {info && !info.ready && (
      <div className="stack cloud-hint">
       <h3>Authorize Cloudflare on your PC</h3>
       <p>
        Use an authorized server session or set ORBIT_CF_TOKEN, ORBIT_CF_ACCOUNT and ORBIT_CF_BUILD_TOKEN_ID in the server environment. Restart Nexus and
        refresh this page.
       </p>
       {info.authorization?.startsWith('https://') ? (
        <Site url={info.authorization} label="Manage GitHub installations" />
       ) : (
        <small>{info.authorization}</small>
       )}
      </div>
     )}
     {info && !info.plan.repo && <AddProjectButton />}
    </section>
    {draft && info && (
     <div className="cloud-columns">
      <div className="stack">
       {step > 0 ? (
        <section className="panel stack">
         <div className="row spread">
          <h2>Connect a Worker</h2>
          {configured && (
           <button
            disabled={blocked}
            onClick={() => {
             setDraft(target)
             go(0)
            }}>
            Cancel
           </button>
          )}
         </div>
         <ol className="cloud-steps">
          {['Source', 'Worker', 'Review'].map((name, i) => (
           <li key={name} aria-current={step === i + 1 ? 'step' : undefined}>
            {step > i + 1 ? <Check /> : i + 1} {name}
           </li>
          ))}
         </ol>
         <fieldset disabled={blocked} className="stack">
          {step === 1 && (
           <>
            <label>
             Project template
             <select value={draft.template} onChange={e => run('Checking template', () => load(e.target.value))}>
              {Object.entries(templates).map(([id, name]) => (
               <option key={id} value={id}>
                {name}
               </option>
              ))}
             </select>
            </label>
            <p>Review the commands Cloudflare will run from this repository. Only continue with trusted code.</p>
            <button type="button" onClick={() => operate('advice')}>
             Ask coordinator
            </button>
           </>
          )}
          {step === 2 && (
           <>
            <div className="cloud-choice">
             {[false, true].map(existing => (
              <button key={String(existing)} aria-pressed={draft.existing === existing} onClick={() => change({existing})}>
               {existing ? 'Existing Worker' : 'New Worker'}
              </button>
             ))}
            </div>
            {draft.existing && workers.length ? (
             <label>
              Worker name
              <select value={draft.worker} onChange={e => change({worker: e.target.value})}>
               {!workers.includes(draft.worker) && <option value="">Select a Worker</option>}
               {workers.map(name => (
                <option key={name}>{name}</option>
               ))}
              </select>
             </label>
            ) : (
             <label>
              Worker name
              <input value={draft.worker} autoCapitalize="none" spellCheck={false} onChange={e => change({worker: e.target.value.trim()})} />
             </label>
            )}
            {draft.existing && (
             <button disabled={!info.ready} onClick={() => connect('list')}>
              List Workers
             </button>
            )}
            <label>
             Custom domain (optional)
             <input
              disabled={draft.private}
              placeholder="app.example.com"
              value={draft.domain || ''}
              autoCapitalize="none"
              spellCheck={false}
              onChange={e => change({domain: e.target.value.trim()})}
             />
            </label>
            <label className="row">
             <input
              type="checkbox"
              checked={draft.private}
              onChange={e => change(e.target.checked ? {private: true, preview: false, domain: '', autoRollback: false} : {private: false})}
             />
             Private deployment
            </label>
            {draft.private && <p>Private setup requires public domains, workers.dev and previews to be disabled. Verify access controls separately.</p>}
            <label className="row">
             <input type="checkbox" disabled={draft.private} checked={draft.preview} onChange={e => change({preview: e.target.checked})} />
             Enable previews from orbit-preview
            </label>
            <label className="row">
             <input type="checkbox" disabled={draft.private} checked={draft.autoRollback} onChange={e => change({autoRollback: e.target.checked})} />
             Automatically roll back after repeated server errors
            </label>
            {draft.autoRollback && (
             <p>
              Cloudflare checks the new release even when this PC is offline. Three failed probes and a verified healthy previous version are required. After
              setup, manage this policy in Studio.
             </p>
            )}
           </>
          )}
          {step !== 2 && (
           <dl className="cloud-spec">
            <dt>Repository</dt>
            <dd>{draft.repo || 'Unavailable'}</dd>
            <dt>Root</dt>
            <dd>{draft.root || '/'}</dd>
            <dt>Build</dt>
            <dd>
             <code>{draft.build || 'No build step'}</code>
            </dd>
            <dt>Deploy</dt>
            <dd>
             <code>{draft.deploy}</code>
            </dd>
            {step === 3 && (
             <>
              <dt>Worker</dt>
              <dd>
               {draft.worker} · {draft.existing ? 'Existing' : 'New'}
              </dd>
              <dt>Domain</dt>
              <dd>{draft.domain || 'No custom domain'}</dd>
              <dt>Access</dt>
              <dd>{draft.private ? 'Private' : 'Public'}</dd>
              <dt>Previews</dt>
              <dd>{draft.preview ? 'Enabled' : 'Off'}</dd>
              <dt>Auto rollback</dt>
              <dd>{draft.autoRollback ? 'Enabled' : 'Off'}</dd>
             </>
            )}
           </dl>
          )}
          {info.warnings?.map(w => (
           <p className="gold" key={w}>
            {w}
           </p>
          ))}
          {step > 1 && !draft.private && <p className="gold">This Worker may be public even if the repository is private.</p>}
          {step === 3 && inspection && (
           <>
            <p>{inspection.message}</p>
            <Site url={inspection.githubUrl} label="Review GitHub access" />
           </>
          )}
          <div className="row spread">
           {step > 1 && <button onClick={() => go(step - 1)}>Back</button>}
           {step === 1 ? (
            <button className="primary" disabled={!info.supported || !draft.repo} onClick={() => go(2)}>
             Choose Worker <ArrowRight />
            </button>
           ) : step === 2 ? (
            <button
             className="primary"
             disabled={!draft.worker || !info.ready || !!(draft.existing && workers.length && !workers.includes(draft.worker))}
             onClick={() => connect('inspect')}>
             Check connection <ArrowRight />
            </button>
           ) : (
            <button className="primary" disabled={!inspection || (!inspection.ready && !inspection.connected)} onClick={() => connect('setup')}>
             <Cloud />
             Connect Worker
            </button>
           )}
          </div>
         </fieldset>
        </section>
       ) : (
        <>
         <section className="panel stack">
          <div className="row spread">
           <h2 className="row">
            <Activity />
            Production
           </h2>
           <button disabled={blocked} onClick={() => go(1)}>
            Edit setup
           </button>
          </div>
          <Production records={records} plan={info.plan} />
          <div className="row tools">
           {operationNames.map(action => (
            <button
             key={action}
             disabled={blocked || !info.ready || (action === 'preview' && !info.plan.preview) || (action === 'health' && info.plan.private)}
             className={action === 'release' ? 'primary' : action === 'rollback' ? 'danger' : ''}
             onClick={() => operate(action)}>
             {action === 'rollback' ? <RotateCcw /> : action === 'release' ? <GitBranch /> : null}
             {operations[action][0]}
            </button>
           ))}
          </div>
         </section>
         <section className="panel stack">
          <div className="row spread">
           <h2 className="row">
            <History />
            Deployment history
           </h2>
           <button disabled={blocked || !info.ready} onClick={() => run('Refreshing history', refresh)}>
            <RefreshCw />
            Refresh history
           </button>
          </div>
          {records?.history.length === 0 && <p>No builds yet. Publish a release to start the first production build.</p>}
          {records?.history.map(item => (
           <div key={item.id} className="cloud-run stack">
            <div className="row spread">
             <div>
              <strong>{item.status}</strong> · <code>{item.sha?.slice(0, 10) || 'Unknown commit'}</code>
              <small>
               {item.branch} · {new Date(item.at).toLocaleString()} {item.duration != null && ' · ' + item.duration + ' s'}
              </small>
              <Site url={item.url} label={item.branch === 'orbit-preview' ? 'Open preview' : 'Open build'} />
             </div>
             <button
              disabled={blocked}
              aria-expanded={logs?.id === item.id}
              onClick={() =>
               logs?.id === item.id
                ? showLogs(undefined)
                : run('Loading logs', async () => {
                   const result = await cloud('logs', {id: item.id})
                   if (result) showLogs({id: item.id, text: result.logs})
                  })
              }>
              <Terminal />
              {logs?.id === item.id ? 'Hide logs' : 'View logs'}
             </button>
            </div>
            {logs?.id === item.id && <pre>{logs.text || 'No logs available.'}</pre>}
           </div>
          ))}
         </section>
        </>
       )}
      </div>
      <aside className="stack">
       <section className="panel stack">
        <h2 className="row">
         <ShieldCheck />
         Connections
        </h2>
        <div className="row spread">
         GitHub <span>{info.plan.repo ? 'Origin detected' : 'Missing origin'}</span>
        </div>
        <div className="row spread">
         Cloudflare <span>{!info.ready ? 'Authorization required' : records ? 'Connected' : 'Credentials available'}</span>
        </div>
        <Site url={info.authorization} label="Manage GitHub installations" />
       </section>
       <Publishing />
       {configured && (
        <section className="panel stack">
         <h2 className="row">
          <KeyRound />
          Worker secrets
         </h2>
         <p>Values are write-only. Reuse a name to replace its value.</p>
         {!!records?.secrets.length && <code>{records.secrets.join(', ')}</code>}
         <form className="stack" onSubmit={secret} autoComplete="off">
          <label>
           Secret name
           <input name="name" required maxLength={128} pattern="[A-Za-z_][A-Za-z_0-9]*" placeholder="API_KEY" spellCheck={false} />
          </label>
          <label>
           Secret value
           <input type="password" name="value" maxLength={5000} required autoComplete="new-password" />
          </label>
          <button disabled={blocked || !info.ready}>Save secret</button>
         </form>
        </section>
       )}
      </aside>
     </div>
    )}
   </div>
  </div>
 )
}

function Production({records, plan}: {records?: Records; plan: Plan}) {
 const latest = records?.history.find(item => item.branch === 'orbit-deploy')
 const successful = records?.history.find(item => item.branch === 'orbit-deploy' && item.status === 'success')
 return (
  <>
   <p>
    {plan.worker} · {plan.private ? 'Private' : 'Public'} · Production history
   </p>
   <dl className="cloud-spec">
    <dt>Deployment</dt>
    <dd>{records?.deployment || 'Unconfirmed'}</dd>
    <dt>Last successful commit</dt>
    <dd>
     <code>{successful?.sha || 'Unconfirmed'}</code>
    </dd>
    <dt>Latest build</dt>
    <dd>{latest ? latest.status + ' · ' + new Date(latest.at).toLocaleString() : 'No production build reported'}</dd>
    <dt>Build commit</dt>
    <dd>
     <code>{latest?.sha || 'Unavailable'}</code>
    </dd>
    <dt>Build duration</dt>
    <dd>{latest?.duration != null ? latest.duration + ' s' : 'Unavailable'}</dd>
   </dl>
   <small>Cloudflare reports the deployment ID. The live commit may differ from the last successful build after a rollback or manual change.</small>
  </>
 )
}
