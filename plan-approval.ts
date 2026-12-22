import {createHash} from 'node:crypto'
import {teamKey} from './core.ts'
import {runnable} from './graph.ts'

// Only an entire, affirmative operator message can authorize existing work.
// Questions, qualifications, quoted commands and new requirements go to chat.
function intent(text:string){
 if(typeof text!=='string')return null
 let command=text.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.!]+$/,'')
  .replace(/^(?:yes|yeah|yep|ok|okay|sure|sounds good|looks good|approved)[,.!]? /,'')
  .replace(/^please /,'').replace(/,? please$/,'').replace(/ now$/,'')
 const mode=command.match(/,? (in parallel|in order|sequentially|one at a time)$/)
 if(mode)command=command.slice(0,mode.index)
 const prefix=/^(?:go ahead|proceed)(?:,? and |, )/
 const affirmative=prefix.test(command)
 command=command.replace(prefix,'').replace(/^please /,'')
 const action=command.match(/^(?:implement|run|execute|start|begin|start working on|go ahead with|proceed with) (.+)$/)
 const object=action?.[1]||''
 const explicit=/^(?:the |this |that |your )?(?:proposed )?plan$/.test(object)||
  /^(?:the proposed|the|these|those|all proposed) (tasks|steps)$/.test(object)
 const direct=/^(go ahead|proceed|do it|go for it|let['’]s do it|start implementation|run parallel)$/.test(command)
 const short=action&&/^(it|this|that|them|(?:the )?implementation)$/.test(object)
 const qualified=(affirmative||mode)&&/^(?:implement|run|execute|start|begin)$/.test(command)
 if(!explicit&&!direct&&!short&&!qualified)return null
 return {explicit,parallel:mode?mode[1]==='in parallel':command==='run parallel'?true:undefined}
}

// Persist only the digest. Changes to the assignments, linked instructions,
// project policy or team require another review. Layout and run telemetry do not.
function binding(b:any,db:any,runId:string,steps:any[]){
 const ids=new Set(steps.map(t=>t.id))
 const notes=b.tasks.filter(t=>!t.archivedAt&&t.kind==='note'&&ids.has(t.parent))
  .map(t=>[t.id,t.parent,t.title,t.detail])
 return createHash('sha256').update(JSON.stringify([
  b.name,b.root,b.sessionId,b.feedSince,runId,b.mode,b.check,b.setup,b.memory,b.publishing,
  b.verification?.selected,b.slots,b.minutes,b.stall,b.retries,b.autoRepair,b.budget,
  db.backend,db.slots,teamKey(b.team||db),steps,notes
 ])).digest('hex')
}

export function rememberPlan(b:any,added:any[],runId:string,db:any){
 // Keep an explicit reference through follow-up questions. A new proposal,
 // even a roadmap containing only milestones, supersedes the earlier one.
 if(!added.length)return
 delete b.pendingPlan
 const message=b.chat.at(-1)
 if(!runId||message?.who!=='Coordinator'||message.run!==runId||!b.sessionId)return
 message.planIds=added.map(t=>t.id)
 if(added.some(runnable)){
  b.pendingPlan={runId,sessionId:b.sessionId,hash:binding(b,db,runId,added)}
 }
}

function proposal(b:any){
 return b.chat.findLast(m=>m.who==='Coordinator'&&m.planIds?.length)
}

export function pendingPlan(b:any,db:any):string[]{
 const p=b.pendingPlan
 if(!p||p.sessionId!==b.sessionId)return []
 const message=proposal(b)
 if(!message||message.run!==p.runId||!Array.isArray(message.planIds))return []
 const ids=new Set(message.planIds)
 const index=new Map<string,any>(b.tasks.map(t=>[t.id,t]))
 const steps=message.planIds.map(id=>index.get(id))
 if(ids.size!==steps.length||steps.some(t=>!t||t.archivedAt||t.sessionId!==b.sessionId))return []
 if(p.hash!==binding(b,db,p.runId,steps))return []
 const jobs=steps.filter(runnable)
 if(jobs.some(t=>t.status!=='Planned'||t.attempts||t.retryRun||t.retryAt||b.auto.includes(t.id))||
    b.runs.some(r=>ids.has(r.task)))return []
 return jobs.map(t=>t.id)
}

// This function never queues anything. The controller consumes the proposal
// and updates scheduling, chat and audit history together in the same turn.
export function approvePlan(b:any,db:any,text:string,expectedRunId?:string){
 const command=intent(text)
 if(!command)return null
 const decline=(reply:string)=>({ids:[] as string[],reply,parallel:false})
 const p=b.pendingPlan
 if(!p||p.sessionId!==b.sessionId)return decline('There’s no pending plan in this conversation. Ask me to propose tasks first.')
 if(expectedRunId!==undefined&&expectedRunId!==p.runId)
  return decline('The proposed plan changed. Review the latest proposal before starting it.')
 const ids=pendingPlan(b,db)
 if(!ids.length)return decline('The plan, its tasks or the project settings changed. Review the tasks on the map or request a new plan.')
 if(!command.explicit&&proposal(b)!==b.chat.at(-1))
  return decline('To run the earlier proposal, say “implement the plan”.')
 if(b.paused)return decline('Scheduling is paused. Resume it before starting the plan.')
 if(b.budget>0&&b.used>=b.budget)return decline('The project token limit has been reached. Check the budget before starting the plan.')
 if(b.runs.some(r=>r.live&&r.role==='Coordinator'))return decline('Wait for the coordinator to finish before starting a plan.')
 const busy=b.auto.length||b.runs.some(r=>r.live&&r.main)
 if(busy&&command.parallel!==undefined&&command.parallel!==b.parallel)
  return decline('Another queue is using a different run order. Let it finish first or say “implement the plan” to keep the current order.')
 const parallel=command.parallel??(busy?b.parallel:true)
 const count=ids.length===1?'1 task':ids.length+' tasks'
 const order=ids.length===1?'':parallel?' with independent tasks in parallel':' in order'
 return {ids,parallel,reply:'Queued '+count+' from this plan'+order+'.'}
}
