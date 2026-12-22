import {setup, SetupError, type Status} from './cf-setup.ts'
import type {CF, Plan} from './cloud-types.ts'

type Run = (args: string[], stdin?: string) => Promise<unknown>
type Fields = Record<string, unknown>
// A Worker's production configuration in trigger form. Build settings are compared by name.
type Trigger = {
 productionConfig: true
 external_script_id: string
 repo_connection: Fields
 branch_includes: string[]
 branch_excludes: string[]
 [setting: string]: unknown
}
const record = (value: unknown): value is Fields => typeof value === 'object' && value !== null

// cf exposes one production configuration per Worker, without trigger UUIDs.
// Never edit an existing configuration or enable automatic branch previews.
function transport(cf: CF, run: Run, branch: string): CF {
 let repository: Fields | undefined
 const read = async (tag: string): Promise<Trigger[]> => {
  let config: unknown
  try {
   config = await run(['builds', 'workers', 'get', tag])
  } catch (error) {
   if (record(error) && Number(error.code) === 12040) return []
   throw error
  }
  if (
   !record(config) ||
   config.script_tag !== tag ||
   config.auto_build_enabled !== true ||
   config.previews_enabled !== false ||
   !record(config.git_repository) ||
   config.git_repository.branch !== branch ||
   !config.production_settings
  )
   throw new SetupError('This Worker has different build or preview settings. Review Cloudflare Builds before connecting.')
  const production: Fields = record(config.production_settings) ? config.production_settings : {}
  const {build_command, deploy_command, root_directory, path_includes, path_excludes, build_token_uuid} = production
  return [
   {
    productionConfig: true,
    external_script_id: tag,
    repo_connection: config.git_repository,
    build_command,
    deploy_command,
    root_directory,
    path_includes,
    path_excludes,
    build_token_uuid,
    branch_includes: [branch],
    branch_excludes: []
   }
  ]
 }
 return {
  ...cf,
  async request(path, method = 'GET', body, full) {
   if (!path.startsWith('/builds/')) return cf.request(path, method, body, full)
   const tokens = /^\/builds\/tokens\?per_page=(\d+)&page=(\d+)$/.exec(path)
   if (tokens && method === 'GET') {
    const result = await run(['builds', 'tokens', 'list', '--per-page', tokens[1], '--page', tokens[2]])
    return {result}
   }
   const triggers = /^\/builds\/workers\/([a-zA-Z0-9_-]+)\/triggers$/.exec(path)
   if (triggers && method === 'GET') return read(triggers[1])
   if (path === '/builds/repos/connections' && method === 'PUT') {
    const saved = await run(['builds', 'repos', 'connections', 'replace', '--body', JSON.stringify(body)])
    repository = body
    return saved
   }
   if (path === '/builds/triggers' && method === 'POST' && repository && body.branch_includes[0] === branch) {
    const {build_command, deploy_command, root_directory, path_includes, path_excludes, build_token_uuid, external_script_id: tag} = body
    const settings = {build_command, deploy_command, root_directory, path_includes, path_excludes, build_token_uuid}
    const payload = {
     git_repository: {...repository, branch},
     production_settings: settings,
     previews_enabled: false,
     previews_base_config: {...settings, deploy_command: 'npx wrangler versions upload'}
    }
    await run(['builds', 'workers', 'create', tag, '--body', JSON.stringify(payload)])
    const [created] = await read(tag)
    if (
     created?.repo_connection.repo_id !== repository.repo_id ||
     created.repo_connection.provider_account_id !== repository.provider_account_id ||
     created.repo_connection.provider_type !== 'github' ||
     Object.entries(settings).some(([k, v]) => JSON.stringify(created[k]) !== JSON.stringify(v))
    )
     throw new SetupError('Cloudflare did not confirm the requested build settings. Refresh before retrying.')
    return created
   }
   throw new SetupError('This action requires the Workers Builds API.')
  }
 }
}

export async function cliConfigure(cf: CF, plan: Plan, apply: boolean, run: Run, lookup?: (repo: string) => Promise<any>): Promise<Status> {
 const production = transport(cf, run, 'orbit-deploy')
 if (!plan.preview) return setup(production, plan, apply, lookup)
 if (plan.private || !plan.previewDeploy) return {connected: false, workers: [], message: 'Choose a public template with a separate preview deployment.'}
 const previewPlan = {
  ...plan,
  worker: plan.worker + '-preview',
  preview: false,
  tag: plan.previewTag,
  existing: !!plan.previewTag,
  domain: '',
  deploy: plan.previewDeploy
 }
 const preview = transport(cf, run, 'orbit-preview')
 const check = await setup(preview, previewPlan, false, lookup, true)
 if (!check.ready && !check.connected) return {...check, message: 'Preview Worker. ' + check.message}
 const result = await setup(production, {...plan, preview: false}, apply, lookup)
 if (!result.connected) return result
 const other = apply ? await setup(preview, previewPlan, true, lookup, true) : check
 if (!other.connected)
  return {...result, connected: false, ready: other.ready, githubUrl: other.githubUrl, message: 'Production connected. Preview Worker. ' + other.message}
 return {...result, workers: other.workers, previewTag: other.tag, message: 'Cloudflare Builds is connected to orbit-deploy and orbit-preview.'}
}
