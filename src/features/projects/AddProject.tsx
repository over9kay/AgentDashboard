import {useState, type FormEvent} from 'react'
import {ArrowRight, ChevronRight, FolderOpen, FolderPlus, GitFork, Monitor, Plus} from 'lucide-react'
import {useOrbit} from '../../app/client'
import {studio} from '../../../integrations/remote/studio'
import {GitHubFields, connection, confirmConnection} from './GitHub.tsx'

export type ProjectChoice = 'choose' | 'local' | 'github' | 'new'
const choices = [
 {id: 'local', title: 'Open local folder', icon: FolderOpen, detail: 'Use a folder on this PC and keep its Git history.'},
 {id: 'github', title: 'Import from GitHub', icon: GitFork, detail: 'Clone a public or private repository into a new folder.'},
 {id: 'new', title: 'Create new project', icon: FolderPlus, detail: 'Start with an empty folder and a new Git repository.'}
] as const

export function ProjectChoices({choose}: {choose: (value: ProjectChoice) => void}) {
 return (
  <div className="stack project-choices">
   {choices.map(({id, title, icon: Icon, detail}) => (
    <button key={id} type="button" aria-label={title} aria-describedby={'project-hint-' + id} disabled={studio && id !== 'github'} onClick={() => choose(id)}>
     <span className={'project-symbol ' + id}>
      <Icon />
     </span>
     <span className="space">
      <strong>{title}</strong>
      <small id={'project-hint-' + id}>{detail}</small>
     </span>
     <ChevronRight />
    </button>
   ))}
   {studio ? (
    <div className="import-note">
     <Monitor />
     <span>
      For local folders, open Nexus on the paired computer and choose <b>Remote → Connect this PC</b>.
     </span>
    </div>
   ) : (
    <small>Already have the code on this PC? Open its folder to avoid creating a second copy.</small>
   )}
  </div>
 )
}

export function LocalProjectForm({create, close, busy, setBusy}: {create: boolean; close: () => void; busy: boolean; setBusy: (busy: boolean) => void}) {
 const {send, notify, online, setView} = useOrbit()
 const [error, setError] = useState('')
 async function submit(e: FormEvent<HTMLFormElement>) {
  e.preventDefault()
  if (busy || !online) return
  const form = new FormData(e.currentTarget)
  const root = String(form.get('root'))
   .trim()
   .replace(/^"([^"]+)"$/, '$1')
  const name = String(form.get('name')).trim()
  const init = form.has('init'),
   link = connection(form)
  if (init && !confirm('If Git is absent, create a local repository and an empty initial commit? No files will be staged.')) return
  if (!confirmConnection(link, root)) return
  setError('')
  setBusy(true)
  try {
   const answer = await send('project', {root, name, init, create, ...link})
   if (!answer?.name) {
    setError(answer?.error || 'Could not confirm the project. Check the project list before retrying.')
    return
   }
   close()
   await send('switch', {name: answer.name})
   if (form.has('review') || answer.warning) setView('settings')
   if (answer.warning) notify('Added ' + answer.name + '. ' + answer.warning)
   else if (link.privateRepo) notify('Created a private repository. Make the first push before turning on automatic publishing.')
   else notify('Added ' + answer.name + (answer.github ? ' · ' + answer.github.slice('https://github.com/'.length) : ''))
  } finally {
   setBusy(false)
  }
 }
 return (
  <form className="stack" onSubmit={submit} autoComplete="off">
   <p>
    {create
     ? 'Choose a new folder inside an existing directory. Nexus initializes Git on main with an empty first commit.'
     : 'Use the project’s root folder. Nexus works in this checkout and detects its GitHub origin.'}
   </p>
   <label>
    {create ? 'New folder path' : 'Project folder'}
    <input name="root" autoFocus required maxLength={500} placeholder="C:\AIProjects\MyGame" spellCheck={false} disabled={busy} />
    <small>{create ? 'Include the new folder name in the path.' : 'In File Explorer, right-click the folder and choose Copy as path.'}</small>
   </label>
   <label>
    Display name <small>(optional)</small>
    <input name="name" disabled={busy} placeholder="Defaults to folder name" maxLength={80} />
   </label>
   {!create && (
    <label className="row">
     <input type="checkbox" name="init" disabled={busy} />
     Initialize Git if needed
    </label>
   )}
   <GitHubFields mode={create ? 'new' : 'local'} disabled={busy} />
   <label className="row">
    <input type="checkbox" name="review" disabled={busy} />
    Review project settings after adding
   </label>
   <div className="import-note">
    <Monitor />
    <span>Agents start from committed files. Nexus checks for verification tests when the project is added.</span>
   </div>
   {!online && (
    <small role="status" className="gold">
     Waiting for the PC to reconnect…
    </small>
   )}
   {error && (
    <p role="alert" className="red">
     {error}
    </p>
   )}
   <button className="primary" type="submit" disabled={!online || busy}>
    {create ? <Plus /> : <ArrowRight />}
    {busy ? 'Adding project…' : create ? 'Create project' : 'Add project'}
   </button>
  </form>
 )
}
