// Explicit recipient selection is transported over the existing Studio chat endpoint.
// The engine validates all target IDs against the active project and run attempt.
type Recipient = {run: string; attempt: number}
type ParsedChat = {text: string; targets: Recipient[]}
export function chatRequest(input: string, targets: Recipient[] = []): string {
 if (targets.length) return '/guide ' + targets.map(t => t.run + '@' + t.attempt).join(',') + '\n' + input
 return input
}
export function parseChat(input: string): ParsedChat {
 const header = /^\/(guide|plan) ([^\n]+)\n([\s\S]*)$/.exec(input)
 if (!header) return {text: input, targets: []}
 const [, mode, value, body] = header
 const text = body.trim()
 if (!text || value.length > 1500) throw Error('Check the message and recipients.')
 // Older open tabs may still send the former plan reference. Ignore it.
 if (mode === 'plan') return {text, targets: []}
 const targets = value.split(',').map((s): Recipient => {
  const parts = /^([\w.-]{1,80})@([1-9]\d{0,8})$/.exec(s)
  if (!parts) throw Error('Choose an active agent.')
  return {run: parts[1], attempt: Number(parts[2])}
 })
 if (targets.length > 16) throw Error('Select at most 16 active agents.')
 return {text, targets}
}

/** What a button beside the chat asks for. It travels as a chat message, so the website needs no operation of its own. */
export type ChatOrder = {do: 'send' | 'delete'; id: string} | {do: 'explain'; run: string; request: string}
export const chatOrder = (order: ChatOrder): string => '/' + order.do + ' ' + (order.do === 'explain' ? order.run + ' ' + order.request : order.id)
/** Only the exact form that chatOrder writes. Whatever a person types stays a message. */
export function parseOrder(input: string): ChatOrder | null {
 const found = /^\/(send|delete) ([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/.exec(input)
 if (found) return {do: found[1] === 'send' ? 'send' : 'delete', id: found[2]}
 const about = /^\/explain ([\w.-]{1,80}) ([\w-]{1,80})$/.exec(input)
 return about && {do: 'explain', run: about[1], request: about[2]}
}

/** What the owner says in a few words. Everything else is for the coordinator to understand. */
export type Spoken = {say: 'yes' | 'no' | 'start' | 'retry' | 'pause' | 'resume' | 'stop' | 'status'; order?: boolean}

// Dictated text comes with capitals, full stops and small words around it. Only what is left has to match, and it has to
// match as a whole, so "stop the search task" or "do not start" is never taken for "stop" or "start".
const LEAD =
 /^(?:(?:ok|okay|alright|all right|so|well|hey|um|uh|and|great|good|perfect|thanks|thank you|nexus|coordinator|please|now|just|then|can you|could you|will you|would you) )+/
const TAIL = /(?: (?:please|now|then|thanks|thank you|for me|right now|again|okay|ok))+$/
const AGREE = /^(?:yes|yeah|yep|yup|ok|okay|sure|alright|all right|of course|absolutely)(?: |$)/
const ALL =
 '(?:it|this|that|them|everything|all|all of it|all of them|both|(?:(?:the|this|that|your|these|those|all|all the) )?(?:proposed |planned |new )?(?:plan|tasks?|steps?|work|implementation))'
const WHOLE = '(?:it|this|that|them|everything|all|(?:the |all |all the )?(?:project|queue|work|working|agents|workers|tasks))'
const SAID: readonly (readonly [Spoken['say'], RegExp])[] = [
 [
  'start',
  new RegExp('^(?:(?:go ahead|proceed)(?: and)? )?(?:start|begin|run|implement|execute|start working on|go ahead with|proceed with)(?: ' + ALL + ')?$')
 ],
 ['retry', new RegExp('^(?:retry|try)(?: ' + ALL + ')?$')],
 ['yes', /^(?:go ahead|proceed|do it|do that|go for it|lets do it|please do|go|sounds good|looks good|approved|that works)$/],
 ['no', /^(?:no|nope|(?:no )?(?:not|not yet|dont|do not|dont do it|leave it|never mind|nevermind|cancel|cancel (?:it|this|that)|thanks|thank you))$/],
 ['pause', new RegExp('^(?:(?:pause|hold)(?: ' + WHOLE + ')?|hold on|take a break)$')],
 ['resume', new RegExp('^(?:continue|resume|go on|keep going|carry on|unpause)(?: (?:with )?' + WHOLE + ')?$')],
 ['stop', new RegExp('^(?:(?:stop|abort)(?: ' + WHOLE + ')?|cancel ' + WHOLE + ')$')],
 [
  'status',
  /^(?:status|(?:give me )?(?:a |an |the )?(?:status|status update|update)|(?:tell me |show me )?(?:whats|what is) (?:happening|going on|running)|(?:tell me )?(?:if |is )?(?:anything|something)(?: is)? (?:happening|going on|running)|(?:tell me )?what (?:is |are )?(?:everyone|everybody|the agents|all agents|the workers)(?: is| are)? doing|what are you doing)$/
 ]
]

export function spoken(input: string): Spoken | null {
 // A second line is more than a few words.
 if (input.length > 120 || input.trim().includes('\n')) return null
 let text = input
  .toLowerCase()
  .replace(/['’]/g, '')
  .replace(/[.,!?;:…-]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
 if (!text) return null
 // A yes in front of a command agrees with it. Alone, it answers the last question.
 let agreed = false
 for (let before = ''; before !== text; ) {
  before = text
  if (AGREE.test(text)) {
   agreed = true
   text = text.replace(AGREE, '')
  }
  text = text.replace(LEAD, '').replace(TAIL, '')
 }
 const way = /(?:^| )(?:(in order|sequentially|one at a time|one by one|one after the other|one after another)|in parallel|parallel|at the same time)$/.exec(
  text
 )
 if (way) text = text.slice(0, way.index).trim()
 const order = way ? {order: !!way[1]} : {}
 if (!text || /^(?:please|now|then|thanks|thank you)$/.test(text)) return agreed ? {say: 'yes', ...order} : null
 for (const [say, words] of SAID) if (words.test(text)) return {say, ...order}
 return null
}

// A model can choose recipients, never authorize starting a job or turn a
// question, project material or a status request into a message to agents.
export function requestsGuidance(text: string): boolean {
 const clean = text.trim().toLowerCase()
 if (/^(?:don['’]t|do not|never|why|what|how|when|who|should|if)\b|\b(?:tell|ask|let|notify|message|update|send) (?:me|us)\b/.test(clean)) return false
 return /^(?:(?:please|also|now|hey|coordinator|could you|can you|would you)[,\s]+)*(?:tell|ask|instruct|remind|have|let|notify|message|guide|direct|update|pass (?:this|that|my|the)|send (?:this|that|my|the)|make sure)\s+(?:the |our |my )?(?:[\s\S]{1,180})/.test(
  clean
 )
}
