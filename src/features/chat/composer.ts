// The text box of a chat: what is typed, what the owner had in front of them while typing, and sending it. The full view
// and lazy mode both use it, so a yes means the same in both.
import {useLayoutEffect, useRef, useState} from 'react'
import {useOrbit} from '../../app/client'

/** Something the owner typed, with the time of the newest message they could see. */
export type Typed = {text: string; seen: number | undefined}

// In memory only. A draft waits for its own project and conversation until the page is loaded again.
const drafts = new Map<string, string>()

export function useComposer({
 board,
 conversation,
 chat,
 tallest,
 visible = true
}: {
 board: string
 conversation: string
 chat: readonly {time?: number}[]
 tallest: () => number
 /** Whether the text box is on screen. Its height can only be measured there. */
 visible?: boolean
}) {
 const {send} = useOrbit()
 const id = board + '\n' + conversation
 const [text, setText] = useState(() => drafts.get(id) ?? '')
 const [busy, working] = useState(false)
 const input = useRef<HTMLTextAreaElement>(null)
 // The newest message at the time of the last change, so that a yes never answers a question that came later.
 const typed = useRef<Typed>({text, seen: undefined})
 function put(next: Typed) {
  typed.current = next
  drafts.set(id, next.text)
  setText(next.text)
 }
 const draft = (value: string) => put({text: value, seen: chat.at(-1)?.time})
 // Fit the text box to each new text, including drafts set without typing.
 const sized = useRef<string | null>(null)
 const limit = useRef(tallest)
 useLayoutEffect(() => {
  limit.current = tallest
 })
 useLayoutEffect(() => {
  const el = input.current
  if (!visible) sized.current = null
  else if (el && sized.current !== text) {
   sized.current = text
   el.style.height = 'auto'
   el.style.height = Math.min(el.scrollHeight + 2, limit.current()) + 'px'
  }
 }, [text, visible])
 /** Whether the engine took the message. */
 async function say(text: string, seen: number | undefined, auto?: boolean, report?: (message: string) => void): Promise<boolean> {
  working(true)
  try {
   return !!(await send('chat', {text, ...(auto !== undefined && {auto}), seen}, report))
  } finally {
   working(false)
  }
 }
 return {text, draft, put, typed, input, busy, say}
}
