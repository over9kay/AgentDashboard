// What the owner wrote while the coordinator was thinking. It has not been sent yet, and both chats say so.
import {Clock3} from 'lucide-react'
import {chatOrder} from '../../shared/chat-request'
import type {WaitingMessage} from '../../../engine/coordinator/outbox'

export type Waits = readonly WaitingMessage[]

export function Waiting({messages, thinking, onOrder}: {messages: Waits; thinking: boolean; onOrder?: (text: string) => void}) {
 return messages.map(({id, text, held}) => (
  <article key={id} className="cf-message cf-owner cf-waiting">
   <p className="cf-bubble">{text}</p>
   {held ? (
    <div className="cf-unsent">
     <span>Not sent yet</span>
     <button type="button" disabled={!onOrder} onClick={() => onOrder?.(chatOrder({do: 'send', id}))}>
      Send
     </button>
     <button type="button" className="ghost" disabled={!onOrder} onClick={() => onOrder?.(chatOrder({do: 'delete', id}))}>
      Delete
     </button>
    </div>
   ) : (
    <small>
     <Clock3 />
     {thinking ? 'Goes out when I am done thinking' : 'Goes out when the test of your project is done'}
    </small>
   )}
  </article>
 ))
}
