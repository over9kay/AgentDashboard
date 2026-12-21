import {execFileSync} from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'

function git(cwd,...args){
 try{return execFileSync('git.exe',args,{cwd,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000}).trim()}
 catch(e){throw Error((e.stderr||e.stdout||e.message).trim().slice(-2000))}
}
function clean(root){
 if(path.resolve(git(root,'rev-parse','--show-toplevel'))!==root)throw Error('Project must be a Git root')
 const branch=git(root,'symbolic-ref','--short','HEAD')
 if(git(root,'status','--porcelain','--untracked-files=normal'))throw Error('Commit or stash project changes first')
 for(const marker of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply'])
 if(fs.existsSync(path.resolve(root,git(root,'rev-parse','--git-path',marker))))throw Error('Finish the current Git operation first')
 return branch
}
export function prepare(root,r){
 r.target=clean(root)
 r.base=git(root,'rev-parse','HEAD')
 r.branch='orbit/'+r.id
 r.dir=path.join(process.env.LOCALAPPDATA,'Orbit','worktrees',r.id)
 git(root,'worktree','add','-b',r.branch,r.dir,r.base)
 return r.dir
}
export function integrate(root,r){
 if(git(r.dir,'symbolic-ref','--short','HEAD')!==r.branch||git(r.dir,'rev-parse','HEAD')!==r.base)throw Error('Unexpected worktree history. Inspect manually.')
 git(r.dir,'add','-A')
 if(git(r.dir,'diff','--cached','--name-only')){
 git(r.dir,'diff','--cached','--check')
 git(r.dir,'commit','-m','Orbit builder '+r.id)
 r.commit=git(r.dir,'rev-parse','HEAD')
 r.files=git(r.dir,'diff','--name-only',r.base,r.commit)
 if(clean(root)!==r.target)throw Error('Target branch changed')
 const head=git(root,'rev-parse','HEAD')
 git(root,'merge-base','--is-ancestor',r.base,head)
 // Compute the merge without touching the user's index, including on conflict.
 const tree=git(root,'merge-tree','--write-tree',head,r.commit).split('\n')[0]
 const merge=git(root,'commit-tree',tree,'-p',head,'-p',r.commit,'-m','Merge '+r.branch)
 if(clean(root)!==r.target||git(root,'rev-parse','HEAD')!==head)throw Error('Target moved')
 git(root,'merge','--ff-only','--no-overwrite-ignore',merge)
 r.merge=merge
 }
 try{
 git(root,'worktree','remove',r.dir)
 git(root,'branch','-d',r.branch)
 r.cleaned=true
 }catch(e){r.warning=e.message}
}
