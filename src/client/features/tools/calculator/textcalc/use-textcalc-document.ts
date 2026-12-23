import { useEffect, useRef, useState } from 'react'
import { evaluateDocument, type TextCalcEvaluation, type TextCalcSettings } from './engine'
import { disposeTextCalcWorker, evaluateTextCalc } from './evaluate-client'
import {
  TEXTCALC_HISTORY_LIMIT,
  loadDocument,
  loadHistory,
  loadSettings,
  newHistoryEntry,
  saveDocument,
  saveHistory,
  saveSettings,
  type TextCalcHistoryEntry,
} from './storage'

interface InitialState {
  text: string
  settings: TextCalcSettings
  history: TextCalcHistoryEntry[]
}

function loadInitialState(): InitialState {
  const text = loadDocument()
  return { text, settings: loadSettings(), history: loadHistory() }
}

export function useTextCalcDocument() {
  const [initial] = useState(loadInitialState)
  const [text, setText] = useState(initial.text)
  const [settings, setSettings] = useState(initial.settings)
  const [history, setHistory] = useState(initial.history)
  const [evaluation, setEvaluation] = useState<TextCalcEvaluation>(() => evaluateDocument(initial.text, initial.settings))
  const [pending, setPending] = useState(false)
  const [runError, setRunError] = useState<'timeout' | 'failed' | null>(null)
  const requestRef = useRef(0)
  const immediateRef = useRef<{ text: string; settings: TextCalcSettings } | null>(null)

  const recordHistory = (nextText: string, result: TextCalcEvaluation) => {
    if (!nextText.trim() || result.limit || !result.lastValue) return
    const summary = result.lastValue.text
    setHistory((current) => {
      if (current[0]?.text === nextText) return current
      const next = [newHistoryEntry(nextText, summary), ...current].slice(0, TEXTCALC_HISTORY_LIMIT)
      saveHistory(next)
      return next
    })
  }

  const runEvaluation = (nextText: string, nextSettings: TextCalcSettings, record: boolean) => {
    const id = ++requestRef.current
    setPending(true)
    void evaluateTextCalc(nextText, nextSettings).then((outcome) => {
      if (requestRef.current !== id) return
      setEvaluation(outcome.evaluation)
      setPending(false)
      setRunError(outcome.timeout ? 'timeout' : outcome.failed ? 'failed' : null)
      if (record && !outcome.timeout && !outcome.failed && outcome.evaluation) recordHistory(nextText, outcome.evaluation)
    })
  }

  useEffect(() => {
    if (immediateRef.current && immediateRef.current.text === text && immediateRef.current.settings === settings) {
      immediateRef.current = null
      return
    }
    const timer = window.setTimeout(() => {
      saveDocument(text)
      const id = ++requestRef.current
      setPending(true)
      void evaluateTextCalc(text, settings).then((outcome) => {
        if (requestRef.current !== id) return
        setEvaluation(outcome.evaluation)
        setPending(false)
        setRunError(outcome.timeout ? 'timeout' : outcome.failed ? 'failed' : null)
      })
    }, 140)
    return () => window.clearTimeout(timer)
  }, [text, settings])

  useEffect(() => () => disposeTextCalcWorker(), [])

  const updateSettings = (patch: Partial<TextCalcSettings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch }
      saveSettings(next)
      return next
    })
  }

  const commitEvaluation = () => {
    saveDocument(text)
    runEvaluation(text, settings, true)
  }

  const applyDocument = (nextText: string) => {
    if (nextText !== text) immediateRef.current = { text: nextText, settings }
    setText(nextText)
    saveDocument(nextText)
    runEvaluation(nextText, settings, false)
  }

  const clearHistory = () => {
    setHistory([])
    saveHistory([])
  }

  const removeHistory = (id: string) => {
    setHistory((current) => {
      const next = current.filter((entry) => entry.id !== id)
      saveHistory(next)
      return next
    })
  }

  return {
    text,
    setText,
    settings,
    updateSettings,
    history,
    clearHistory,
    removeHistory,
    evaluation,
    pending,
    runError,
    commitEvaluation,
    applyDocument,
  }
}