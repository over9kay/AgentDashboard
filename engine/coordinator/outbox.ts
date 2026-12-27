// What the owner wrote while the coordinator was still thinking. The messages stay here, in the project, so they survive a
// closed page and a restart. All of them go out together once the coordinator has answered. After a stop, a failure or a
// restart they are held back until the owner sends them, because they may have been meant for an answer that never came.
import {randomUUID} from 'node:crypto'

/** held means that the owner has to send this message again themselves. */
export type WaitingMessage = {id: string; text: string; time: number; held?: true}
export type WaitingBoard = {waiting?: WaitingMessage[]}

// Together they become one message to the coordinator, which must not be longer than a typed one.
const MAX_CHARACTERS = 12000
const MAX_MESSAGES = 40
const GAP = '\n\n'

const joined = (messages: readonly WaitingMessage[]) => messages.map(m => m.text).join(GAP)
/** The messages that go out by themselves. */
const ready = (b: WaitingBoard) => (b.waiting ?? []).filter(m => !m.held)

function put(b: WaitingBoard, messages: WaitingMessage[]) {
 if (messages.length) b.waiting = messages
 else delete b.waiting
}
function fits(messages: readonly WaitingMessage[]) {
 if (messages.length > MAX_MESSAGES || joined(messages).length > MAX_CHARACTERS)
  throw Error('Too much is waiting to be sent already. Please wait for the answer first.')
}

export function keep(b: WaitingBoard, text: string, now: number): WaitingMessage {
 const message = {id: randomUUID(), text, time: now}
 fits([...ready(b), message])
 if ((b.waiting?.length ?? 0) >= MAX_MESSAGES) throw Error('Too many messages are waiting. Please send or delete some of them first.')
 put(b, [...(b.waiting ?? []), message])
 return message
}
/** Nothing goes out by itself any more. */
export function hold(b: WaitingBoard): void {
 for (const m of b.waiting ?? []) m.held = true
}
/** The owner sends a held message after all, so it goes out like the others. */
export function release(b: WaitingBoard, id: string): void {
 const message = b.waiting?.find(m => m.id === id)
 if (!message) throw Error('This message is no longer waiting.')
 fits([...ready(b).filter(m => m !== message), message])
 delete message.held
}
export function drop(b: WaitingBoard, id: string): void {
 put(
  b,
  (b.waiting ?? []).filter(m => m.id !== id)
 )
}
export const pending = (b: WaitingBoard): boolean => ready(b).length > 0
/** Takes out everything that is ready, as the one message it becomes. The order is the order in which it was written. */
export function take(b: WaitingBoard): {text: string; messages: WaitingMessage[]} {
 const messages = ready(b)
 put(
  b,
  (b.waiting ?? []).filter(m => m.held)
 )
 return {text: joined(messages), messages}
}
/** Puts messages back that could not be sent. The owner decides what happens to them. */
export function giveBack(b: WaitingBoard, messages: readonly WaitingMessage[]): void {
 const back = messages.map((m): WaitingMessage => ({...m, held: true}))
 put(
  b,
  [...back, ...(b.waiting ?? [])].sort((x, y) => x.time - y.time)
 )
}
