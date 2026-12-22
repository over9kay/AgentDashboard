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

// These shortcuts only display manual controls. They have no execution authority.
export function requestsStart(input: string): boolean {
 const text = input
  .trim()
  .toLowerCase()
  .replace(/\s+/g, ' ')
  .replace(/[.!]+$/, '')
  .replace(/^(?:yes|yeah|yep|ok|okay|sure|sounds good|looks good|approved)[,.!]? /, '')
  .replace(/^please /, '')
  .replace(/,? please$/, '')
  .replace(/ now$/, '')
  .replace(/,? (?:in parallel|in order|sequentially|one at a time)$/, '')
  .replace(/^(?:go ahead|proceed)(?:,? and |, )/, '')
  .replace(/^please /, '')
 return (
  /^(?:go ahead|proceed|do it|go for it|let['’]s do it|run parallel|run in order)$/.test(text) ||
  /^(?:implement|execute|start|begin|run|start working on|go ahead with|proceed with)(?: (?:it|this|that|them|(?:(?:the|this|that|your|these|those|all) )?(?:proposed )?(?:plan|tasks|steps|implementation)))?$/.test(
   text
  )
 )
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
