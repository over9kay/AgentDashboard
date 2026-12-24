// How the coordinator words its replies: one choice for every project, simple until the owner changes it.
export type ChatStyle = 'simple' | 'technical'
export const isChatStyle = (value: unknown): value is ChatStyle => value === 'simple' || value === 'technical'
export const chatStyleOf = (saved: unknown): ChatStyle => (isChatStyle(saved) ? saved : 'simple')
