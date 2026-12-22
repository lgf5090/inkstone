import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Loader2, Mic, RefreshCw } from 'lucide-react'

import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { Modal, Tooltip } from '../../components/overlay'
import { Input } from '../../components/form'
import { IconButton } from '../../components/primitives'

import { speechRecognitionCtor, voiceBlocker, voiceBlockerReason, voiceRefusal, type SpeechEngine } from './voice-engine'

export function ControlChip({
  label,
  value,
  icon,
  onClick,
  refObject,
  active,
  pressed,
  hint,
  disabled,
}: {
  label: string
  value?: string
  icon: React.ReactNode
  onClick: () => void
  refObject: React.RefObject<HTMLButtonElement | null>
  active?: boolean
  /** A control that cannot do anything right now, and says why in its hint rather than in a toast. */
  disabled?: boolean
  /** A chip that is a switch: the accent colour says which way it is set, and colour is not readable. */
  pressed?: boolean
  /** What the control does, for the pointer that has to hover it to find out. */
  hint?: string
}) {
  // There is no word on the chip any more, so the name is the only place the current value exists for
  // anyone reading the row out loud. What a pointer is told is the app's own tooltip rather than the
  // browser's `title`: the native one waits a second and paints in the operating system's chrome, which
  // on these five looked like a different application's.
  const name = value ? `${label}: ${value}` : label
  // A hint — and for a disabled control the reason it cannot be pressed — must not live only in a hover
  // tooltip: a thumb and a keyboard never fire `:hover`, and a dead control with no spoken reason reads
  // as a bug. The same words ride in the accessible description, held by a visually-hidden node the
  // control points at, so `hint` is a floor and the tooltip stays the pointer's convenience.
  const hintId = useId()
  return (
    <Tooltip label={hint ?? name}>
      <>
        <button
          ref={refObject}
          type="button"
          aria-label={name}
          {...(hint ? { 'aria-describedby': hintId } : {})}
          {...(pressed === undefined ? {} : { 'aria-pressed': pressed })}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            'inline-flex size-7 shrink-0 items-center justify-center rounded-[var(--r-md)] border border-transparent',
            'text-[var(--text-tertiary)] transition-[background-color,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)]',
            'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-[0.94]',
            active
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
              : undefined,
            disabled && 'cursor-not-allowed opacity-40 hover:bg-transparent hover:text-[var(--text-tertiary)] active:scale-100',
          )}
        >
          {icon}
        </button>
        {hint && <span id={hintId} className="sr-only">{hint}</span>}
      </>
    </Tooltip>
  )
}

export function useMenuAnchor() {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  return { ref, open, toggle: () => setOpen((value) => !value), openMenu: () => setOpen(true), close: () => setOpen(false) }
}

export function NotePicker({
  open,
  onClose,
  onPick,
  search,
  title,
}: {
  open: boolean
  onClose: () => void
  onPick: (row: { id: string, title: string }) => void
  search: (query: string) => Promise<{ id: string, title: string }[]>
  /** What the picker is for: citing a note in the words, or adding one to the turn's context. */
  title?: string
}) {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<{ id: string, title: string }[]>([])
  const [busy, setBusy] = useState(false)
  // A refused search is a different fact from "nothing matches", and hiding it behind the empty line was
  // the bug: the reader could not tell a dead request from a vault with no such note. `error` says which.
  const [error, setError] = useState<string | null>(null)
  // Which row the keyboard is on. The box keeps focus (a listbox the caret is not inside is not a
  // combobox), so the active row rides on `aria-activedescendant` rather than on its own tabindex.
  const [active, setActive] = useState(0)
  // A response that lost the race writes nothing — not its rows, not the end of a flag a newer request
  // still holds. One keystroke after another would otherwise let the slowest search land last.
  const request = useRef(0)
  const listId = useId()
  const optionId = (index: number) => `${listId}-row-${index}`

  const run = (value: string) => {
    const id = ++request.current
    setBusy(true)
    setError(null)
    setActive(0)
    search(value).then(
      (found) => {
        if (request.current === id) setRows(found)
      },
      (reason: unknown) => {
        if (request.current !== id) return
        setRows([])
        setError(reason instanceof Error ? reason.message : String(reason))
      },
    ).finally(() => {
      if (request.current === id) setBusy(false)
    })
  }

  const choose = (row: { id: string, title: string }) => {
    onPick(row)
    onClose()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Nothing to walk, the key belongs to the box: stepping against an empty list would set a NaN
      // index that `aria-activedescendant` then points at no row.
      if (!rows.length) return
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (current + step + rows.length) % rows.length)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'Enter') {
      // An IME commit is not a pick: the keystroke belongs to the input method, not to the list.
      if (event.nativeEvent.isComposing) return
      event.preventDefault()
      const row = rows[active]
      if (row) choose(row)
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={title ?? t('assistant.attach.reference_note')} width={460} bodyClassName="p-3">
      <Input
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          run(event.target.value)
        }}
        onKeyDown={onKeyDown}
        placeholder={t('assistant.attach.note_prompt')}
        aria-label={t('assistant.attach.note_prompt')}
        role="combobox"
        aria-expanded={rows.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={rows.length ? optionId(active) : undefined}
        autoFocus
      />
      <div
        id={listId}
        role="listbox"
        aria-label={t('assistant.attach.note_prompt')}
        aria-busy={busy}
        className="mt-2 max-h-[320px] overflow-y-auto"
      >
        {busy && (
          <p role="status" className="flex items-center gap-1.5 px-1 py-3 text-[length:var(--text-12)] text-[var(--text-quaternary)]">
            <Loader2 size={12} className="ink-chat-spin shrink-0" />
            {t('common.loading')}
          </p>
        )}
        {!busy && error && (
          // The one fact a failed search turns on is whether it can be asked again, so retry sits with the
          // reason rather than being left for the reader to rediscover by typing.
          <p role="alert" className="flex flex-wrap items-center gap-2 px-1 py-3 text-[length:var(--text-12)] text-[var(--danger)]">
            <span className="min-w-0 flex-1">{t('assistant.toast.failed')}</span>
            <button
              type="button"
              onClick={() => run(query)}
              className="inline-flex shrink-0 items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-0.5 font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]"
            >
              <RefreshCw size={11} />
              {t('common.retry')}
            </button>
          </p>
        )}
        {!busy && !error && !rows.length && (
          <p className="px-1 py-3 text-[length:var(--text-12)] text-[var(--text-quaternary)]">{t('assistant.attach.note_none')}</p>
        )}
        {rows.map((row, index) => (
          <button
            key={row.id}
            id={optionId(index)}
            type="button"
            role="option"
            aria-selected={index === active}
            data-row={index}
            onMouseEnter={() => setActive(index)}
            onClick={() => choose(row)}
            className={cn(
              'block w-full truncate rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12-5)]',
              index === active
                ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
            )}
          >
            {row.title}
          </button>
        ))}
      </div>
    </Modal>
  )
}

/** The anchor a control that opens no menu still has to hand to `ControlChip`. */
export const VOICE_REF: React.RefObject<HTMLButtonElement | null> = { current: null }

/**
 * Dictation, when the browser offers it.
 *
 * The button is drawn disabled rather than hidden where no engine exists or where the page is not a secure
 * context: a control that is missing is a feature the reader never learns exists, while a dead one whose
 * reason is spoken (the `aria-describedby` node, not only a hover) is legible and says which of the two
 * problems it is. The alternative path — typing the same sentence into the box beside it — is never taken
 * away, so nothing here blocks a turn.
 *
 * The engine is owned by this component for exactly as long as it is mounted. A microphone still open
 * after the reader closed the panel is not a dangling timer: it is an open microphone, so unmount and a
 * hidden tab both stop it rather than leaving it to the next press of a button that may never come.
 *
 * A press that fails keeps nothing behind but a sentence: the light goes out, the engine is dropped, and
 * the next press starts a new one. `start()` is what asks for the microphone, and a browser only honours
 * that for a call made inside the press itself — so nothing here awaits a permission check first.
 */
export function VoiceButton({ onText }: { onText: (chunk: string) => void }) {
  const [listening, setListening] = useState(false)
  // Why the last press produced no microphone. A modal for this was the old reading, and it asked the
  // reader to dismiss a dialog to learn something that belongs on the control they just pressed.
  const [refusal, setRefusal] = useState<string | null>(null)
  const engineRef = useRef<SpeechEngine | null>(null)
  /**
   * The last result index already handed to the composer.
   *
   * `results` is the whole session's list, not this event's slice, and a browser may re-report a
   * finished phrase when a later one arrives. Walking from `resultIndex` (rather than from the end)
   * keeps the words in the order they were spoken, and this mark is what stops a final phrase being
   * appended twice.
   */
  const lastFinalRef = useRef(-1)

  const blocker = voiceBlocker()

  const stopListening = useCallback(() => {
    const engine = engineRef.current
    engineRef.current = null
    engine?.stop()
    setListening(false)
  }, [])

  // Unmount is the panel closing, the route changing, the dock shutting: all of them end the turn's
  // dictation, and none of them has a reader left to press the button again.
  useEffect(() => () => {
    const engine = engineRef.current
    engineRef.current = null
    engine?.stop()
  }, [])

  // A tab the reader has moved away from should not keep listening; the engine would keep transcribing
  // into a box nobody is looking at, and the browser's recording indicator would stay lit.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stopListening()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [stopListening])

  const toggle = () => {
    // A new press is a new question: the last answer must not still be hanging under the button when the
    // reader is trying again, and a press that works is the one thing that proves it was wrong.
    setRefusal(null)
    if (listening) {
      stopListening()
      return
    }
    const Ctor = speechRecognitionCtor()
    if (!Ctor) {
      // Unreachable while the disabled control is what is drawn, and kept because the two are decided in
      // different frames: a browser whose engine disappears mid-session gets the same sentence, here.
      setRefusal(t(voiceBlockerReason('unsupported')))
      return
    }
    const engine = new Ctor()
    engine.lang = document.documentElement.lang || 'zh-CN'
    engine.continuous = true
    engine.interimResults = false
    lastFinalRef.current = -1
    engine.onresult = (event) => {
      const results = event.results
      // Only this event's slice, and only from the first final phrase not already handed over: the list
      // is cumulative, so a walk over all of it would repeat every earlier sentence on each result.
      for (let index = Math.max(event.resultIndex ?? 0, lastFinalRef.current + 1); index < results.length; index++) {
        const result = results[index]
        if (!result?.isFinal) continue
        lastFinalRef.current = index
        const chunk = result[0]?.transcript
        if (chunk) onText(chunk)
      }
    }
    // The engine is only let go once, and only by whoever still owns it: a newer engine, or an unmount, may
    // already have taken it, and cleaning up after that would put out a live microphone.
    const release = () => {
      if (engineRef.current !== engine) return
      engineRef.current = null
      setListening(false)
    }
    // An end with no reason is an ending: the phrase ran out, the reader stopped talking, the browser
    // closed the session. Nothing is wrong and nothing is said about it.
    engine.onend = release
    engine.onerror = (event) => {
      const reason = voiceRefusal(event?.error)
      release()
      if (reason) setRefusal(reason)
    }
    // The engine is owned from the moment it exists, before it is started: a browser that reports the
    // refusal *inside* `start()` (and the test engine, which does exactly that) has to find an owner
    // already in place, or its own error handler releases nothing and the light goes up over a microphone
    // that never opened.
    engineRef.current = engine
    setListening(true)
    try {
      engine.start()
    } catch {
      // Starting can be refused (no microphone, permission revoked, or a start already in flight). The
      // button returns to its off state with the reason on the row, rather than staying lit over a dead
      // engine, and stays pressable: the next press constructs a new one.
      release()
      setRefusal(t('assistant.composer.voice_failed'))
      return
    }
  }

  // The row is icons only, so a reason that has to be readable is either a name (here: the description the
  // disabled control points at) or a line the row makes room for below itself (`basis-full` asks for the
  // whole width instead of splitting the chips around it).
  if (blocker !== 'none') {
    return (
      <ControlChip
        refObject={VOICE_REF}
        label={t('assistant.composer.voice')}
        icon={<Mic size={12} />}
        disabled
        hint={t(voiceBlockerReason(blocker))}
        onClick={() => undefined}
      />
    )
  }

  return (
    <>
      <IconButton
        label={listening ? t('assistant.composer.voice_stop') : t('assistant.composer.voice')}
        active={listening}
        size="sm"
        onClick={toggle}
        className="size-7 rounded-[var(--r-md)]"
      >
        <Mic size={14} />
      </IconButton>
      {refusal && (
        <p
          role="alert"
          className="basis-full min-w-0 break-words px-1 text-[length:var(--text-11)] leading-snug text-[var(--danger)]"
        >
          {refusal}
        </p>
      )}
    </>
  )
}

/** The word each scope kind is called, so a chip can name what it limits rather than only what it is. */
