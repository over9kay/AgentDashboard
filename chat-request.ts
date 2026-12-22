// The Studio relay accepts only board, text and auto for owner chat. Use the same
// restricted chat commands on both transports. Strip the routing line before
// recording the message or sharing it with a worker. All IDs are rechecked
// against the paired board, current proposal and live attempts on the PC.
type Recipient={run:string,attempt:number}
export function chatRequest(input:string,planId:string,targets:Recipient[]=[]){
 if(targets.length)return '/guide '+targets.map(t=>t.run+'@'+t.attempt).join(',')+'\n'+input
 return '/plan '+(planId||'none')+'\n'+input
}
export function parseChat(input:string){
 const header=/^\/(guide|plan) ([^\n]+)\n([\s\S]*)$/.exec(input)
 if(!header)return {text:input,expected:undefined,targets:[] as Recipient[]}
 const [,mode,value,body]=header
 const text=body.trim()
 if(!text||value.length>1500)throw Error('Check the message and recipients.')
 if(mode==='plan'){
  if(!/^[\w.-]{1,80}$/.test(value))throw Error('Invalid plan reference.')
  return {text,expected:value,targets:[] as Recipient[]}
 }
 const targets=value.split(',').map(s=>{
  const parts=/^([\w.-]{1,80})@([1-9]\d{0,8})$/.exec(s)
  if(!parts)throw Error('Choose an active agent.')
  return {run:parts[1],attempt:Number(parts[2])}
 })
 if(targets.length>16)throw Error('Select at most 16 active agents.')
 return {text,expected:undefined,targets}
}

// A model can choose recipients, never authorize starting a job or turn a
// question, project material or a status request into a message to agents.
export function requestsGuidance(text:string){
 const clean=text.trim().toLowerCase()
 if(/^(?:don['’]t|do not|never|why|what|how|when|who|should|if)\b|\b(?:tell|ask|let|notify|message|update|send) (?:me|us)\b/.test(clean))return false
 return /^(?:(?:please|also|now|hey|coordinator|could you|can you|would you)[,\s]+)*(?:tell|ask|instruct|remind|have|let|notify|message|guide|direct|update|pass (?:this|that|my|the)|send (?:this|that|my|the)|make sure)\s+(?:the |our |my )?(?:[\s\S]{1,180})/.test(clean)
}
