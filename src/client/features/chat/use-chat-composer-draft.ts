import { useEffect, useRef, useState, type RefObject } from 'react'
import { useAssistant } from './assistant-store'
import { readDraft, writeDraft } from './chat-draft'

export function useChatComposerDraft(draftScopeId: string | null, textareaRef: RefObject<HTMLTextAreaElement | null>) {
  const [value, setValue] = useState(() => readDraft(draftScopeId))
  const valueRef = useRef(value)
  valueRef.current = value
  useEffect(() => {
    const replay = (event: Event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text
      if (typeof text === 'string' && text) setValue((current) => current ? `${current}\n${text}` : text)
    }
    // While offline a half-written question has nowhere to go. It is handed to the queue on the way
    // out (blur, hide, or the browser's own offline event), never on every keystroke: one draft is
    // one entry. Nothing is sent, and the text comes back into the box when the connection returns.
    const capture = () => {
      const text = valueRef.current.trim()
      if (text && navigator.onLine === false) {
        window.dispatchEvent(new CustomEvent('inkstone:offline-capture', { detail: { text } }))
      }
    }
    const box = textareaRef.current
    window.addEventListener('inkstone:offline-replay', replay)
    window.addEventListener('offline', capture)
    window.addEventListener('pagehide', capture)
    document.addEventListener('visibilitychange', capture)
    box?.addEventListener('blur', capture)
    return () => {
      window.removeEventListener('inkstone:offline-replay', replay)
      window.removeEventListener('offline', capture)
      window.removeEventListener('pagehide', capture)
      document.removeEventListener('visibilitychange', capture)
      box?.removeEventListener('blur', capture)
    }
  }, [textareaRef])
  const loadedScope = useRef(draftScopeId)
  // Each thread owns its own unsent words. A scope change reads the other thread's draft; every other
  // render writes the words that are in the box now, so a reload finds them where they were left.
  useEffect(() => {
    if (loadedScope.current !== draftScopeId) {
      loadedScope.current = draftScopeId
      setValue(readDraft(draftScopeId))
      return
    }
    writeDraft(draftScopeId, value)
  }, [draftScopeId, value])
  const seed = useAssistant((state) => state.composerSeed)
  const seedId = useAssistant((state) => state.composerSeedId)
  const consumedSeed = useRef(0)
  // A quote from a message menu lands at the top of whatever the reader was already writing, and the
  // handover is spent on arrival: leaving it in the store would re-insert it on the next render.
  useEffect(() => {
    if (seed === null || consumedSeed.current === seedId) return
    consumedSeed.current = seedId
    setValue((current) => (current.trim() ? `${seed}\n\n${current}` : seed))
    useAssistant.getState().clearComposerSeed()
    const box = textareaRef.current
    if (box) box.focus()
  }, [seed, seedId, textareaRef])
  return { value, setValue }
}
