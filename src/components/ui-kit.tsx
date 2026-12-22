// Nexus 3.7 UI kit. Importing this module only loads design-system.css (ds-
// classes and tokens); it adds no listeners, timers or storage access until a
// component renders.
import {cloneElement, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useRef, useState} from 'react'
import type {
 ButtonHTMLAttributes,
 FocusEvent as ReactFocusEvent,
 KeyboardEvent as ReactKeyboardEvent,
 MouseEvent as ReactMouseEvent,
 ReactElement,
 ReactNode,
 Ref
} from 'react'
import {Check, CircleAlert, Copy, Inbox, LoaderCircle, Undo2, X} from 'lucide-react'
import '../styles/design-system.css'

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ')

/* Button */

type ButtonBase = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
 /** Leading icon. Replaced by a spinner while busy. */
 icon?: ReactNode
 /** Keeps focus on the button but ignores presses and shows a spinner. */
 busy?: boolean
 /** Optional visible label while busy, e.g. "Saving…". */
 busyLabel?: string
 children?: ReactNode
 ref?: Ref<HTMLButtonElement>
}
export type ButtonVariant = 'default' | 'primary' | 'quiet' | 'danger' | 'icon'
export type ButtonProps = ButtonBase &
 (
  | {variant?: Exclude<ButtonVariant, 'icon'>; label?: string}
  /** Icon-only buttons need an accessible name. */
  | {variant: 'icon'; label: string}
 )

export function Button({
 variant = 'default',
 label,
 icon,
 busy = false,
 busyLabel,
 children,
 className,
 type = 'button',
 onClick,
 disabled,
 ...rest
}: ButtonProps) {
 const glyph = busy ? <LoaderCircle className="ds-spin" aria-hidden="true" /> : icon
 const text = busy && busyLabel ? busyLabel : children
 function press(event: ReactMouseEvent<HTMLButtonElement>) {
  if (busy) {
   event.preventDefault()
   return
  }
  onClick?.(event)
 }
 return (
  <button
   {...rest}
   type={type}
   disabled={disabled}
   className={cx('ds-button', variant !== 'default' && 'ds-button--' + variant, className)}
   aria-label={label ?? rest['aria-label']}
   aria-busy={busy || undefined}
   aria-disabled={busy && !disabled ? true : rest['aria-disabled']}
   onClick={press}>
   {variant === 'icon' ? (
    (glyph ?? children)
   ) : (
    <>
     {glyph}
     {text != null && text !== false && <span className="ds-button-label">{text}</span>}
    </>
   )}
  </button>
 )
}

/* Status chip */

export type Status = 'planned' | 'running' | 'waiting' | 'reviewing' | 'succeeded' | 'failed' | 'attention'
export const statusLabels: Record<Status, string> = {
 planned: 'Planned',
 running: 'Running',
 waiting: 'Waiting',
 reviewing: 'Reviewing',
 succeeded: 'Succeeded',
 failed: 'Failed',
 attention: 'Needs attention'
}

export function StatusChip({status, label, className}: {status: Status; label?: string; className?: string}) {
 const known: Status = Object.hasOwn(statusLabels, status) ? status : 'planned'
 const text = label ?? statusLabels[known]
 return (
  <span className={cx('ds-chip', className)} data-status={known} title={text.length > 24 ? text : undefined}>
   <span className="ds-chip-dot" aria-hidden="true" />
   <span className="ds-chip-text">{text}</span>
  </span>
 )
}

/* Tooltip */

type DescribedProps = {'aria-describedby'?: string}
export type TooltipProps = {
 content: ReactNode
 /** A single focusable element, such as a Button. */
 children: ReactElement
 side?: 'top' | 'bottom'
 align?: 'start' | 'center' | 'end'
 /** Hover delay in milliseconds. Keyboard focus shows the tooltip immediately. */
 delay?: number
}

function isKeyboardFocus(target: EventTarget) {
 try {
  return !(target instanceof Element) || target.matches(':focus-visible')
 } catch {
  return true
 }
}

export function Tooltip({content, children, side = 'top', align = 'center', delay = 350}: TooltipProps) {
 const id = useId()
 const anchor = useRef<HTMLSpanElement>(null)
 const [open, setOpen] = useState(false)
 const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
 const clear = useCallback(() => {
  if (timer.current !== undefined) clearTimeout(timer.current)
  timer.current = undefined
 }, [])
 const hide = useCallback(() => {
  clear()
  setOpen(false)
 }, [clear])
 function show(wait: number) {
  clear()
  if (wait > 0)
   timer.current = setTimeout(() => {
    timer.current = undefined
    setOpen(true)
   }, wait)
  else setOpen(true)
 }
 useEffect(() => clear, [clear])
 // Escape dismisses a visible tooltip without moving the pointer or focus (WCAG 1.4.13).
 useEffect(() => {
  if (!open) return
  function onKey(event: KeyboardEvent) {
   if (event.key !== 'Escape') return
   hide()
   if (anchor.current?.contains(document.activeElement)) {
    event.stopPropagation()
    event.preventDefault()
   }
  }
  document.addEventListener('keydown', onKey, true)
  return () => document.removeEventListener('keydown', onKey, true)
 }, [open, hide])
 const child = isValidElement<DescribedProps>(children) ? children : <span tabIndex={0}>{children}</span>
 const described = [(child.props as DescribedProps)['aria-describedby'], id].filter(Boolean).join(' ')
 return (
  <span
   ref={anchor}
   className="ds-tooltip-anchor"
   onPointerEnter={event => {
    if (event.pointerType !== 'touch') show(Math.max(0, delay))
   }}
   onPointerLeave={() => {
    if (!anchor.current?.contains(document.activeElement)) hide()
   }}
   onFocus={event => {
    if (isKeyboardFocus(event.target)) show(0)
   }}
   onBlur={(event: ReactFocusEvent<HTMLSpanElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hide()
   }}>
   {cloneElement(child as ReactElement<DescribedProps>, {'aria-describedby': described})}
   <span role="tooltip" id={id} className="ds-tooltip" data-side={side} data-align={align} hidden={!open}>
    {content}
   </span>
  </span>
 )
}

/* State block */

export const errorTextLimit = 2000

// ANSI control sequences from terminal output: ESC (U+001B), '[', parameter and intermediate bytes, a final byte.
const ESC = '\u001b'
const ansiSequence = new RegExp(ESC + '\\[[0-9;?]*[ -/]*[@-~]', 'g')

/** A bounded, plain-text description of any thrown value. Never throws. */
export function errorText(error: unknown, limit = errorTextLimit): string {
 let text = ''
 try {
  if (error == null) text = ''
  else if (typeof error === 'string') text = error
  else if (error instanceof Error) text = (error.name && error.name !== 'Error' ? error.name + ': ' : '') + String(error.message)
  else if (typeof error === 'object' && typeof (error as {message?: unknown}).message === 'string') text = (error as {message: string}).message
  else if (typeof error === 'object') text = JSON.stringify(error) ?? Object.prototype.toString.call(error)
  else text = String(error)
 } catch {
  text = 'Unknown error'
 }
 // Removes ANSI sequences and normalizes line endings, then removes control characters other than tab and
 // line feed (Cc: U+0000–U+001F, U+007F–U+009F) and the invisible zero-width and bidi formatting
 // characters U+200B–U+200F, U+202A–U+202E and U+2066–U+2069.
 text = text
  .replace(ansiSequence, '')
  .replace(/\r\n?/g, '\n')
  .replace(/(?![\t\n])\p{Cc}|[​-‏‪-‮⁦-⁩]/gu, '')
  .trim()
 const max = Math.max(1, Math.floor(limit))
 if (text.length > max) {
  const chars = Array.from(text)
  if (chars.length > max)
   text =
    chars
     .slice(0, max - 1)
     .join('')
     .trimEnd() + '…'
 }
 return text
}

export type StateBlockProps = {
 kind: 'loading' | 'empty' | 'error'
 title: string
 detail?: string
 error?: unknown
 action?: {label: string; run: () => void}
 className?: string
}

export function StateBlock({kind, title, detail, error, action, className}: StateBlockProps) {
 const titleId = useId()
 const message = kind === 'error' ? errorText(error) : ''
 const errorBox = useRef<HTMLPreElement>(null)
 const [copy, setCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
 // A copy result belongs to the message it was made for, so a different message starts idle.
 const copyFor = useRef(message)
 useEffect(() => {
  if (copyFor.current === message) return
  copyFor.current = message
  setCopy('idle')
 }, [message])
 useEffect(() => {
  if (copy !== 'copied') return
  const reset = setTimeout(() => setCopy('idle'), 2500)
  return () => clearTimeout(reset)
 }, [copy])
 async function copyError() {
  try {
   const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
   if (!clipboard || typeof clipboard.writeText !== 'function') throw new Error('Clipboard unavailable')
   await clipboard.writeText(message)
   setCopy('copied')
  } catch {
   setCopy('failed')
   // Select the text so it can still be copied by hand.
   try {
    const box = errorBox.current
    const selection = box ? window.getSelection() : null
    if (box && selection) selection.selectAllChildren(box)
   } catch {
    /* Selection is a convenience only. */
   }
  }
 }
 const icon = kind === 'loading' ? <LoaderCircle className="ds-spin" /> : kind === 'error' ? <CircleAlert /> : <Inbox />
 return (
  <div
   className={cx('ds-state', className)}
   data-kind={kind}
   role={kind === 'loading' ? 'status' : 'group'}
   aria-busy={kind === 'loading' || undefined}
   aria-labelledby={titleId}>
   <span className="ds-state-icon" aria-hidden="true">
    {icon}
   </span>
   <p className="ds-state-title" id={titleId} role={kind === 'error' ? 'alert' : undefined}>
    {title}
   </p>
   {detail && <p className="ds-state-detail">{detail}</p>}
   {message && (
    <pre ref={errorBox} className="ds-state-error" tabIndex={0} aria-label="Error details">
     {message}
    </pre>
   )}
   {(action || message) && (
    <div className="ds-state-actions">
     {action && (
      <Button variant={kind === 'error' ? 'primary' : 'default'} onClick={() => action.run()}>
       {action.label}
      </Button>
     )}
     {message && (
      <Button icon={copy === 'copied' ? <Check /> : <Copy />} onClick={copyError}>
       {copy === 'copied' ? 'Copied' : 'Copy error'}
      </Button>
     )}
     <span className="ds-state-copy-status" role="status" data-tone={copy}>
      {copy === 'copied' ? 'Error copied to clipboard.' : copy === 'failed' ? 'Couldn’t copy. The error text is selected so you can copy it manually.' : ''}
     </span>
    </div>
   )}
  </div>
 )
}

/* Confirm dialog */

export type ConfirmDialogProps = {
 open: boolean
 title: string
 body: ReactNode
 confirmLabel: string
 cancelLabel?: string
 danger?: boolean
 onConfirm: () => void
 onCancel: () => void
}

const focusableSelector =
 'a[href],area[href],button:not(:disabled),input:not(:disabled):not([type=hidden]),select:not(:disabled),textarea:not(:disabled),iframe,summary,[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])'

function focusableIn(root: HTMLElement) {
 return Array.from(root.querySelectorAll<HTMLElement>(focusableSelector)).filter(node => !node.closest('[hidden],[inert]') && node.getClientRects().length > 0)
}

export function ConfirmDialog(props: ConfirmDialogProps) {
 return props.open ? <ConfirmDialogPanel {...props} /> : null
}

function ConfirmDialogPanel({title, body, confirmLabel, cancelLabel = 'Cancel', danger = false, onConfirm, onCancel}: ConfirmDialogProps) {
 const dialog = useRef<HTMLDialogElement>(null)
 const cancelButton = useRef<HTMLButtonElement>(null)
 const confirmButton = useRef<HTMLButtonElement>(null)
 const titleId = useId()
 const bodyId = useId()
 const handlers = useRef({onConfirm, onCancel})
 const lastCancel = useRef(0)
 // Set by a fresh Enter or Space keydown inside this open dialog. A key already held when the
 // dialog opened has no such keydown, so its release cannot press either button.
 const armed = useRef(false)
 useLayoutEffect(() => {
  handlers.current = {onConfirm, onCancel}
 })
 // Escape can arrive as keydown, a cancel event, or a native close; report it once.
 const cancel = useCallback(() => {
  const now = Date.now()
  if (now - lastCancel.current < 250) return
  lastCancel.current = now
  handlers.current.onCancel()
 }, [])

 useLayoutEffect(() => {
  const node = dialog.current
  if (!node) return
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
  let modal = false
  try {
   if (typeof node.showModal === 'function') {
    node.showModal()
    modal = true
   }
  } catch {
   /* Fall back to an open, trapped dialog. */
  }
  if (!modal) node.setAttribute('open', '')
  armed.current = false
  // Cancel takes first focus, so a held or doubled Enter from the opener never confirms.
  cancelButton.current?.focus()
  function onCancelEvent(event: Event) {
   event.preventDefault()
   cancel()
  }
  // close is queued, so a stale event (e.g. from a StrictMode remount) can
  // arrive while the dialog is open again; only a real native close cancels.
  function onClose() {
   if (node && !node.open) cancel()
  }
  // Without showModal the page stays interactive, so pull stray focus back in.
  function onFocusIn(event: FocusEvent) {
   if (node && event.target instanceof Node && !node.contains(event.target)) (focusableIn(node)[0] ?? node).focus()
  }
  node.addEventListener('cancel', onCancelEvent)
  node.addEventListener('close', onClose)
  if (!modal) document.addEventListener('focusin', onFocusIn)
  return () => {
   node.removeEventListener('cancel', onCancelEvent)
   node.removeEventListener('close', onClose)
   document.removeEventListener('focusin', onFocusIn)
   armed.current = false
   try {
    if (node.open) node.close()
   } catch {
    node.removeAttribute('open')
   }
   if (previous?.isConnected)
    try {
     previous.focus({preventScroll: true})
    } catch {
     /* The opener may be gone. */
    }
  }
  // The dialog is mounted once per opening, and cancel keeps one identity for that lifetime.
 }, [cancel])

 function onKeyDown(event: ReactKeyboardEvent<HTMLDialogElement>) {
  if (event.key === 'Escape') {
   event.preventDefault()
   event.stopPropagation()
   cancel()
   return
  }
  // Auto-repeat never activates a button: preventing it stops the browser's synthesized click.
  // Only a fresh press made inside the open dialog arms keyboard activation.
  if (event.key === 'Enter' || event.key === ' ') {
   if (event.repeat) event.preventDefault()
   else armed.current = true
   return
  }
  if (event.key !== 'Tab' || !dialog.current) return
  const items = focusableIn(dialog.current)
  if (!items.length) {
   event.preventDefault()
   return
  }
  const first = items[0],
   last = items[items.length - 1]
  const active = document.activeElement
  if (event.shiftKey && (active === first || !dialog.current.contains(active))) {
   event.preventDefault()
   last.focus()
  } else if (!event.shiftKey && (active === last || !dialog.current.contains(active))) {
   event.preventDefault()
   first.focus()
  }
 }

 // Releasing Enter or Space that was pressed before the dialog opened activates nothing.
 function onKeyUp(event: ReactKeyboardEvent<HTMLDialogElement>) {
  if ((event.key === 'Enter' || event.key === ' ') && !armed.current) event.preventDefault()
 }

 return (
  <dialog
   ref={dialog}
   className="ds-dialog"
   data-danger={danger || undefined}
   role={danger ? 'alertdialog' : undefined}
   aria-modal="true"
   aria-labelledby={titleId}
   aria-describedby={bodyId}
   onKeyDown={onKeyDown}
   onKeyUp={onKeyUp}>
   <div className="ds-dialog-head">
    {danger && <CircleAlert aria-hidden="true" />}
    <h2 className="ds-dialog-title" id={titleId}>
     {title}
    </h2>
   </div>
   <div className="ds-dialog-body" id={bodyId}>
    {body}
   </div>
   <div className="ds-dialog-actions">
    <Button ref={cancelButton} onClick={cancel}>
     {cancelLabel}
    </Button>
    <Button
     ref={confirmButton}
     variant={danger ? 'danger' : 'primary'}
     className={danger ? 'ds-button--solid' : undefined}
     onClick={() => handlers.current.onConfirm()}>
     {confirmLabel}
    </Button>
   </div>
  </dialog>
 )
}

/* Undo toast */

export type UndoToastOptions = {
 message: string
 /** Restores the change. Failures are reported in a follow-up toast. */
 undo?: (() => void) | (() => Promise<unknown>)
 /** Auto-dismiss delay. Defaults to 6s (8s with undo); clamped to 2-60s, at least 5s with undo. */
 timeoutMs?: number
 undoLabel?: string
}
type ToastState = {id: number; message: string; undo?: UndoToastOptions['undo']; undoLabel: string; tone: 'info' | 'failed'}

function toastTimeout(value: number | undefined, undoable: boolean) {
 const fallback = undoable ? 8000 : 6000
 const ms = typeof value === 'number' && Number.isFinite(value) ? value : fallback
 return Math.min(60000, Math.max(undoable ? 5000 : 2000, ms))
}

/**
 * Transient notice for recoverable actions. Render `region` once in the
 * component that calls the hook; `show` replaces any visible toast and returns
 * a function that dismisses that toast only. The timer pauses while the toast
 * is hovered or focused.
 */
export function useUndoToast() {
 const [toast, setToast] = useState<ToastState | null>(null)
 const current = useRef<ToastState | null>(null)
 const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
 const remaining = useRef(0)
 const startedAt = useRef(0)
 const hovered = useRef(false)
 const focused = useRef(false)
 const nextId = useRef(0)
 const box = useRef<HTMLDivElement>(null)
 const returnFocus = useRef<HTMLElement | null>(null)

 const clear = useCallback(() => {
  if (timer.current !== undefined) clearTimeout(timer.current)
  timer.current = undefined
 }, [])
 const remove = useCallback(() => {
  clear()
  const hadFocus = !!box.current && box.current.contains(document.activeElement)
  current.current = null
  hovered.current = false
  focused.current = false
  setToast(null)
  const back = returnFocus.current
  returnFocus.current = null
  if (hadFocus && back?.isConnected)
   try {
    back.focus({preventScroll: true})
   } catch {
    /* Focus restore is best effort. */
   }
 }, [clear])
 const arm = useCallback(
  (ms: number) => {
   clear()
   remaining.current = ms
   startedAt.current = Date.now()
   timer.current = setTimeout(() => {
    timer.current = undefined
    remove()
   }, ms)
  },
  [clear, remove]
 )
 const present = useCallback(
  (options: UndoToastOptions, tone: ToastState['tone']) => {
   const undo = typeof options?.undo === 'function' ? options.undo : undefined
   const next: ToastState = {
    id: ++nextId.current,
    message: String(options?.message ?? ''),
    undo,
    undoLabel: options?.undoLabel || 'Undo',
    tone
   }
   current.current = next
   setToast(next)
   const ms = toastTimeout(options?.timeoutMs, !!undo)
   if (hovered.current || focused.current) {
    clear()
    remaining.current = ms
   } else arm(ms)
   return () => {
    if (current.current?.id === next.id) remove()
   }
  },
  [arm, clear, remove]
 )
 const show = useCallback((options: UndoToastOptions) => present(options, 'info'), [present])
 const dismiss = useCallback(() => {
  if (current.current) remove()
 }, [remove])
 useEffect(() => clear, [clear])

 function pause() {
  if (timer.current === undefined) return
  remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current))
  clear()
 }
 function resume() {
  if (!current.current || hovered.current || focused.current || timer.current !== undefined) return
  arm(Math.max(remaining.current, 2000))
 }
 async function runUndo() {
  const active = current.current
  if (!active?.undo) return
  remove()
  try {
   await active.undo()
  } catch {
   present({message: 'Couldn’t undo that change.'}, 'failed')
  }
 }

 const region = (
  <div className="ds-toast-region" role="status" aria-live="polite" aria-atomic="true">
   {toast && (
    <div
     ref={box}
     key={toast.id}
     className="ds-toast"
     data-tone={toast.tone}
     onPointerEnter={() => {
      hovered.current = true
      pause()
     }}
     onPointerLeave={() => {
      hovered.current = false
      resume()
     }}
     onFocus={event => {
      if (!focused.current && event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget))
       returnFocus.current = event.relatedTarget
      focused.current = true
      pause()
     }}
     onBlur={event => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      focused.current = false
      resume()
     }}
     onKeyDown={event => {
      if (event.key === 'Escape') {
       event.stopPropagation()
       remove()
      }
     }}>
     <span className="ds-toast-message">{toast.message}</span>
     {toast.undo && (
      <Button variant="quiet" icon={<Undo2 />} onClick={runUndo}>
       {toast.undoLabel}
      </Button>
     )}
     <Button variant="icon" label="Dismiss notification" icon={<X />} onClick={remove} />
    </div>
   )}
  </div>
 )
 return {show, dismiss, region}
}
