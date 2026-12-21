import * as fs from 'node:fs/promises'
import path from 'node:path'
import {ci,projectFacts} from './verification-detect.ts'
import * as npm from './dependencies-npm.ts'
import {preparePython} from './dependencies-python.ts'
import {runCheck} from './git2.ts'

export type Environment={prefix:string,cleanup:()=>Promise<void>,output:string}
const empty:Environment={prefix:'',cleanup:async()=>{},output:''}
type Progress=(label:string)=>void

// Called only for isolated builder, detached test and combined candidate trees.
// A custom command keeps its original behavior. The built-in offline npm
// command also covers the two pre-existing, manually configured projects.
export async function prepareDependencies(b:any,cwd:string,signal:AbortSignal,progress:Progress,
 runner:typeof runCheck=runCheck,forBuilder=false):Promise<Environment>{
 signal.throwIfAborted()
 const id=b.verification?.selected||''
 if(b.setup&&b.setup!==ci)return {...empty,output:await runner(cwd,b.setup,signal)}
 if(!b.setup&&id.includes('python')&&!forBuilder){
  progress('Preparing Python dependencies')
  return {...empty,...await preparePython(cwd,runner,signal,id==='python-pytest')}
 }
 if(!b.setup&&!/^(?:npm-|node-|bootstrap-node|coordinator-node)/.test(id))return empty
 const {signals,dependencies,locked,files}=await projectFacts(cwd)
 if(!b.setup&&(!signals.npm||(!dependencies&&!locked)))return empty
 if([...files].some(k=>/^node_modules(?:\/|$)/i.test(k)))throw Error('Remove tracked node_modules before automatic setup.')
 const modules=path.join(cwd,'node_modules')
 const previous=await fs.lstat(modules).catch(e=>{if(e.code!=='ENOENT')throw e})
 if(previous&&(!previous.isDirectory()||previous.isSymbolicLink()))throw Error('Unsafe dependency directory.')
 let removeLock=empty.cleanup
 try{
  if(!locked&&!b.setup){
   if([...files].some(file=>/^\.npmrc$/i.test(file)))throw Error('Commit a public npm lockfile for projects with custom registry settings.')
   if(files.has('yarn.lock')||files.has('pnpm-lock.yaml')||files.has('bun.lock')||files.has('bun.lockb'))
    throw Error('This project requires another package manager.')
   progress('Resolving public npm dependencies')
   removeLock=await npm.prepareUnlocked(cwd,signal)
  }
  progress('Installing npm dependencies')
  let output:string
  try{output=await runner(cwd,ci,signal)}
  catch(e){
   signal.throwIfAborted()
   if(!locked||!/ENOTCACHED|only-if-cached|cache (?:miss|is empty)|EINTEGRITY/i.test(e.output||e.message))throw e
   progress('Downloading missing npm packages')
   await npm.warmNpm(cwd,signal)
   signal.throwIfAborted()
   progress('Installing npm dependencies')
   output=await runner(cwd,ci,signal)
  }
  // Keep generated packages out of status and the builder's Git diff even
  // if the project does not ship a .gitignore. Never edit a tracked file.
  const dir=await fs.lstat(modules).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(dir&&dir.isDirectory()&&!dir.isSymbolicLink()){
   await fs.writeFile(path.join(modules,'.gitignore'),'*\n',{flag:'wx'}).catch(e=>{if(e.code!=='EEXIST')throw e})
  }
  return {...empty,output}
 }finally{await removeLock()}
}
