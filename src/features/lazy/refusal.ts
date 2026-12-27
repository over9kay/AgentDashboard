// Why something could not be done, in one plain sentence. The engine and the website word it for developers.

const LOST = 'The connection was interrupted, so I can’t tell if that arrived. Please look again in a moment.'
const PLAIN: readonly (readonly [RegExp, string])[] = [
 [/token limit/i, 'This project has used up its limit, so nothing new can start. You can raise it in the full view, under Settings.'],
 [/agent slots/i, 'All agents are busy right now. Please try again when one of them is done.'],
 [/overlap|prerequisite|^Waiting for /i, 'Another task has to be finished first. Please try again after that.'],
 [/verification to finish|still comparing/i, 'Nexus is still checking your project. Please try again in a few minutes.'],
 [/Merge checks changed/i, 'The way this project is tested has changed since then. Please let the agent do it once more.'],
 [/^(?:No response|Connection interrupted|Waiting for Nexus)|failed to fetch|network|load failed/i, LOST]
]

export function plainRefusal(message: string): string {
 return PLAIN.find(([pattern]) => pattern.test(message))?.[1] ?? message
}
