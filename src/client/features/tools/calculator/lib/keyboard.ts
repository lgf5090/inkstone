import { useEffect } from 'react'
import { CMD } from '@shared/tools/calculator/contract'
import type { CalculatorView } from '@shared/tools/calculator/contract'
import { useCalculatorStore } from '../store'
import { isImeComposing } from '../../../../lib/ime'

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest('button, a, [role="button"], [role="menuitem"], [role="tab"]'))
}

function hasOpenDialog(): boolean {
  return document.querySelector('[role="dialog"], dialog[open]') !== null
}

function isInsideCalculator(target: EventTarget | null): boolean {
  const root = document.querySelector('[data-testid="calculator-app-root"]')
  if (!root) return false
  if (target === document.body || target === document.documentElement) return true
  return target instanceof Node && root.contains(target)
}

export function useCalculatorKeyboard(view: CalculatorView): void {
  useEffect(() => {
    if (view !== 'standard' && view !== 'scientific' && view !== 'programmer') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || isImeComposing(event)) return
      if (isTypingTarget(event.target) || hasOpenDialog()) return
      if (!isInsideCalculator(event.target)) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (event.key === 'Enter' || isInteractiveTarget(event.target)) return
      const store = useCalculatorStore.getState()
      const mode = store.display.mode
      const send = (command: number) => {
        event.preventDefault()
        store.send(command)
      }
      if (/^[0-9]$/.test(event.key)) { send(CMD.digit0 + Number(event.key)); return }
      if (event.key === '.' || event.key === ',') { send(CMD.decimal); return }
      if (mode === 'programmer' && /^[a-fA-F]$/.test(event.key)) { send(CMD.a + (event.key.toUpperCase().charCodeAt(0) - 65)); return }
      switch (event.key) {
        case '+': send(CMD.add); return
        case '-': send(CMD.subtract); return
        case '*': send(CMD.multiply); return
        case '/': send(CMD.divide); return
        case '%': send(mode === 'programmer' ? CMD.mod : CMD.percent); return
        case '^': send(mode === 'programmer' ? CMD.xor : CMD.power); return
        case '@': if (mode !== 'programmer') send(CMD.sqrt); return
        case '(': if (mode !== 'programmer') send(CMD.openParen); return
        case ')': if (mode !== 'programmer') send(CMD.closeParen); return
        case '<': if (mode === 'programmer') send(CMD.leftShiftLogical); return
        case '=': send(CMD.equals); return
        case 'Escape': send(CMD.clear); return
        case 'Backspace': send(CMD.back); return
        case 'Delete': send(CMD.clearEntry); return
        case 'F9': send(CMD.sign); return
        default: break
      }
      if (mode === 'standard' || mode === 'scientific') {
        const key = event.key.toLowerCase()
        if (key === 'r') { send(CMD.reciprocal); return }
        if (key === 'q') { send(CMD.square); return }
        if (key === 'p') { send(CMD.pi); return }
        if (key === 'e') { send(CMD.euler); return }
        if (mode === 'scientific') {
          if (key === 's' && !event.shiftKey) { send(CMD.sin); return }
          if (key === 'o' && !event.shiftKey) { send(CMD.cos); return }
          if (key === 't' && !event.shiftKey) { send(CMD.tan); return }
          if (key === 'l') { send(CMD.log); return }
          if (key === 'n') { send(CMD.ln); return }
          if (key === 's' && event.shiftKey) { send(CMD.asin); return }
          if (key === 'o' && event.shiftKey) { send(CMD.acos); return }
          if (key === 't' && event.shiftKey) { send(CMD.atan); return }
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [view])
}
