import {useState} from 'react'
import {ArrowUpRight, Bot, Check, Copy, Link2, Monitor, ShieldCheck, Terminal} from 'lucide-react'
import {Heading, useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {KnownDevices, ThisDevice} from './Devices'
import RemoteControl from './RemoteControl'
import './connections.css'

const endpoint = 'https://stats.liquidbrain.games/nexus/mcp'
const names = {chatgpt: 'ChatGPT', claude: 'Claude', local: 'Local clients'}
// Engine payload shapes, limited to the fields this view reads.
type Client = keyof typeof names
type Proposal = {
 id: string
 client: Client
 connectionId?: string
 title: string
 detail: string
 created: number
 status: 'pending' | 'approved' | 'starting' | 'started' | 'rejected' | 'revoked' | 'failed'
 run?: string
}
type AuditEntry = {at: number; client: Client; action: string; id?: string}
type Run = {id: string; live?: boolean}
type Profile = {name: string; model?: string; effort?: string}
const when = (stamp: number) => new Date(stamp).toLocaleString()
function Snippet({value}: {value: string}) {
 const {notify} = useOrbit()
 const [copied, set] = useState(false)
 async function copy() {
  try {
   await navigator.clipboard.writeText(value)
   set(true)
   setTimeout(() => set(false), 2000)
  } catch {
   notify('Select the text and copy it manually.')
  }
 }
 return (
  <div className="nx-snippet">
   <code>{value}</code>
   <button type="button" className="icon" aria-label="Copy to clipboard" title="Copy" onClick={copy}>
    {copied ? <Check /> : <Copy />}
   </button>
  </div>
 )
}

export default function Connections() {
 const {b} = useOrbit()
 return (
  <div className="nx-connections">
   <Heading caption="Connect your assistants to this project. The paired PC must be online.">Connections</Heading>
   <div className="nx-stack">
    <ProjectConnections key={b.name} />
    {studio ? (
     <ThisDevice />
    ) : (
     <>
      <RemoteControl />
      <KnownDevices />
     </>
    )}
   </div>
  </div>
 )
}
function ProjectConnections() {
 const {db, b, send, online, team} = useOrbit()
 const [busy, setBusy] = useState(false)
 const inbox: Proposal[] = b.nexus?.proposals || []
 const active = inbox.filter(
  p => ['pending', 'approved', 'starting'].includes(p.status) || (p.status === 'started' && b.runs.some((r: Run) => r.id === p.run && r.live))
 )
 const verified = b.mode === 'verified' && !!b.check
 const localPath = db.nexusPath?.replaceAll('\\', '/')
 const locked = !online || busy || !localPath
 const worker = team.profiles.find((p: Profile) => p.name === 'Developer')
 const release = b.publishing?.enabled
  ? b.publishing.deploy
   ? 'Verified changes can merge, push and deploy automatically.'
   : 'Verified changes can merge and push automatically.'
  : 'Verified changes can merge automatically.'
 async function apply(data: any, question?: string) {
  if (locked || (question && !confirm(question))) return
  setBusy(true)
  try {
   await send('nexus', data)
  } finally {
   setBusy(false)
  }
 }
 return (
  <>
   {studio ? (
    <section className="panel stack">
     <h2 className="row">
      <Monitor />
      This PC required
     </h2>
     <p>Open Nexus on your paired computer to enable projects and review proposals. The Remote view keeps proposals and local paths private.</p>
    </section>
   ) : (
    <section className="panel stack">
     <h2 className="row">
      <ShieldCheck />
      Access to {b.name}
     </h2>
     <p>
      A connected assistant is a chat in ChatGPT, Claude or a local app that can ask Nexus about this project. It can read status summaries and propose work.
      You decide what starts.
     </p>
     {!localPath && <p className="gold">Restart the paired engine to enable connections.</p>}
     <div className="nx-clients">
      {Object.entries(names).map(([client, label]) => {
       const enabled = b.nexus?.access?.[client] === true
       return (
        <div className="nx-client" key={client}>
         <strong className="row">
          {client === 'local' ? <Terminal /> : <Bot />}
          {label}
         </strong>
         <small>{client === 'local' ? 'Apps running on this PC' : 'Owner sign-in required'}</small>
         <button
          type="button"
          role="switch"
          aria-label={label + ' access'}
          aria-checked={enabled}
          disabled={locked}
          onClick={() =>
           apply(
            {action: 'access', client, enabled: !enabled},
            enabled
             ? 'Disable ' + label + ' for ' + b.name + ' and revoke open approvals? Running tasks continue.'
             : 'Allow ' +
                label +
                ' to read summaries for ' +
                b.name +
                ' and submit proposals? ' +
                (client === 'local' ? 'Local processes on this PC share this permission.' : 'You must also connect your account.')
           )
          }>
          <span />
          {enabled ? 'Enabled' : 'Off'}
         </button>
        </div>
       )
      })}
     </div>
    </section>
   )}
   {!studio && (
    <section className="panel stack" aria-label="Proposal inbox">
     <h2 className="row">
      <Bot />
      Proposal inbox <small>{active.length} open</small>
     </h2>
     {!verified && <p className="gold">Configure verified merging in General before approving work.</p>}
     {!active.length && (
      <p>
       Try asking “Propose a task in Nexus for {b.name}.” Review the details here, select Approve once, then ask the same assistant to start it. For a different
       project, add it in Nexus and enable its connection first.
      </p>
     )}
     {active.map(p => (
      <article className="nx-proposal" key={p.id}>
       <small>
        {names[p.client]}
        {p.connectionId && ' · Connection ' + p.connectionId.slice(0, 8)} · {when(p.created)} · {p.status}
       </small>
       <h3 dir="auto">{p.title}</h3>
       <p className="nx-detail" dir="auto">
        {p.detail}
       </p>
       {p.status === 'pending' && (
        <>
         <small>
          Developer · {worker?.model || team.model} · {worker?.effort || team.effort}. {release}
         </small>
         <div className="row">
          <button
           className="green"
           disabled={locked || !verified}
           onClick={() =>
            apply(
             {action: 'approve', id: p.id},
             'Allow ' + names[p.client] + ' to start this exact task once in ' + b.name + ' and guide its active run? ' + release
            )
           }>
           Approve once
          </button>
          <button disabled={locked} onClick={() => apply({action: 'reject', id: p.id})}>
           Reject
          </button>
         </div>
        </>
       )}
       {p.status === 'approved' && <small>Ask {names[p.client]} to start the approved proposal. This permission works once.</small>}
       {['approved', 'started'].includes(p.status) && (
        <button disabled={locked} onClick={() => apply({action: 'revoke', id: p.id})}>
         {p.status === 'started' ? 'Revoke guidance' : 'Revoke approval'}
        </button>
       )}
      </article>
     ))}
     <small>
      Live guidance requires an active Codex app-server turn. Other runners report when guidance is unavailable. Revoke guidance to prevent new messages, or
      stop a run in Active Runs.
     </small>
     {!!b.nexus?.audit?.length && (
      <details>
       <summary>Recent connection activity</summary>
       {b.nexus.audit.slice(0, 30).map((a: AuditEntry) => (
        <p key={[a.at, a.client, a.action, a.id].join(':')}>
         {when(a.at)} · {names[a.client] || 'Owner'} · {a.action}
        </p>
       ))}
      </details>
     )}
    </section>
   )}
   <section className="panel stack">
    <h2 className="row">
     <Link2 />
     Connect a web app
    </h2>
    <p>
     In ChatGPT, add a custom MCP server. In Claude, add a custom connector. Name it Nexus, paste this URL and authorize it with your Studio owner account.
    </p>
    <Snippet value={endpoint} />
    <a className="row" href="https://stats.liquidbrain.games/nexus/connections" target="_blank" rel="noopener noreferrer">
     Manage web connections <ArrowUpRight />
    </a>
    <small>Availability depends on your plan and workspace permissions. Disabling access for a project leaves account connections in place.</small>
   </section>
   {!studio && localPath && (
    <section className="panel stack">
     <h2 className="row">
      <Terminal />
      Connect a local client
     </h2>
     <p>Enable Local clients above. Register Nexus in your preferred client, then restart it. All local clients share the same project access.</p>
     <strong>Codex CLI</strong>
     <Snippet value={'codex mcp add nexus -- node "' + localPath + '"'} />
     <strong>Claude Code</strong>
     <Snippet value={'claude mcp add --transport stdio --scope user nexus -- node "' + localPath + '"'} />
     <details>
      <summary>Claude Desktop configuration</summary>
      <p>Add the nexus entry to your existing mcpServers object. Keep your other entries.</p>
      <Snippet value={JSON.stringify({mcpServers: {nexus: {command: 'node', args: [localPath]}}}, null, 2)} />
     </details>
    </section>
   )}
  </>
 )
}
