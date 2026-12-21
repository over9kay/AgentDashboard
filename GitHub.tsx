import {useState} from 'react'
import {ArrowUpRight,GitPullRequest,RefreshCw} from 'lucide-react'
import {useOrbit} from './client'

export function GitHub(){
  const {b,send,notify,setView}=useOrbit()
  const [snapshot,update]=useState<any>()
  const [busy,setBusy]=useState('')
  const url=b.github
  const status=url && snapshot?.url===url ? snapshot : null
  async function load(op:'github'|'githubStatus'){
    setBusy(op)
    try {
      const data=await send(op)
      if(op==='githubStatus')update(data)
      else if(data && !data.url)notify('No GitHub origin configured')
    } finally {setBusy('')}
  }
  return <section className="panel stack">
    <h2 className="row"><GitPullRequest/>GitHub</h2>
    <button type="button" disabled={!!busy} onClick={()=>load('github')}>Detect GitHub origin</button>
    <small>Detection reads local Git settings only.</small>
    <button type="button" onClick={()=>setView('deployments')}>Set up Cloudflare deployments <ArrowUpRight/></button>
    {url && <>
      <a href={url} target="_blank" rel="noreferrer">{url.slice('https://github.com/'.length)} <ArrowUpRight/></a>
      <div className="row tools">
        {[['Commits','commits/'],['Pull requests','pulls'],['Actions','actions']].map(([label,path])=>
          <a key={path} href={url+'/'+path} target="_blank" rel="noreferrer">{label}</a>)}
      </div>
      <button type="button" disabled={!!busy} onClick={()=>load('githubStatus')}>
        <RefreshCw/>{busy==='githubStatus'?'Syncing…':'Sync pull requests'}
      </button>
      <small>Sync uses your signed-in GitHub CLI to read up to 20 open pull requests, checks and reviews. It never pushes changes.</small>
      {status && <div className="stack" aria-live="polite">
        <small>Synced {new Date(status.syncedAt).toLocaleString()}</small>
        {!status.pulls.length && <p>No open pull requests.</p>}
        {status.pulls.map((pr:any)=><div key={pr.number}>
          <a href={url+'/pull/'+pr.number} target="_blank" rel="noreferrer">#{pr.number} {pr.title}</a>
          <div className="row tools">
            {pr.draft && <small>Draft</small>}
            <small className={pr.ci==='Passed'?'green':pr.ci==='Failed'?'red':pr.ci==='Pending'?'gold':''}>CI · {pr.ci}</small>
            <small>{pr.review}</small>
          </div>
        </div>)}
      </div>}
    </>}
  </section>
}
