import {useState, type FormEvent} from 'react'
import {ArrowUpRight, GitPullRequest, RefreshCw} from 'lucide-react'
import {useOrbit} from '../../app/client'

type Link = {githubUrl?: string; privateRepo?: string}
export function connection(form: FormData): Link {
 if (form.has('githubUrl')) return {githubUrl: String(form.get('githubUrl')).trim()}
 if (form.has('privateRepo')) return {privateRepo: String(form.get('privateRepo')).trim()}
 return {}
}
export function confirmConnection(link: Link, folder: string) {
 if (link.privateRepo)
  return confirm(
   'Create a private GitHub repository named ' +
    link.privateRepo +
    ' on the signed-in account and connect it to ' +
    folder +
    '? No local files will be uploaded.'
  )
 if (link.githubUrl)
  return confirm('Set ' + link.githubUrl + ' as the Git origin for ' + folder + '? This only links the folder. It does not download, merge or upload files.')
 return true
}

export function GitHubFields({mode, disabled}: {mode: 'local' | 'new' | 'connect'; disabled: boolean}) {
 const [kind, pick] = useState(mode === 'connect' ? 'url' : 'auto')
 return (
  <div className="stack github-fields">
   <label>
    GitHub connection
    <select value={kind} onChange={e => pick(e.target.value)} disabled={disabled}>
     {mode !== 'connect' && <option value="auto">{mode === 'new' ? 'Local only' : 'Detect existing origin'}</option>}
     <option value="url">Connect existing repository</option>
     <option value="private">Create private repository</option>
    </select>
   </label>
   {kind === 'url' && (
    <>
     <label>
      GitHub repository URL
      <input
       name="githubUrl"
       type="url"
       disabled={disabled}
       required
       pattern="https://github\.com/[a-zA-Z0-9\-]+/[a-zA-Z0-9_.\-]+/?"
       spellCheck={false}
       autoCapitalize="none"
       placeholder="https://github.com/owner/repository"
       maxLength={170}
      />
     </label>
     <small>This sets origin without syncing files. To download an existing repository, choose Import from GitHub instead.</small>
    </>
   )}
   {kind === 'private' && (
    <>
     <label>
      Private repository name
      <input
       name="privateRepo"
       required
       disabled={disabled}
       maxLength={100}
       pattern="[a-zA-Z0-9_.\-]+"
       placeholder="MyGame"
       spellCheck={false}
       autoCapitalize="none"
      />
     </label>
     <small>Creates an empty private repository on the signed-in GitHub account. Make the first push before enabling automatic publishing.</small>
    </>
   )}
  </div>
 )
}

export function GitHub() {
 const {b, send, notify, setView} = useOrbit()
 const [snapshot, update] = useState<any>()
 const [busy, setBusy] = useState('')
 const [linking, showForm] = useState(false)
 const [message, setMessage] = useState('')
 const url = b.github
 const status = url && snapshot?.url === url ? snapshot : null
 async function connect(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  const data = connection(new FormData(e.currentTarget))
  if (busy || !confirmConnection(data, b.root)) return
  setBusy('connect')
  setMessage('')
  try {
   const result = await send('connectGitHub', data)
   if (!result?.url) return setMessage(result?.error || 'Check the GitHub origin and try again.')
   showForm(false)
   notify('GitHub connected. Check that the local and remote branches match before enabling automatic publishing.')
  } finally {
   setBusy('')
  }
 }
 async function load(op: 'github' | 'githubStatus') {
  setBusy(op)
  try {
   const data = await send(op)
   if (op === 'githubStatus') update(data)
   else if (data && !data.url) notify('No GitHub origin configured')
  } finally {
   setBusy('')
  }
 }
 return (
  <section className="panel stack">
   <h2 className="row">
    <GitPullRequest />
    GitHub
   </h2>
   <button type="button" disabled={!!busy} onClick={() => load('github')}>
    Detect GitHub origin
   </button>
   <small>Detection reads local Git settings only.</small>
   {!url &&
    (!linking ? (
     <button type="button" disabled={!!busy} onClick={() => showForm(true)}>
      Connect GitHub
     </button>
    ) : (
     <form className="stack" onSubmit={connect} autoComplete="off">
      <GitHubFields mode="connect" disabled={!!busy} />
      {message && (
       <p className="red" role="alert">
        {message}
       </p>
      )}
      <div className="row end">
       <button
        type="button"
        disabled={!!busy}
        onClick={() => {
         showForm(false)
         setMessage('')
        }}>
        Cancel
       </button>
       <button type="submit" className="primary" disabled={!!busy}>
        {busy === 'connect' ? 'Connecting…' : 'Connect GitHub'}
       </button>
      </div>
     </form>
    ))}
   <button type="button" onClick={() => setView('deployments')}>
    Set up Cloudflare deployments <ArrowUpRight />
   </button>
   {url && (
    <>
     <a href={url} target="_blank" rel="noreferrer">
      {url.slice('https://github.com/'.length)} <ArrowUpRight />
     </a>
     <div className="row tools">
      {[
       ['Commits', 'commits/'],
       ['Pull requests', 'pulls'],
       ['Actions', 'actions']
      ].map(([label, path]) => (
       <a key={path} href={url + '/' + path} target="_blank" rel="noreferrer">
        {label}
       </a>
      ))}
     </div>
     <button type="button" disabled={!!busy} onClick={() => load('githubStatus')}>
      <RefreshCw />
      {busy === 'githubStatus' ? 'Syncing…' : 'Sync pull requests'}
     </button>
     <small>Sync uses your signed-in GitHub CLI to read up to 20 open pull requests, checks and reviews. It never pushes changes.</small>
     {status && (
      <div className="stack" aria-live="polite">
       <small>Synced {new Date(status.syncedAt).toLocaleString()}</small>
       {!status.pulls.length && <p>No open pull requests.</p>}
       {status.pulls.map((pr: any) => (
        <div key={pr.number}>
         <a href={url + '/pull/' + pr.number} target="_blank" rel="noreferrer">
          #{pr.number} {pr.title}
         </a>
         <div className="row tools">
          {pr.draft && <small>Draft</small>}
          <small className={pr.ci === 'Passed' ? 'green' : pr.ci === 'Failed' ? 'red' : pr.ci === 'Pending' ? 'gold' : ''}>CI · {pr.ci}</small>
          <small>{pr.review}</small>
         </div>
        </div>
       ))}
      </div>
     )}
    </>
   )}
  </section>
 )
}
